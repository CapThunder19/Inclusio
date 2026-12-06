// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {BtcRelay} from "./bitcoin/BtcRelay.sol";
import {BtcUtils} from "./bitcoin/BtcUtils.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title CoverPool
/// @notice Confirmation cover: a buyer pays a premium so that, if its coins
///         (an outpoint) have not moved on Bitcoin by a deadline height, it
///         receives a fixed payout. An underwriter signs a quote off-chain
///         (sold over x402) and its payout collateral is locked in full when
///         the policy is bought.
///
///         Outcome is decided by Bitcoin proofs only:
///         - anyone proves a confirmed spend of the outpoint before the deadline
///           -> policy fulfilled, collateral returns to the underwriter;
///         - no such proof by deadline + confirmations + claim window
///           -> the buyer claims the payout.
///
///         Keying on the outpoint means a buyer cannot collect by replacing its
///         transaction: any confirmed spend of the coins fulfils the policy.
contract CoverPool is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Quote {
        address underwriter;
        address buyer;
        bytes32 prevTxid;
        uint32 prevVout;
        uint64 deadlineHeight;
        uint128 premium;
        uint128 payout;
        uint64 expiresAt; // unix time after which the quote cannot be used
        uint256 nonce;
    }

    enum Status {
        None,
        Active,
        Fulfilled,
        Claimed
    }

    struct Policy {
        Quote quote;
        Status status;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address underwriter,address buyer,bytes32 prevTxid,uint32 prevVout,uint64 deadlineHeight,uint128 premium,uint128 payout,uint64 expiresAt,uint256 nonce)"
    );

    error NotBuyer();
    error QuoteExpired();
    error NonceUsed();
    error BadSignature();
    error DeadlineInPast(uint256 deadline, uint256 tip);
    error InvalidTerms();
    error NotActive(uint256 id);
    error SpentAfterDeadline(uint256 height, uint256 deadline);
    error WrongTransaction();
    error NotConfirmed();
    error TooEarlyToClaim(uint256 tip, uint256 claimableAt);

    IERC20 public immutable token;
    BtcRelay public immutable relay;
    SpendGuard public immutable guard;
    AgentRegistry public immutable registry;
    uint256 public immutable minConfirmations;
    uint256 public immutable claimWindow;

    Policy[] internal _policies;
    mapping(address underwriter => mapping(uint256 nonce => bool)) public nonceUsed;

    event PolicyBought(
        uint256 indexed id,
        address indexed buyer,
        address indexed underwriter,
        bytes32 prevTxid,
        uint32 prevVout,
        uint64 deadlineHeight,
        uint256 premium,
        uint256 payout
    );
    event PolicyFulfilled(uint256 indexed id, bytes32 txid, uint64 height);
    event PolicyClaimed(uint256 indexed id, address indexed buyer, uint256 payout);

    constructor(
        IERC20 token_,
        BtcRelay relay_,
        SpendGuard guard_,
        AgentRegistry registry_,
        uint256 minConfirmations_,
        uint256 claimWindow_
    ) EIP712("Inclusio CoverPool", "1") {
        token = token_;
        relay = relay_;
        guard = guard_;
        registry = registry_;
        minConfirmations = minConfirmations_;
        claimWindow = claimWindow_;
    }

    function hashQuote(Quote calldata q) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    QUOTE_TYPEHASH,
                    q.underwriter,
                    q.buyer,
                    q.prevTxid,
                    q.prevVout,
                    q.deadlineHeight,
                    q.premium,
                    q.payout,
                    q.expiresAt,
                    q.nonce
                )
            )
        );
    }

    function buy(Quote calldata q, bytes calldata signature) external nonReentrant returns (uint256 id) {
        if (msg.sender != q.buyer) revert NotBuyer();
        if (block.timestamp > q.expiresAt) revert QuoteExpired();
        if (q.premium == 0 || q.payout == 0) revert InvalidTerms();
        if (nonceUsed[q.underwriter][q.nonce]) revert NonceUsed();
        if (ECDSA.recover(hashQuote(q), signature) != q.underwriter) revert BadSignature();

        uint64 tip = relay.tipHeight();
        if (q.deadlineHeight <= tip) revert DeadlineInPast(q.deadlineHeight, tip);

        nonceUsed[q.underwriter][q.nonce] = true;
        guard.authorizeSpend(q.buyer, q.premium, q.deadlineHeight - tip);
        guard.addExposure(q.underwriter, q.payout);

        token.safeTransferFrom(q.buyer, q.underwriter, q.premium);
        token.safeTransferFrom(q.underwriter, address(this), q.payout);

        _policies.push(Policy(q, Status.Active));
        id = _policies.length - 1;
        emit PolicyBought(id, q.buyer, q.underwriter, q.prevTxid, q.prevVout, q.deadlineHeight, q.premium, q.payout);
    }

    /// @notice Proves the covered coins moved in time. Anyone may call it.
    function fulfill(uint256 id, bytes calldata rawTx, uint64 height, bytes calldata proof, uint256 index)
        external
        nonReentrant
    {
        Policy storage p = _policies[id];
        if (p.status != Status.Active) revert NotActive(id);
        Quote storage q = p.quote;
        if (height > q.deadlineHeight) revert SpentAfterDeadline(height, q.deadlineHeight);
        if (!BtcUtils.spendsOutpoint(rawTx, q.prevTxid, q.prevVout)) revert WrongTransaction();

        bytes32 txid = BtcUtils.txid(rawTx);
        if (!relay.verifyTx(txid, height, proof, index, minConfirmations)) revert NotConfirmed();

        p.status = Status.Fulfilled;
        guard.releaseExposure(q.underwriter, q.payout);
        token.safeTransfer(q.underwriter, q.payout);
        registry.recordOutcome(q.underwriter, true);
        emit PolicyFulfilled(id, txid, height);
    }

    /// @notice Pays the buyer if no confirmed spend was proven in time.
    function claim(uint256 id) external nonReentrant {
        Policy storage p = _policies[id];
        if (p.status != Status.Active) revert NotActive(id);
        Quote storage q = p.quote;
        uint256 claimableAt = uint256(q.deadlineHeight) + minConfirmations + claimWindow;
        uint256 tip = relay.tipHeight();
        if (tip < claimableAt) revert TooEarlyToClaim(tip, claimableAt);

        p.status = Status.Claimed;
        guard.releaseExposure(q.underwriter, q.payout);
        token.safeTransfer(q.buyer, q.payout);
        registry.recordOutcome(q.underwriter, false);
        emit PolicyClaimed(id, q.buyer, q.payout);
    }

    function getPolicy(uint256 id) external view returns (Policy memory) {
        return _policies[id];
    }

    function policyCount() external view returns (uint256) {
        return _policies.length;
    }
}
