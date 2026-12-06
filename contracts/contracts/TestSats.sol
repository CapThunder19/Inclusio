// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TestSats (tSATS)
/// @notice Test token standing in for sats until Tachi contracts can hold native BTC.
///         One unit is one sat, so the token has zero decimals.
contract TestSats is ERC20, Ownable {
    error FaucetLimit(uint256 requested, uint256 max);

    uint256 public constant FAUCET_MAX = 10_000_000; // 0.1 BTC worth of test sats per call

    constructor(address admin) ERC20("Test Sats", "tSATS") Ownable(admin) {}

    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice Open faucet for testing, capped per call.
    function faucet(address to, uint256 amount) external {
        if (amount > FAUCET_MAX) revert FaucetLimit(amount, FAUCET_MAX);
        _mint(to, amount);
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
