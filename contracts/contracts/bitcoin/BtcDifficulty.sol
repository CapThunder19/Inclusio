// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BtcUtils} from "./BtcUtils.sol";

/// @title BtcDifficulty
/// @notice Bitcoin mainnet difficulty retargeting (Bitcoin Core's CalculateNextWorkRequired).
/// @dev Kept separate from BtcRelay so each contract fits Tachi's 1,000,000 gas deploy limit.
contract BtcDifficulty {
    uint256 public constant TARGET_TIMESPAN = 14 days;
    uint256 public constant POW_LIMIT = 0x00000000ffff0000000000000000000000000000000000000000000000000000;

    /// @param lastBits bits of the last block of the finished epoch
    /// @param firstTime timestamp of the first block of the finished epoch
    /// @param lastTime timestamp of the last block of the finished epoch
    function retargetBits(uint32 lastBits, uint32 firstTime, uint32 lastTime) external pure returns (uint32) {
        uint256 actual = lastTime > firstTime ? lastTime - firstTime : 0;
        if (actual < TARGET_TIMESPAN / 4) actual = TARGET_TIMESPAN / 4;
        if (actual > TARGET_TIMESPAN * 4) actual = TARGET_TIMESPAN * 4;
        uint256 target = (BtcUtils.bitsToTarget(lastBits) * actual) / TARGET_TIMESPAN;
        if (target > POW_LIMIT) target = POW_LIMIT;
        return BtcUtils.targetToBits(target);
    }
}
