// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BtcRelay} from "./bitcoin/BtcRelay.sol";
import {BtcTxVerifier} from "./bitcoin/BtcTxVerifier.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {EscrowLogic} from "./EscrowLogic.sol";

/// @title InclusionEscrow
/// @notice Bounties for getting a Bitcoin transaction mined before a deadline.
///         A buyer locks tSATS against an outpoint (the coins it needs moved).
///         Whoever mines a block that spends that outpoint, and tags the block's
///         coinbase with a payout address, is paid once the block has enough
///         confirmations on the relay. Unclaimed bounties refund after the deadline.
/// @dev ERC-8183-shaped job: Open -> Paid (completed) | Refunded (expired).
///      The evaluator is the Bitcoin proof check, not a person or key.
///      Bounties are keyed by outpoint, not txid, so replacing or re-signing the
///      transaction cannot dodge or fake a payout.
///      State changes happen before token transfers (checks-effects-interactions),
///      and the token is the project's own standard ERC-20.
contract InclusionEscrow {
    error DeadlineInPast(uint256 deadline, uint256 tip);
    error ZeroAmount();
    error NotOpen(uint256 id);
    error TooEarlyToRefund(uint256 tip, uint256 refundableAt);
    error TransferFailed();

    IERC20 internal immutable token;
    BtcRelay internal immutable relay;
    BtcTxVerifier internal immutable verifier;
    SpendGuard internal immutable guard;
    AgentRegistry internal immutable registry;
    uint256 internal immutable minConfirmations;
    /// @dev extra blocks after the deadline during which proofs can still be submitted
    uint256 internal immutable claimWindow;

    EscrowLogic.Bounty[] internal _bounties;

    event BountyPosted(
        uint256 indexed id, address indexed buyer, bytes32 prevTxid, uint32 prevVout, uint64 deadlineHeight, uint256 amount
    );
    event BountyPaid(uint256 indexed id, address indexed miner, bytes32 txid, uint64 height, uint256 amount);
    event BountyRefunded(uint256 indexed id, address indexed buyer, uint256 amount);

    constructor(
        IERC20 token_,
        BtcTxVerifier verifier_,
        SpendGuard guard_,
        AgentRegistry registry_,
        uint256 minConfirmations_,
        uint256 claimWindow_
    ) {
        token = token_;
        verifier = verifier_;
        relay = verifier_.relay();
        guard = guard_;
        registry = registry_;
        minConfirmations = minConfirmations_;
        claimWindow = claimWindow_;
    }

    /// @notice ERC-8183 evaluator: payouts are decided by the Bitcoin proof check.
    function evaluator() external view returns (address) {
        return address(verifier);
    }

    function post(bytes32 prevTxid, uint32 prevVout, uint64 deadlineHeight, uint128 amount)
        external
        returns (uint256 id)
    {
        if (amount == 0) revert ZeroAmount();
        uint64 tip = relay.tipHeight();
        if (deadlineHeight <= tip) revert DeadlineInPast(deadlineHeight, tip);

        guard.authorizeSpend(msg.sender, amount, deadlineHeight - tip);

        _bounties.push(
            EscrowLogic.Bounty(
                msg.sender, prevVout, deadlineHeight, EscrowLogic.Status.Open, prevTxid, amount, address(0)
            )
        );
        id = _bounties.length - 1;
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        emit BountyPosted(id, msg.sender, prevTxid, prevVout, deadlineHeight, amount);
    }

    function claim(uint256 id, EscrowLogic.InclusionProof calldata p) external {
        EscrowLogic.Bounty storage b = _bounties[id];
        (bytes32 txid, address miner) = EscrowLogic.claim(b, p, token, verifier, guard, registry, minConfirmations);
        emit BountyPaid(id, miner, txid, p.height, b.amount);
    }

    function refund(uint256 id) external {
        EscrowLogic.Bounty storage b = _bounties[id];
        if (b.status != EscrowLogic.Status.Open) revert NotOpen(id);
        uint256 refundableAt = uint256(b.deadlineHeight) + minConfirmations + claimWindow;
        uint256 tip = relay.tipHeight();
        if (tip < refundableAt) revert TooEarlyToRefund(tip, refundableAt);

        b.status = EscrowLogic.Status.Refunded;
        if (!token.transfer(b.buyer, b.amount)) revert TransferFailed();
        emit BountyRefunded(id, b.buyer, b.amount);
    }

    /// @notice token, verifier, guard, registry, min confirmations, claim window
    function config() external view returns (address, address, address, address, uint256, uint256) {
        return (address(token), address(verifier), address(guard), address(registry), minConfirmations, claimWindow);
    }

    function getBounty(uint256 id) external view returns (EscrowLogic.Bounty memory) {
        return _bounties[id];
    }

    function bountyCount() external view returns (uint256) {
        return _bounties.length;
    }
}
