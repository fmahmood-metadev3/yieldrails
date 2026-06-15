// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockUSDC
/// @notice A 6-decimal ERC20 standing in for USDC during the buildathon demo.
///         Anyone can mint via faucet() so the demo and tests never block on
///         testnet faucets. Swap for canonical USDC on a real deployment.
contract MockUSDC is ERC20 {
    constructor() ERC20("Mock USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Open faucet for demo/testing convenience.
    function faucet(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
