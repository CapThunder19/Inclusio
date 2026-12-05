// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BtcUtils
/// @notice Parsing and hashing helpers for Bitcoin headers, transactions and merkle proofs.
/// @dev All hashes are kept in Bitcoin's internal byte order (the raw sha256d output),
///      which is the reverse of what block explorers display.
///      Transactions must use the legacy (non-witness) serialization, so that
///      sha256d(tx) is the txid. Callers strip witness data off-chain.
library BtcUtils {
    error OutOfBounds();
    error WitnessSerialization();
    error TrailingBytes();
    error NegativeTarget();
    error NotCoinbase();

    uint256 internal constant HEADER_SIZE = 80;

    /// @dev "INCL" marker a miner puts in its coinbase scriptSig, followed by a 20-byte payout address.
    bytes4 internal constant MINER_TAG = 0x494e434c;

    // ---------------------------------------------------------------------
    // Hashing
    // ---------------------------------------------------------------------

    function sha256d(bytes memory data) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(data)));
    }

    /// @notice Reverses the byte order of a 32-byte word (internal <-> display order).
    function reverse32(bytes32 input) internal pure returns (bytes32) {
        uint256 v = uint256(input);
        v = ((v & 0xFF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00) >> 8)
            | ((v & 0x00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF) << 8);
        v = ((v & 0xFFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000) >> 16)
            | ((v & 0x0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF) << 16);
        v = ((v & 0xFFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000) >> 32)
            | ((v & 0x00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF) << 32);
        v = ((v & 0xFFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF0000000000000000) >> 64)
            | ((v & 0x0000000000000000FFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF) << 64);
        v = (v >> 128) | (v << 128);
        return bytes32(v);
    }

    // ---------------------------------------------------------------------
    // Little-endian readers
    // ---------------------------------------------------------------------

    function readU16LE(bytes memory b, uint256 off) internal pure returns (uint16) {
        if (off + 2 > b.length) revert OutOfBounds();
        return uint16(uint8(b[off])) | (uint16(uint8(b[off + 1])) << 8);
    }

    function readU32LE(bytes memory b, uint256 off) internal pure returns (uint32) {
        if (off + 4 > b.length) revert OutOfBounds();
        return uint32(uint8(b[off])) | (uint32(uint8(b[off + 1])) << 8) | (uint32(uint8(b[off + 2])) << 16)
            | (uint32(uint8(b[off + 3])) << 24);
    }

    function readU64LE(bytes memory b, uint256 off) internal pure returns (uint64) {
        if (off + 8 > b.length) revert OutOfBounds();
        uint64 v;
        for (uint256 i = 0; i < 8; i++) {
            v |= uint64(uint8(b[off + i])) << uint64(8 * i);
        }
        return v;
    }

    function readBytes32(bytes memory b, uint256 off) internal pure returns (bytes32 r) {
        if (off + 32 > b.length) revert OutOfBounds();
        assembly {
            r := mload(add(add(b, 32), off))
        }
    }

    /// @return value the decoded integer
    /// @return size number of bytes the varint occupied
    function readVarInt(bytes memory b, uint256 off) internal pure returns (uint256 value, uint256 size) {
        if (off >= b.length) revert OutOfBounds();
        uint8 prefix = uint8(b[off]);
        if (prefix < 0xfd) return (prefix, 1);
        if (prefix == 0xfd) return (readU16LE(b, off + 1), 3);
        if (prefix == 0xfe) return (readU32LE(b, off + 1), 5);
        return (readU64LE(b, off + 1), 9);
    }

    // ---------------------------------------------------------------------
    // Headers
    // ---------------------------------------------------------------------

    struct Header {
        bytes32 hash;
        bytes32 prevHash;
        bytes32 merkleRoot;
        uint32 time;
        uint32 bits;
    }

    /// @notice Parses the 80-byte header starting at `off` in `data`.
    function parseHeader(bytes memory data, uint256 off) internal pure returns (Header memory h) {
        if (off + HEADER_SIZE > data.length) revert OutOfBounds();
        bytes memory raw = new bytes(HEADER_SIZE);
        for (uint256 i = 0; i < HEADER_SIZE; i++) {
            raw[i] = data[off + i];
        }
        h.hash = sha256d(raw);
        h.prevHash = readBytes32(raw, 4);
        h.merkleRoot = readBytes32(raw, 36);
        h.time = readU32LE(raw, 68);
        h.bits = readU32LE(raw, 72);
    }

    /// @notice Expands compact "bits" into the full 256-bit target.
    function bitsToTarget(uint32 bits) internal pure returns (uint256) {
        if (bits & 0x00800000 != 0) revert NegativeTarget();
        uint256 exponent = bits >> 24;
        uint256 mantissa = bits & 0x007fffff;
        if (exponent <= 3) return mantissa >> (8 * (3 - exponent));
        return mantissa << (8 * (exponent - 3));
    }

    /// @notice Compact encoding of a target, matching Bitcoin Core's GetCompact.
    function targetToBits(uint256 target) internal pure returns (uint32) {
        uint256 size = 0;
        for (uint256 t = target; t != 0; t >>= 8) {
            size++;
        }
        uint256 compact = size <= 3 ? target << (8 * (3 - size)) : target >> (8 * (size - 3));
        if (compact & 0x00800000 != 0) {
            compact >>= 8;
            size++;
        }
        return uint32(compact | (size << 24));
    }

    /// @notice Expected work for a block at `target`, as Bitcoin Core computes it.
    function workForTarget(uint256 target) internal pure returns (uint256) {
        return (~target / (target + 1)) + 1;
    }

    /// @notice True if the header hash (internal order) meets its target.
    function meetsTarget(bytes32 hash, uint256 target) internal pure returns (bool) {
        return uint256(reverse32(hash)) <= target;
    }

    // ---------------------------------------------------------------------
    // Transactions
    // ---------------------------------------------------------------------

    /// @notice Computes the txid of a legacy-serialized transaction.
    /// @dev 64-byte transactions are rejected because they can be confused with
    ///      inner merkle nodes (a known SPV weakness).
    function txid(bytes memory rawTx) internal pure returns (bytes32) {
        if (rawTx.length == 64) revert OutOfBounds();
        return sha256d(rawTx);
    }

    /// @notice Validates the structure of a legacy-serialized transaction and
    ///         reports whether any input spends `prevTxid:prevVout`.
    function spendsOutpoint(bytes memory rawTx, bytes32 prevTxid, uint32 prevVout) internal pure returns (bool found) {
        uint256 off = 4; // version
        if (rawTx.length > 5 && rawTx[4] == 0x00) revert WitnessSerialization();

        (uint256 nIn, uint256 sz) = readVarInt(rawTx, off);
        off += sz;
        for (uint256 i = 0; i < nIn; i++) {
            if (readBytes32(rawTx, off) == prevTxid && readU32LE(rawTx, off + 32) == prevVout) {
                found = true;
            }
            off += 36;
            uint256 scriptLen;
            (scriptLen, sz) = readVarInt(rawTx, off);
            off += sz + scriptLen + 4; // script + sequence
        }
        off = _skipOutputs(rawTx, off);
        if (off + 4 != rawTx.length) revert TrailingBytes();
    }

    /// @notice Reads the miner payout address tagged in a coinbase transaction.
    /// @return miner the tagged address, or address(0) if the coinbase carries no tag
    function coinbaseMinerTag(bytes memory rawTx) internal pure returns (address miner) {
        uint256 off = 4;
        if (rawTx.length > 5 && rawTx[4] == 0x00) revert WitnessSerialization();

        (uint256 nIn, uint256 sz) = readVarInt(rawTx, off);
        off += sz;
        if (nIn != 1) revert NotCoinbase();
        if (readBytes32(rawTx, off) != bytes32(0) || readU32LE(rawTx, off + 32) != type(uint32).max) {
            revert NotCoinbase();
        }
        off += 36;
        uint256 scriptLen;
        (scriptLen, sz) = readVarInt(rawTx, off);
        off += sz;
        uint256 scriptStart = off;
        uint256 scriptEnd = off + scriptLen;
        if (scriptEnd > rawTx.length) revert OutOfBounds();

        for (uint256 i = scriptStart; i + 24 <= scriptEnd; i++) {
            if (
                rawTx[i] == MINER_TAG[0] && rawTx[i + 1] == MINER_TAG[1] && rawTx[i + 2] == MINER_TAG[2]
                    && rawTx[i + 3] == MINER_TAG[3]
            ) {
                uint160 a;
                for (uint256 j = 0; j < 20; j++) {
                    a = (a << 8) | uint160(uint8(rawTx[i + 4 + j]));
                }
                miner = address(a);
                break;
            }
        }

        off = scriptEnd + 4; // sequence
        off = _skipOutputs(rawTx, off);
        if (off + 4 != rawTx.length) revert TrailingBytes();
    }

    function _skipOutputs(bytes memory rawTx, uint256 off) private pure returns (uint256) {
        (uint256 nOut, uint256 sz) = readVarInt(rawTx, off);
        off += sz;
        for (uint256 i = 0; i < nOut; i++) {
            off += 8; // value
            uint256 scriptLen;
            (scriptLen, sz) = readVarInt(rawTx, off);
            off += sz + scriptLen;
        }
        return off;
    }

    // ---------------------------------------------------------------------
    // Merkle proofs
    // ---------------------------------------------------------------------

    /// @notice Verifies that `leaf` is at position `index` in a block with `root`.
    /// @param proof concatenated 32-byte sibling hashes, leaf level first
    function verifyMerkle(bytes32 leaf, bytes32 root, bytes memory proof, uint256 index) internal pure returns (bool) {
        if (proof.length % 32 != 0) return false;
        bytes32 h = leaf;
        uint256 levels = proof.length / 32;
        for (uint256 i = 0; i < levels; i++) {
            bytes32 sibling = readBytes32(proof, i * 32);
            h = (index & 1) == 1 ? sha256d(abi.encodePacked(sibling, h)) : sha256d(abi.encodePacked(h, sibling));
            index >>= 1;
        }
        return index == 0 && h == root;
    }
}
