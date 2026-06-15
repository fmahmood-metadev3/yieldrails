// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PolicyManager} from "./PolicyManager.sol";
import {IYieldProtocol} from "./MockYieldProtocol.sol";

/// @title Vault
/// @notice Custodies the treasury's USDC and executes yield moves, but only ever
///         after PolicyManager approves them. An AI agent may PROPOSE actions; it
///         holds no spending authority. Governance (owner) approves in ADVISE mode.
///         In BOUNDED_AUTO / DELEGATED modes the agent may self-execute within
///         policy. Every execution path calls PolicyManager.enforce(), so policy
///         is the hard boundary no caller can cross.
contract Vault is Ownable, ReentrancyGuard {
    enum ExecutionMode {
        ADVISE, // every action requires owner approval
        BOUNDED_AUTO, // agent self-executes actions up to autoExecCap, within policy
        DELEGATED // agent self-executes any policy-passing action
    }

    enum ProposalStatus {
        PENDING, // passed policy preview, awaiting approval
        EXECUTED,
        REJECTED, // rejected by governance
        BLOCKED // failed policy preview at proposal time
    }

    struct Proposal {
        uint256 id;
        PolicyManager.ActionType action;
        address protocol;
        uint256 amount;
        address proposer;
        ProposalStatus status;
        string rationale; // agent's plain-language reasoning
        string policyReason; // why blocked, if BLOCKED
        uint256 createdAt;
    }

    IERC20 public immutable asset; // the treasury token (USDC)
    PolicyManager public policyManager;
    address public agent; // the only address allowed to propose
    ExecutionMode public mode;
    uint256 public autoExecCap; // max size the agent may self-execute in BOUNDED_AUTO

    Proposal[] public proposals;

    // protocol => amount currently deployed there
    mapping(address => uint256) public protocolExposure;
    uint256 public totalDeployed;

    event AgentSet(address indexed agent);
    event ModeSet(ExecutionMode mode, uint256 autoExecCap);
    event PolicyManagerSet(address indexed policyManager);
    event ProposalCreated(
        uint256 indexed id, PolicyManager.ActionType action, address indexed protocol, uint256 amount, string rationale
    );
    event ProposalBlocked(uint256 indexed id, string reason);
    event ProposalExecuted(uint256 indexed id, address indexed protocol, uint256 amount);
    event ProposalRejected(uint256 indexed id);

    modifier onlyAgent() {
        require(msg.sender == agent, "not agent");
        _;
    }

    constructor(IERC20 _asset, address governance) Ownable(governance) {
        asset = _asset;
        mode = ExecutionMode.ADVISE;
    }

    // --------------------------------------------------------------------- //
    // Configuration (governance)
    // --------------------------------------------------------------------- //

    function setPolicyManager(PolicyManager _pm) external onlyOwner {
        policyManager = _pm;
        emit PolicyManagerSet(address(_pm));
    }

    function setAgent(address _agent) external onlyOwner {
        agent = _agent;
        emit AgentSet(_agent);
    }

    function setMode(ExecutionMode _mode, uint256 _autoExecCap) external onlyOwner {
        mode = _mode;
        autoExecCap = _autoExecCap;
        emit ModeSet(_mode, _autoExecCap);
    }

    // --------------------------------------------------------------------- //
    // Vault state the PolicyManager reads (IVaultView)
    // --------------------------------------------------------------------- //

    function idleBalance() public view returns (uint256) {
        return asset.balanceOf(address(this));
    }

    function totalTreasury() public view returns (uint256) {
        return idleBalance() + totalDeployed;
    }

    // --------------------------------------------------------------------- //
    // Proposal lifecycle
    // --------------------------------------------------------------------- //

    /// @notice Agent proposes an action. The policy is previewed immediately:
    ///         a breach is recorded as BLOCKED (the visible rejection), a pass is
    ///         PENDING. In auto modes a passing, in-envelope action self-executes.
    function propose(PolicyManager.ActionType action, address protocol, uint256 amount, string calldata rationale)
        external
        onlyAgent
        nonReentrant
        returns (uint256 id)
    {
        id = proposals.length;
        (bool ok, string memory reason) = policyManager.evaluate(address(this), action, protocol, amount);

        proposals.push(
            Proposal({
                id: id,
                action: action,
                protocol: protocol,
                amount: amount,
                proposer: msg.sender,
                status: ok ? ProposalStatus.PENDING : ProposalStatus.BLOCKED,
                rationale: rationale,
                policyReason: ok ? "" : reason,
                createdAt: block.timestamp
            })
        );
        emit ProposalCreated(id, action, protocol, amount, rationale);

        if (!ok) {
            emit ProposalBlocked(id, reason);
            return id;
        }

        // auto-execution paths
        if (mode == ExecutionMode.DELEGATED) {
            _execute(id);
        } else if (mode == ExecutionMode.BOUNDED_AUTO && amount <= autoExecCap) {
            _execute(id);
        }
    }

    /// @notice Governance approves a pending proposal, executing it.
    function approve(uint256 id) external onlyOwner nonReentrant {
        require(proposals[id].status == ProposalStatus.PENDING, "not pending");
        _execute(id);
    }

    /// @notice Governance rejects a pending proposal without executing.
    function reject(uint256 id) external onlyOwner {
        require(proposals[id].status == ProposalStatus.PENDING, "not pending");
        proposals[id].status = ProposalStatus.REJECTED;
        emit ProposalRejected(id);
    }

    // --------------------------------------------------------------------- //
    // Execution (policy enforced strictly here)
    // --------------------------------------------------------------------- //

    function _execute(uint256 id) internal {
        Proposal storage p = proposals[id];

        // Hard boundary: re-check against live state and REVERT on any breach.
        policyManager.enforce(address(this), p.action, p.protocol, p.amount);

        if (p.action == PolicyManager.ActionType.DEPOSIT) {
            asset.approve(p.protocol, p.amount);
            IYieldProtocol(p.protocol).deposit(p.amount);
            protocolExposure[p.protocol] += p.amount;
            totalDeployed += p.amount;
        } else {
            IYieldProtocol(p.protocol).withdraw(p.amount);
            protocolExposure[p.protocol] -= p.amount;
            totalDeployed -= p.amount;
        }

        p.status = ProposalStatus.EXECUTED;
        emit ProposalExecuted(id, p.protocol, p.amount);
    }

    // --------------------------------------------------------------------- //
    // Views for the dashboard
    // --------------------------------------------------------------------- //

    function proposalCount() external view returns (uint256) {
        return proposals.length;
    }

    function getProposal(uint256 id) external view returns (Proposal memory) {
        return proposals[id];
    }

    /// @notice Funding the treasury (anyone can top up idle USDC).
    function deposit(uint256 amount) external nonReentrant {
        asset.transferFrom(msg.sender, address(this), amount);
    }
}
