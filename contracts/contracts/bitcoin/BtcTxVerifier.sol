// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BtcUtils} from "./BtcUtils.sol";
import {BtcRelay} from "./BtcRelay.sol";

/// @title BtcTxVerifier
/// @notice Proves facts about Bitcoin transactions against the relay:
///         "this transaction is confirmed", "this confirmed transaction spends
///         that outpoint" and "this confirmed block was mined by that tagged
///         payout address".
/// @dev A separate contract so the relay and market contracts stay within
///      Tachi's 1,000,000 gas deploy limit.
contract BtcTxVerifier {
    error WrongTransaction();
    error NotConfirmed();
    error BadCoinbase();
    error UntaggedBlock();

    BtcRelay public immutable relay;

    constructor(BtcRelay relay_) {
        relay = relay_;
    }

    /// @notice True if `txid` is in the main-chain block at `height` with at least `minConfirmations`.
    /// @param proof concatenated 32-byte merkle siblings, leaf level first
    function verifyTx(bytes32 txid, uint64 height, bytes calldata proof, uint256 index, uint256 minConfirmations)
        public
        view
        returns (bool)
    {
        bytes32 root = relay.confirmedRoot(height, minConfirmations);
        return root != bytes32(0) && BtcUtils.verifyMerkle(txid, root, proof, index);
    }

    /// @notice Reverts unless `rawTx` spends `prevTxid:prevVout` and is confirmed at `height`.
    /// @return txid the transaction id (internal byte order)
    function verifySpend(
        bytes calldata rawTx,
        bytes32 prevTxid,
        uint32 prevVout,
        uint64 height,
        bytes calldata proof,
        uint256 index,
        uint256 minConfirmations
    ) public view returns (bytes32 txid) {
        if (!BtcUtils.spendsOutpoint(rawTx, prevTxid, prevVout)) revert WrongTransaction();
        txid = BtcUtils.txid(rawTx);
        if (!verifyTx(txid, height, proof, index, minConfirmations)) revert NotConfirmed();
    }

    /// @notice Reverts unless `rawCoinbase` is the confirmed coinbase at `height` and carries a payout tag.
    /// @return miner the tagged payout address
    function verifyMiner(bytes calldata rawCoinbase, uint64 height, bytes calldata proof, uint256 minConfirmations)
        public
        view
        returns (address miner)
    {
        if (!verifyTx(BtcUtils.txid(rawCoinbase), height, proof, 0, minConfirmations)) revert BadCoinbase();
        miner = BtcUtils.coinbaseMinerTag(rawCoinbase);
        if (miner == address(0)) revert UntaggedBlock();
    }

    /// @notice Everything a bounty claim needs: the confirmed spend and the miner who included it.
    function verifyClaim(
        bytes calldata rawTx,
        bytes32 prevTxid,
        uint32 prevVout,
        uint64 height,
        bytes calldata txProof,
        uint256 txIndex,
        bytes calldata rawCoinbase,
        bytes calldata coinbaseProof,
        uint256 minConfirmations
    ) external view returns (bytes32 txid, address miner) {
        txid = verifySpend(rawTx, prevTxid, prevVout, height, txProof, txIndex, minConfirmations);
        miner = verifyMiner(rawCoinbase, height, coinbaseProof, minConfirmations);
    }
}
