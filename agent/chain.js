// Chain wiring for the agent: loads the deployment, connects the agent signer,
// and exposes typed contract handles. Uses ethers v6.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const config = require("./config");

// Minimal ABIs - only what the agent needs.
const VAULT_ABI = [
  "function idleBalance() view returns (uint256)",
  "function totalDeployed() view returns (uint256)",
  "function totalTreasury() view returns (uint256)",
  "function protocolExposure(address) view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function getProposal(uint256) view returns (tuple(uint256 id, uint8 action, address protocol, uint256 amount, address proposer, uint8 status, string rationale, string policyReason, uint256 createdAt))",
  "function propose(uint8 action, address protocol, uint256 amount, string rationale) returns (uint256)",
];
const POLICY_ABI = [
  "function evaluate(address vault, uint8 action, address protocol, uint256 amount) view returns (bool ok, string reason)",
  "function approvedProtocol(address) view returns (bool)",
  "function exposureCap(address) view returns (uint256)",
  "function policy() view returns (uint256 perActionCap, uint256 minIdleBalance, uint256 defaultExposureCap, uint256 maxConcentrationBps)",
];
const PROTOCOL_ABI = [
  "function name() view returns (string)",
  "function currentApyBps() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];

function loadDeployment() {
  const p = path.resolve(config.deploymentPath);
  if (!fs.existsSync(p)) {
    throw new Error(
      `deployment.json not found at ${p}. Run: npx hardhat run scripts/deploy.js --network <net>`
    );
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function connect() {
  const deployment = loadDeployment();
  const provider = new ethers.JsonRpcProvider(config.rpcUrl);
  if (!config.privateKey) {
    throw new Error("Set AGENT_PRIVATE_KEY (or PRIVATE_KEY) in the environment.");
  }
  const signer = new ethers.Wallet(config.privateKey, provider);

  const c = deployment.contracts;
  const vault = new ethers.Contract(c.Vault, VAULT_ABI, signer);
  const policy = new ethers.Contract(c.PolicyManager, POLICY_ABI, provider);

  // protocols: everything in contracts that exposes currentApyBps (Aave, Compound)
  const protocolNames = Object.keys(c).filter((k) => !["USDC", "Vault", "PolicyManager"].includes(k));
  const protocols = protocolNames.map((name) => ({
    name,
    address: c[name],
    contract: new ethers.Contract(c[name], PROTOCOL_ABI, provider),
  }));

  return { deployment, provider, signer, vault, policy, protocols };
}

module.exports = { connect, loadDeployment };
