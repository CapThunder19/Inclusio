// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BtcRelay} from "./bitcoin/BtcRelay.sol";
import {BtcUtils} from "./bitcoin/BtcUtils.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title InclusionEscrow
/// @notice Bounties for getting a Bitcoin transaction mined before a deadline.
///         A buyer locks tSATS against an outpoint (the coins it needs moved).
///         Whoever mines a block that spends that outpoint, and tags the block's
///         coinbase with a payout address, is paid once the block has enough
///         confirmations on the relay. Unclaimed bounties refund after the deadline.
/// @dev ERC-8183-shaped job: Open -> Paid (completed) | Refunded (expired).
///      The evaluator is this contract's proof check, not a person or key.
///      Bounties are keyed by outpoint, not txid, so replacing or re-signing the
///      transaction cannot dodge or fake a payout.
contract InclusionEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open,
        Paid,
        Refunded
    }

    struct Bounty {
        address buyer;
        uint32 prevVout;
        uint64 deadlineHeight;
        Status status;
        bytes32 prevTxid;
        uint128 amount;
        address paidTo;
    }

    /// @dev Everything needed to prove a block mined a transaction spending the outpoint.
    struct InclusionProof {
        bytes rawTx; // legacy serialization of the spending tx
        uint64 height;
        bytes txProof;
        uint256 txIndex;
        bytes rawCoinbase; // legacy serialization of the block's coinbase
        bytes coinbaseProof;
    }

    error DeadlineInPast(uint256 deadline, uint256 tip);
    error ZeroAmount();
    error NotOpen(uint256 id);
    error MinedAfterDeadline(uint256 height, uint256 deadline);
    error WrongTransaction();
    error NotConfirmed();
    error BadCoinbase();
    error UntaggedBlock();
    error TooEarlyToRefund(uint256 tip, uint256 refundableAt);

    IERC20 public immutable token;
    BtcRelay public immutable relay;
    SpendGuard public immutable guard;
    AgentRegistry public immutable registry;
    uint256 public immutable minConfirmations;
    /// @dev extra blocks after the deadline during which proofs can still be submitted
    uint256 public immutable claimWindow;

    Bounty[] internal _bounties;

    event BountyPosted(
        uint256 indexed id, address indexed buyer, bytes32 prevTxid, uint32 prevVout, uint64 deadlineHeight, uint256 amount
    );
    event BountyPaid(uint256 indexed id, address indexed miner, bytes32 txid, uint64 height, uint256 amount);
    event BountyRefunded(uint256 indexed id, address indexed buyer, uint256 amount);

    constructor(
        IERC20 token_,
        BtcRelay relay_,
        SpendGuard guard_,
        AgentRegistry registry_,
        uint256 minConfirmations_,
        uint256 claimWindow_
    ) {
        token = token_;
        relay = relay_;
        guard = guard_;
        registry = registry_;
        minConfirmations = minConfirmations_;
        claimWindow = claimWindow_;
    }

    /// @notice ERC-8183 evaluator: payouts are decided by the Bitcoin relay proof check.
    function evaluator() external view returns (address) {
        return address(relay);
    }

    function post(bytes32 prevTxid, uint32 prevVout, uint64 deadlineHeight, uint128 amount)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (amount == 0) revert ZeroAmount();
        uint64 tip = relay.tipHeight();
        if (deadlineHeight <= tip) revert DeadlineInPast(deadlineHeight, tip);

        guard.authorizeSpend(msg.sender, amount, deadlineHeight - tip);
        token.safeTransferFrom(msg.sender, address(this), amount);

        _bounties.push(Bounty(msg.sender, prevVout, deadlineHeight, Status.Open, prevTxid, amount, address(0)));
        id = _bounties.length - 1;
        emit BountyPosted(id, msg.sender, prevTxid, prevVout, deadlineHeight, amount);
    }

    function claim(uint256 id, InclusionProof calldata p) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.status != Status.Open) revert NotOpen(id);
        if (p.height > b.deadlineHeight) revert MinedAfterDeadline(p.height, b.deadlineHeight);

        (bytes32 txid, address miner) = _checkInclusion(b.prevTxid, b.prevVout, p);
        guard.requireMinerAllowed(b.buyer, miner);

        b.status = Status.Paid;
        b.paidTo = miner;
        token.safeTransfer(miner, b.amount);
        registry.recordOutcome(miner, true);
        emit BountyPaid(id, miner, txid, p.height, b.amount);
    }

    function refund(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.status != Status.Open) revert NotOpen(id);
        uint256 refundableAt = uint256(b.deadlineHeight) + minConfirmations + claimWindow;
        uint256 tip = relay.tipHeight();
        if (tip < refundableAt) revert TooEarlyToRefund(tip, refundableAt);

        b.status = Status.Refunded;
        token.safeTransfer(b.buyer, b.amount);
        emit BountyRefunded(id, b.buyer, b.amount);
    }

    function _checkInclusion(bytes32 prevTxid, uint32 prevVout, InclusionProof calldata p)
        internal
        view
        returns (bytes32 txid, address miner)
    {
        if (!BtcUtils.spendsOutpoint(p.rawTx, prevTxid, prevVout)) revert WrongTransaction();
        txid = BtcUtils.txid(p.rawTx);
        if (!relay.verifyTx(txid, p.height, p.txProof, p.txIndex, minConfirmations)) revert NotConfirmed();

        bytes32 coinbaseId = BtcUtils.txid(p.rawCoinbase);
        if (!relay.verifyTx(coinbaseId, p.height, p.coinbaseProof, 0, minConfirmations)) revert BadCoinbase();
        miner = BtcUtils.coinbaseMinerTag(p.rawCoinbase);
        if (miner == address(0)) revert UntaggedBlock();
    }

    function getBounty(uint256 id) external view returns (Bounty memory) {
        return _bounties[id];
    }

    function bountyCount() external view returns (uint256) {
        return _bounties.length;
    }
}
