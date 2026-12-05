// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BtcUtils} from "../bitcoin/BtcUtils.sol";

/// @dev Exposes BtcUtils internals for tests. Not deployed to any network.
contract BtcUtilsHarness {
    function sha256d(bytes calldata data) external pure returns (bytes32) {
        return BtcUtils.sha256d(data);
    }

    function reverse32(bytes32 x) external pure returns (bytes32) {
        return BtcUtils.reverse32(x);
    }

    function parseHeader(bytes calldata header) external pure returns (BtcUtils.Header memory) {
        return BtcUtils.parseHeader(header, 0);
    }

    function bitsToTarget(uint32 bits) external pure returns (uint256) {
        return BtcUtils.bitsToTarget(bits);
    }

    function targetToBits(uint256 target) external pure returns (uint32) {
        return BtcUtils.targetToBits(target);
    }

    function meetsTarget(bytes32 hash, uint256 target) external pure returns (bool) {
        return BtcUtils.meetsTarget(hash, target);
    }

    function txid(bytes calldata rawTx) external pure returns (bytes32) {
        return BtcUtils.txid(rawTx);
    }

    function spendsOutpoint(bytes calldata rawTx, bytes32 prevTxid, uint32 prevVout) external pure returns (bool) {
        return BtcUtils.spendsOutpoint(rawTx, prevTxid, prevVout);
    }

    function coinbaseMinerTag(bytes calldata rawTx) external pure returns (address) {
        return BtcUtils.coinbaseMinerTag(rawTx);
    }

    function verifyMerkle(bytes32 leaf, bytes32 root, bytes calldata proof, uint256 index)
        external
        pure
        returns (bool)
    {
        return BtcUtils.verifyMerkle(leaf, root, proof, index);
    }
}
