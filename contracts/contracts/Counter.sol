// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Toolchain check: confirms compile, test and Tachi Signet deploy all work.
contract Counter {
    uint256 public count;

    event Incremented(address indexed by, uint256 count);

    function increment() external {
        count += 1;
        emit Incremented(msg.sender, count);
    }
}
