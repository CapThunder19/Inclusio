// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BtcUtils} from "./BtcUtils.sol";

/// @title BtcRelay
/// @notice Bitcoin header chain on Tachi. Anyone can submit headers; each one
///         must extend a known header and carry valid proof-of-work. The relay
///         follows the chain with the most cumulative work and answers
///         "was this transaction confirmed at least N times?".
/// @dev Simplifications (documented in SECURITY.md): no median-time-past or
///      future-time checks, and the chain starts from a trusted checkpoint.
///      Security comes from proof-of-work: forging K confirmations costs K real
///      blocks, so consumers must cap payouts well below that cost.
contract BtcRelay {
    enum Network {
        Mainnet,
        Regtest
    }

    struct StoredHeader {
        uint64 height;
        uint32 time;
        uint32 bits;
        bytes32 merkleRoot;
        uint256 chainWork;
    }

    error UnknownParent(bytes32 prevHash);
    error InsufficientWork(bytes32 hash);
    error UnexpectedBits(uint32 got, uint32 expected);
    error BadHeaderBatch();
    error EpochStartUnknown(uint256 epoch);

    uint256 public constant RETARGET_INTERVAL = 2016;
    uint256 public constant TARGET_TIMESPAN = 14 days;
    uint256 public constant MAINNET_POW_LIMIT = 0x00000000ffff0000000000000000000000000000000000000000000000000000;
    uint256 public constant REGTEST_POW_LIMIT = 0x7fffff0000000000000000000000000000000000000000000000000000000000;

    Network public immutable network;

    mapping(bytes32 hash => StoredHeader) internal _headers;
    /// @dev parent links, used to walk back during a reorg
    mapping(bytes32 hash => bytes32 parent) internal _parent;
    mapping(uint256 height => bytes32 hash) public mainChain;
    /// @dev timestamp of the first block of each difficulty epoch (mainnet rules)
    mapping(uint256 epoch => uint32 time) public epochStartTime;

    bytes32 public tip;
    uint64 public tipHeight;

    event HeaderAdded(bytes32 indexed hash, uint64 indexed height);
    event TipChanged(bytes32 indexed hash, uint64 indexed height, uint256 chainWork);

    /// @param checkpoint 80-byte header the relay trusts as its starting point
    /// @param height height of `checkpoint`
    /// @param chainWork cumulative work at `checkpoint` (any baseline works, it is only compared)
    /// @param checkpointEpochStart timestamp of the first block in the checkpoint's epoch
    constructor(Network network_, bytes memory checkpoint, uint64 height, uint256 chainWork, uint32 checkpointEpochStart) {
        if (checkpoint.length != BtcUtils.HEADER_SIZE) revert BadHeaderBatch();
        network = network_;
        BtcUtils.Header memory h = BtcUtils.parseHeader(checkpoint, 0);
        _headers[h.hash] = StoredHeader(height, h.time, h.bits, h.merkleRoot, chainWork);
        mainChain[height] = h.hash;
        epochStartTime[height / RETARGET_INTERVAL] = checkpointEpochStart;
        tip = h.hash;
        tipHeight = height;
        emit HeaderAdded(h.hash, height);
        emit TipChanged(h.hash, height, chainWork);
    }

    // ---------------------------------------------------------------------
    // Writes
    // ---------------------------------------------------------------------

    /// @notice Adds one or more consecutive 80-byte headers. Already-known headers are skipped,
    ///         so competing relayers never make each other fail.
    function submitHeaders(bytes calldata headers) external {
        if (headers.length == 0 || headers.length % BtcUtils.HEADER_SIZE != 0) revert BadHeaderBatch();
        bytes memory data = headers;
        for (uint256 off = 0; off < data.length; off += BtcUtils.HEADER_SIZE) {
            _addHeader(BtcUtils.parseHeader(data, off));
        }
    }

    function _addHeader(BtcUtils.Header memory h) internal {
        if (_headers[h.hash].chainWork != 0) return;

        StoredHeader storage parent = _headers[h.prevHash];
        if (parent.chainWork == 0) revert UnknownParent(h.prevHash);
        uint64 height = parent.height + 1;

        uint32 expected = expectedBits(height, parent.bits, parent.time);
        if (h.bits != expected) revert UnexpectedBits(h.bits, expected);

        uint256 target = BtcUtils.bitsToTarget(h.bits);
        if (!BtcUtils.meetsTarget(h.hash, target)) revert InsufficientWork(h.hash);

        uint256 work = parent.chainWork + BtcUtils.workForTarget(target);
        _headers[h.hash] = StoredHeader(height, h.time, h.bits, h.merkleRoot, work);
        _parent[h.hash] = h.prevHash;
        if (height % RETARGET_INTERVAL == 0) epochStartTime[height / RETARGET_INTERVAL] = h.time;
        emit HeaderAdded(h.hash, height);

        if (work > _headers[tip].chainWork) _setTip(h.hash, height);
    }

    function _setTip(bytes32 newTip, uint64 newHeight) internal {
        // Clear heights above the new tip (a shorter chain can carry more work).
        for (uint256 hgt = uint256(tipHeight); hgt > newHeight; hgt--) {
            delete mainChain[hgt];
        }
        // Walk back until the new branch joins the current main chain.
        bytes32 cursor = newTip;
        uint64 hgt2 = newHeight;
        while (mainChain[hgt2] != cursor) {
            mainChain[hgt2] = cursor;
            cursor = _parentOf(cursor);
            if (cursor == bytes32(0)) break;
            hgt2--;
        }
        tip = newTip;
        tipHeight = newHeight;
        emit TipChanged(newTip, newHeight, _headers[newTip].chainWork);
    }

    function _parentOf(bytes32 hash) internal view returns (bytes32) {
        return _parent[hash];
    }

    // ---------------------------------------------------------------------
    // Difficulty rules
    // ---------------------------------------------------------------------

    /// @notice The bits a header at `height` must carry, given its parent.
    function expectedBits(uint64 height, uint32 parentBits, uint32 parentTime) public view returns (uint32) {
        if (network == Network.Regtest || height % RETARGET_INTERVAL != 0) return parentBits;

        uint256 epoch = height / RETARGET_INTERVAL - 1;
        uint32 firstTime = epochStartTime[epoch];
        if (firstTime == 0) revert EpochStartUnknown(epoch);
        return retargetBits(parentBits, firstTime, parentTime);
    }

    /// @notice Bitcoin Core's CalculateNextWorkRequired for mainnet.
    function retargetBits(uint32 lastBits, uint32 firstTime, uint32 lastTime) public pure returns (uint32) {
        uint256 actual = lastTime > firstTime ? lastTime - firstTime : 0;
        if (actual < TARGET_TIMESPAN / 4) actual = TARGET_TIMESPAN / 4;
        if (actual > TARGET_TIMESPAN * 4) actual = TARGET_TIMESPAN * 4;
        uint256 target = (BtcUtils.bitsToTarget(lastBits) * actual) / TARGET_TIMESPAN;
        if (target > MAINNET_POW_LIMIT) target = MAINNET_POW_LIMIT;
        return BtcUtils.targetToBits(target);
    }

    // ---------------------------------------------------------------------
    // Reads
    // ---------------------------------------------------------------------

    function getHeader(bytes32 hash) external view returns (StoredHeader memory) {
        return _headers[hash];
    }

    function isKnown(bytes32 hash) external view returns (bool) {
        return _headers[hash].chainWork != 0;
    }

    /// @notice Number of confirmations a main-chain block at `height` has (0 if not in the main chain).
    function confirmations(uint64 height) public view returns (uint256) {
        if (height > tipHeight || mainChain[height] == bytes32(0)) return 0;
        return uint256(tipHeight - height) + 1;
    }

    /// @notice True if `txid` is in the main-chain block at `height` with at least `minConfirmations`.
    /// @param proof concatenated 32-byte merkle siblings, leaf level first
    function verifyTx(bytes32 txid, uint64 height, bytes calldata proof, uint256 index, uint256 minConfirmations)
        external
        view
        returns (bool)
    {
        if (confirmations(height) < minConfirmations) return false;
        bytes32 blockHash = mainChain[height];
        return BtcUtils.verifyMerkle(txid, _headers[blockHash].merkleRoot, proof, index);
    }
}
