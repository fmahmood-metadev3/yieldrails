export const VAULT_ABI = [
  "function idleBalance() view returns (uint256)",
  "function totalDeployed() view returns (uint256)",
  "function totalTreasury() view returns (uint256)",
  "function protocolExposure(address) view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function getProposal(uint256) view returns (tuple(uint256 id, uint8 action, address protocol, uint256 amount, address proposer, uint8 status, string rationale, string policyReason, uint256 createdAt))",
  "function mode() view returns (uint8)",
  "function agent() view returns (address)",
  "function approve(uint256 id)",
  "function reject(uint256 id)",
];

export const POLICY_ABI = [
  "function policy() view returns (uint256 perActionCap, uint256 minIdleBalance, uint256 defaultExposureCap, uint256 maxConcentrationBps)",
  "function exposureCap(address) view returns (uint256)",
  "function approvedProtocol(address) view returns (bool)",
];

export const PROTOCOL_ABI = [
  "function name() view returns (string)",
  "function currentApyBps() view returns (uint256)",
];

export const STATUS = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"];
export const ACTION = ["DEPOSIT", "WITHDRAW"];
export const MODE = ["Advise", "Bounded-auto", "Delegated"];
