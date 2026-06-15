// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title IYieldProtocol
/// @notice Minimal interface YieldRails expects from any yield venue.
///         Real adapters (Aave, Compound) implement the same shape.
interface IYieldProtocol {
    function deposit(uint256 amount) external;
    function withdraw(uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
    function asset() external view returns (address);
    function currentApyBps() external view returns (uint256);
}

/// @title MockYieldProtocol
/// @notice A controlled, deterministic stand-in for a lending market like Aave.
///         Tracks per-depositor principal and can accrue yield on command so the
///         demo is fully reproducible. A real deployment swaps this for an
///         adapter over a live Arbitrum protocol behind the same interface.
contract MockYieldProtocol is IYieldProtocol {
    IERC20 public immutable token;
    string public name;
    uint256 public apyBps; // advertised APY in basis points, for the agent to read

    mapping(address => uint256) private _balances;

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event YieldAccrued(address indexed account, uint256 amount);

    constructor(IERC20 _token, string memory _name, uint256 _apyBps) {
        token = _token;
        name = _name;
        apyBps = _apyBps;
    }

    function asset() external view returns (address) {
        return address(token);
    }

    function currentApyBps() external view returns (uint256) {
        return apyBps;
    }

    function setApyBps(uint256 _apyBps) external {
        apyBps = _apyBps;
    }

    function deposit(uint256 amount) external {
        require(amount > 0, "amount=0");
        token.transferFrom(msg.sender, address(this), amount);
        _balances[msg.sender] += amount;
        emit Deposited(msg.sender, amount);
    }

    function withdraw(uint256 amount) external {
        require(_balances[msg.sender] >= amount, "insufficient balance");
        _balances[msg.sender] -= amount;
        token.transfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    function balanceOf(address account) external view returns (uint256) {
        return _balances[account];
    }

    /// @notice Demo helper: credit simulated yield to an account's balance.
    ///         Requires the protocol to hold enough token to back it.
    function accrueYield(address account, uint256 amount) external {
        _balances[account] += amount;
        emit YieldAccrued(account, amount);
    }
}
