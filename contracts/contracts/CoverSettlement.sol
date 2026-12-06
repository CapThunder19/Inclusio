// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CoverLogic} from "./CoverLogic.sol";

/// @title CoverSettlement
/// @notice Proof-based settlement for CoverPool policies, deployed as an external
///         library (DELEGATECALL) to keep the pool within Tachi's deploy gas limit.
library CoverSettlement {
    error NotActive();
    error SpentAfterDeadline(uint256 height, uint256 deadline);
    error TooEarlyToClaim(uint256 tip, uint256 claimableAt);
    error TransferFailed();

    /// @notice Settles a policy whose coins were proven to move in time: collateral back to the underwriter.
    function fulfill(
        CoverLogic.Policy storage p,
        CoverLogic.Deps memory d,
        bytes calldata rawTx,
        uint64 height,
        bytes calldata proof,
        uint256 index
    ) public returns (bytes32 txid) {
        if (p.status != CoverLogic.Status.Active) revert NotActive();
        if (height > p.deadlineHeight) revert SpentAfterDeadline(height, p.deadlineHeight);
        txid = d.verifier.verifySpend(rawTx, p.prevTxid, p.prevVout, height, proof, index, d.minConfirmations);
        p.status = CoverLogic.Status.Fulfilled;
        _settle(p, d, p.underwriter, true);
    }

    /// @notice Pays the buyer when no spend was proven by deadline + confirmations + claim window.
    function claim(CoverLogic.Policy storage p, CoverLogic.Deps memory d) public {
        if (p.status != CoverLogic.Status.Active) revert NotActive();
        uint256 claimableAt = uint256(p.deadlineHeight) + d.minConfirmations + d.claimWindow;
        uint256 tip = d.relay.tipHeight();
        if (tip < claimableAt) revert TooEarlyToClaim(tip, claimableAt);
        p.status = CoverLogic.Status.Claimed;
        _settle(p, d, p.buyer, false);
    }

    function _settle(CoverLogic.Policy storage p, CoverLogic.Deps memory d, address to, bool underwriterDelivered)
        private
    {
        d.guard.releaseExposure(p.underwriter, p.payout);
        if (!d.token.transfer(to, p.payout)) revert TransferFailed();
        d.registry.recordOutcome(p.underwriter, underwriterDelivered);
    }
}
