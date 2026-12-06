// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BtcTxVerifier} from "./bitcoin/BtcTxVerifier.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// @title EscrowLogic
/// @notice Claim settlement for InclusionEscrow, deployed as an external library
///         (DELEGATECALL) so the escrow fits Tachi's 1,000,000 gas deploy limit.
library EscrowLogic {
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

    error NotOpen();
    error MinedAfterDeadline(uint256 height, uint256 deadline);
    error TransferFailed();

    /// @notice Verifies the inclusion proof and pays the tagged miner.
    function claim(
        Bounty storage b,
        InclusionProof calldata p,
        IERC20 token,
        BtcTxVerifier verifier,
        SpendGuard guard,
        AgentRegistry registry,
        uint256 minConfirmations
    ) public returns (bytes32 txid, address miner) {
        if (b.status != Status.Open) revert NotOpen();
        if (p.height > b.deadlineHeight) revert MinedAfterDeadline(p.height, b.deadlineHeight);

        (txid, miner) = verifier.verifyClaim(
            p.rawTx, b.prevTxid, b.prevVout, p.height, p.txProof, p.txIndex, p.rawCoinbase, p.coinbaseProof, minConfirmations
        );
        guard.requireMinerAllowed(b.buyer, miner);

        b.status = Status.Paid;
        b.paidTo = miner;
        if (!token.transfer(miner, b.amount)) revert TransferFailed();
        registry.recordOutcome(miner, true);
    }
}
