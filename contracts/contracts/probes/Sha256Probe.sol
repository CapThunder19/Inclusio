// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Checks that the SHA-256 precompile (0x02) works on the target chain.
/// @dev Meant to be run as a simulated deploy: the constructor double-hashes
///      `data` `rounds` times and returns the last digest as the "runtime code",
///      so a read-only deploy simulation returns the hash without spending gas.
contract Sha256Probe {
    constructor(bytes memory data, uint256 rounds) {
        bytes32 digest;
        for (uint256 i = 0; i < rounds; i++) {
            digest = sha256(abi.encodePacked(sha256(data)));
        }
        assembly {
            mstore(0, digest)
            return(0, 32)
        }
    }
}
