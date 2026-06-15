// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Read-only view of vault state the policy needs to judge portfolio rules.
interface IVaultView {
    function idleBalance() external view returns (uint256);
    function protocolExposure(address protocol) external view returns (uint256);
    function totalDeployed() external view returns (uint256);
    function totalTreasury() external view returns (uint256);
}

/// @title PolicyManager
/// @notice The authority in YieldRails. Holds the treasury rulebook and decides
///         whether a proposed action is allowed. It evaluates two layers of rules:
///
///         PER-ACTION rules  - is the protocol approved? is the single move under cap?
///         PORTFOLIO rules   - would the move breach AGGREGATE limits given the
///                             vault's CURRENT positions? (exposure cap, min idle,
///                             concentration). This second layer is what a plain
///                             allow-list / spend-limit module cannot express.
///
///         The agent never holds authority; the Vault asks this contract before
///         every move, and this contract reads live vault state to decide.
contract PolicyManager is Ownable {
    enum ActionType {
        DEPOSIT,
        WITHDRAW
    }

    struct Policy {
        uint256 perActionCap; // max size of any single action (token units)
        uint256 minIdleBalance; // vault must retain at least this much idle (token units)
        uint256 defaultExposureCap; // max total exposure to any one protocol (token units)
        uint256 maxConcentrationBps; // max share of treasury in one protocol (basis points, 10000 = 100%)
    }

    Policy public policy;

    // protocol => approved for deposits
    mapping(address => bool) public approvedProtocol;
    // protocol => per-protocol exposure cap override (0 = use defaultExposureCap)
    mapping(address => uint256) public exposureCapOverride;

    event PolicyUpdated(
        uint256 perActionCap,
        uint256 minIdleBalance,
        uint256 defaultExposureCap,
        uint256 maxConcentrationBps
    );
    event ProtocolApprovalSet(address indexed protocol, bool approved);
    event ExposureCapOverrideSet(address indexed protocol, uint256 cap);

    constructor(
        address governance,
        uint256 perActionCap,
        uint256 minIdleBalance,
        uint256 defaultExposureCap,
        uint256 maxConcentrationBps
    ) Ownable(governance) {
        require(maxConcentrationBps <= 10_000, "bps>100%");
        policy = Policy(perActionCap, minIdleBalance, defaultExposureCap, maxConcentrationBps);
        emit PolicyUpdated(perActionCap, minIdleBalance, defaultExposureCap, maxConcentrationBps);
    }

    // --------------------------------------------------------------------- //
    // Governance configuration
    // --------------------------------------------------------------------- //

    function setPolicy(
        uint256 perActionCap,
        uint256 minIdleBalance,
        uint256 defaultExposureCap,
        uint256 maxConcentrationBps
    ) external onlyOwner {
        require(maxConcentrationBps <= 10_000, "bps>100%");
        policy = Policy(perActionCap, minIdleBalance, defaultExposureCap, maxConcentrationBps);
        emit PolicyUpdated(perActionCap, minIdleBalance, defaultExposureCap, maxConcentrationBps);
    }

    function setProtocolApproval(address protocol, bool approved) external onlyOwner {
        approvedProtocol[protocol] = approved;
        emit ProtocolApprovalSet(protocol, approved);
    }

    function setExposureCapOverride(address protocol, uint256 cap) external onlyOwner {
        exposureCapOverride[protocol] = cap;
        emit ExposureCapOverrideSet(protocol, cap);
    }

    function exposureCap(address protocol) public view returns (uint256) {
        uint256 ovr = exposureCapOverride[protocol];
        return ovr == 0 ? policy.defaultExposureCap : ovr;
    }

    // --------------------------------------------------------------------- //
    // The decision
    // --------------------------------------------------------------------- //

    /// @notice Non-reverting evaluation. Returns whether an action is allowed and,
    ///         if not, a human-readable reason. Used by the agent and the UI to
    ///         preview a proposal, and by the Vault to record why something was
    ///         blocked. `vault` state is read live so portfolio rules reflect reality.
    function evaluate(address vault, ActionType action, address protocol, uint256 amount)
        public
        view
        returns (bool ok, string memory reason)
    {
        if (amount == 0) return (false, "amount is zero");

        IVaultView v = IVaultView(vault);

        if (action == ActionType.DEPOSIT) {
            // --- per-action rules ---
            if (!approvedProtocol[protocol]) return (false, "protocol not approved");
            if (amount > policy.perActionCap) return (false, "exceeds per-action cap");
            if (amount > v.idleBalance()) return (false, "insufficient idle balance");

            // --- portfolio rules (evaluated against current vault state) ---
            if (v.idleBalance() - amount < policy.minIdleBalance) {
                return (false, "would breach minimum idle balance");
            }
            uint256 newExposure = v.protocolExposure(protocol) + amount;
            if (newExposure > exposureCap(protocol)) {
                return (false, "would breach protocol exposure cap");
            }
            // concentration: this protocol's share of total treasury after the move
            // total treasury is unchanged by a deposit (idle -> deployed), so use current total
            uint256 total = v.totalTreasury();
            if (total > 0 && newExposure * 10_000 > policy.maxConcentrationBps * total) {
                return (false, "would breach concentration limit");
            }
            return (true, "");
        } else {
            // WITHDRAW: always allow de-risking, bounded by what is actually deployed.
            if (amount > v.protocolExposure(protocol)) {
                return (false, "exceeds deployed amount in protocol");
            }
            return (true, "");
        }
    }

    /// @notice Strict evaluation used at execution time. Reverts on any breach so
    ///         no path can move funds outside policy, regardless of caller.
    function enforce(address vault, ActionType action, address protocol, uint256 amount) external view {
        (bool ok, string memory reason) = evaluate(vault, action, protocol, amount);
        require(ok, reason);
    }
}
