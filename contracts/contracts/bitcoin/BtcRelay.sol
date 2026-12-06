// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BtcUtils} from "./BtcUtils.sol";

interface IBtcDifficulty {
    function retargetBits(uint32 lastBits, uint32 firstTime, uint32 lastTime) external pure returns (uint32);
}

/// @title BtcRelay
/// @notice Bitcoin header chain on Tachi. Anyone can submit headers; each one
///         must extend a known header and carry valid proof-of-work. The relay
///         follows the chain with the most cumulative work and tells consumers
///         which merkle root is confirmed at a height with enough confirmations.
/// @dev Simplifications (documented in SECURITY.md): no median-time-past or
///      future-time checks, and the chain starts from a trusted checkpoint.
///      Security comes from proof-of-work: forging K confirmations costs K real
///      blocks, so consumers must cap payouts well below that cost.
///      Kept small to fit Tachi's 1,000,000 gas deploy limit: merkle proofs are
///      checked by BtcTxVerifier, retargeting by BtcDifficulty.
contract BtcRelay {
    enum Network {
        Mainnet,
        Regtest
    }

    /// @dev two storage slots per header
    struct StoredHeader {
        uint64 height;
        uint32 time;
        uint32 bits;
        uint128 chainWork;
        bytes32 merkleRoot;
    }

    error UnknownParent(bytes32 prevHash);
    error InsufficientWork(bytes32 hash);
    error UnexpectedBits(uint32 got, uint32 expected);
    error BadHeaderBatch();
    error EpochStartUnknown(uint256 epoch);

    uint256 internal constant RETARGET_INTERVAL = 2016;

    Network public immutable network;
    IBtcDifficulty public immutable difficulty;

    mapping(bytes32 hash => StoredHeader) internal _headers;
    /// @dev parent links, used to walk back during a reorg
    mapping(bytes32 hash => bytes32 parent) internal _parent;
    mapping(uint256 height => bytes32 hash) public mainChain;
    /// @dev timestamp of the first block of each difficulty epoch (mainnet rules)
    mapping(uint256 epoch => uint32 time) internal _epochStartTime;

    bytes32 public tip;

    event TipChanged(bytes32 indexed hash, uint64 indexed height);

    /// @notice Starts the relay from a trusted checkpoint header, given pre-parsed.
    /// @param checkpointHash header hash (internal byte order)
    /// @param chainWork cumulative work at the checkpoint (any baseline works, it is only compared)
    /// @param epochStart timestamp of the first block in the checkpoint's epoch (mainnet rules)
    constructor(
        Network network_,
        IBtcDifficulty difficulty_,
        bytes32 checkpointHash,
        bytes32 merkleRoot,
        uint64 height,
        uint32 time,
        uint32 bits,
        uint128 chainWork,
        uint32 epochStart
    ) {
        network = network_;
        difficulty = difficulty_;
        _headers[checkpointHash] = StoredHeader(height, time, bits, chainWork, merkleRoot);
        mainChain[height] = checkpointHash;
        if (epochStart != 0) _epochStartTime[height / RETARGET_INTERVAL] = epochStart;
        tip = checkpointHash;
        emit TipChanged(checkpointHash, height);
    }

    // ---------------------------------------------------------------------
    // Writes
    // ---------------------------------------------------------------------

    /// @notice Adds one or more consecutive 80-byte headers. Already-known headers are skipped,
    ///         so competing relayers never make each other fail.
    function submitHeaders(bytes calldata headers) external {
        if (headers.length == 0 || headers.length % BtcUtils.HEADER_SIZE != 0) revert BadHeaderBatch();
        for (uint256 off = 0; off < headers.length; off += BtcUtils.HEADER_SIZE) {
            _addHeader(headers[off:off + BtcUtils.HEADER_SIZE]);
        }
    }

    function _addHeader(bytes calldata raw) internal {
        bytes32 hash = sha256(abi.encodePacked(sha256(raw)));
        if (_headers[hash].chainWork != 0) return;

        bytes32 prevHash = bytes32(raw[4:36]);
        StoredHeader storage parent = _headers[prevHash];
        if (parent.chainWork == 0) revert UnknownParent(prevHash);
        uint64 height = parent.height + 1;

        uint32 time = _le32(bytes4(raw[68:72]));
        uint32 bits = _le32(bytes4(raw[72:76]));
        uint32 expected = _expectedBits(height, parent.bits, parent.time);
        if (bits != expected) revert UnexpectedBits(bits, expected);

        uint256 target = BtcUtils.bitsToTarget(bits);
        if (!BtcUtils.meetsTarget(hash, target)) revert InsufficientWork(hash);

        uint128 work = parent.chainWork + uint128(BtcUtils.workForTarget(target));
        _headers[hash] = StoredHeader(height, time, bits, work, bytes32(raw[36:68]));
        _parent[hash] = prevHash;
        if (height % RETARGET_INTERVAL == 0) _epochStartTime[height / RETARGET_INTERVAL] = time;

        if (work > _headers[tip].chainWork) _setTip(hash, height);
    }

    function _setTip(bytes32 newTip, uint64 newHeight) internal {
        // Clear heights above the new tip (a shorter chain can carry more work).
        for (uint256 h = uint256(_headers[tip].height); h > newHeight; h--) {
            delete mainChain[h];
        }
        // Walk back until the new branch joins the current main chain.
        bytes32 cursor = newTip;
        uint64 height = newHeight;
        while (mainChain[height] != cursor) {
            mainChain[height] = cursor;
            cursor = _parent[cursor];
            if (cursor == bytes32(0)) break;
            height--;
        }
        tip = newTip;
        emit TipChanged(newTip, newHeight);
    }

    function _le32(bytes4 b) internal pure returns (uint32) {
        uint32 v = uint32(b);
        return (v >> 24) | ((v >> 8) & 0xff00) | ((v << 8) & 0xff0000) | (v << 24);
    }

    /// @dev The bits a header at `height` must carry, given its parent.
    function _expectedBits(uint64 height, uint32 parentBits, uint32 parentTime) internal view returns (uint32) {
        if (network == Network.Regtest || height % RETARGET_INTERVAL != 0) return parentBits;
        uint256 epoch = height / RETARGET_INTERVAL - 1;
        uint32 firstTime = _epochStartTime[epoch];
        if (firstTime == 0) revert EpochStartUnknown(epoch);
        return difficulty.retargetBits(parentBits, firstTime, parentTime);
    }

    // ---------------------------------------------------------------------
    // Reads
    // ---------------------------------------------------------------------

    function tipHeight() public view returns (uint64) {
        return _headers[tip].height;
    }

    /// @notice Number of confirmations a main-chain block at `height` has (0 if not in the main chain).
    function confirmations(uint64 height) public view returns (uint256) {
        uint64 top = tipHeight();
        if (height > top || mainChain[height] == bytes32(0)) return 0;
        return uint256(top - height) + 1;
    }

    /// @notice Merkle root of the main-chain block at `height`, or zero if it has fewer than `minConfirmations`.
    function confirmedRoot(uint64 height, uint256 minConfirmations) external view returns (bytes32) {
        if (confirmations(height) < minConfirmations) return bytes32(0);
        return _headers[mainChain[height]].merkleRoot;
    }
}
