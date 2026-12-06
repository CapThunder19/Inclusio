// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BtcRelay} from "./bitcoin/BtcRelay.sol";
import {BtcTxVerifier} from "./bitcoin/BtcTxVerifier.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title CoverLogic
/// @notice Types, quote signatures and policy purchase for CoverPool. Deployed
///         once as an external library (DELEGATECALL) so the pool fits Tachi's
///         1,000,000 gas deploy limit.
library CoverLogic {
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
        address underwriter;
        uint64 deadlineHeight;
        Status status;
        address buyer;
        uint32 prevVout;
        bytes32 prevTxid;
        uint128 payout;
    }

    struct Deps {
        IERC20 token;
        BtcRelay relay;
        BtcTxVerifier verifier;
        SpendGuard guard;
        AgentRegistry registry;
        uint256 minConfirmations;
        uint256 claimWindow;
    }

    bytes32 internal constant QUOTE_TYPEHASH = keccak256(
        "Quote(address underwriter,address buyer,bytes32 prevTxid,uint32 prevVout,uint64 deadlineHeight,uint128 premium,uint128 payout,uint64 expiresAt,uint256 nonce)"
    );
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    error NotBuyer();
    error QuoteExpired();
    error NonceUsed();
    error BadSignature();
    error DeadlineInPast(uint256 deadline, uint256 tip);
    error InvalidTerms();
    error TransferFailed();

    /// @notice EIP-712 digest of a quote under `domainSeparator`.
    function digest(bytes32 domainSeparator, Quote calldata q) public pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, keccak256(abi.encode(QUOTE_TYPEHASH, q))));
    }

    /// @notice Validates a signed quote, takes the premium and locks the payout collateral.
    function buy(
        Policy[] storage policies,
        mapping(address => mapping(uint256 => bool)) storage nonceUsed,
        Deps memory d,
        bytes32 domainSeparator,
        Quote calldata q,
        bytes calldata sig
    ) public returns (uint256 id) {
        if (msg.sender != q.buyer) revert NotBuyer();
        if (block.timestamp > q.expiresAt) revert QuoteExpired();
        if (q.premium == 0 || q.payout == 0) revert InvalidTerms();
        if (nonceUsed[q.underwriter][q.nonce]) revert NonceUsed();
        if (_signer(digest(domainSeparator, q), sig) != q.underwriter) revert BadSignature();

        uint64 tip = d.relay.tipHeight();
        if (q.deadlineHeight <= tip) revert DeadlineInPast(q.deadlineHeight, tip);

        nonceUsed[q.underwriter][q.nonce] = true;
        d.guard.authorizeCover(q.buyer, q.premium, q.deadlineHeight - tip, q.underwriter, q.payout);

        policies.push(Policy(q.underwriter, q.deadlineHeight, Status.Active, q.buyer, q.prevVout, q.prevTxid, q.payout));
        id = policies.length - 1;
        if (!d.token.transferFrom(q.buyer, q.underwriter, q.premium)) revert TransferFailed();
        if (!d.token.transferFrom(q.underwriter, address(this), q.payout)) revert TransferFailed();
    }

    /// @dev ECDSA recovery with the low-s rule (rejects malleable signatures).
    function _signer(bytes32 hash, bytes calldata sig) private pure returns (address s) {
        if (sig.length != 65) revert BadSignature();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 sv = bytes32(sig[32:64]);
        if (uint256(sv) > HALF_N) revert BadSignature();
        s = ecrecover(hash, uint8(sig[64]), r, sv);
        if (s == address(0)) revert BadSignature();
    }
}
