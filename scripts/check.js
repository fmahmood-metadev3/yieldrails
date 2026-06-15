// Read back live state from a deployment to confirm it is wired and funded.
// Usage: npx hardhat run scripts/check.js --network <net>
const { ethers } = require("hardhat");
const fs = require("fs");

const fmt = (x) => Number(ethers.formatUnits(x, 6)).toLocaleString();
const StatusName = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"];

async function main() {
  if (!fs.existsSync("deployment.json")) throw new Error("deployment.json not found - deploy first");
  const d = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const c = d.contracts;

  const vault = await ethers.getContractAt("Vault", c.Vault);
  const pm = await ethers.getContractAt("PolicyManager", c.PolicyManager);

  console.log(`Network chainId ${d.chainId}`);
  console.log(`Vault          ${c.Vault}`);
  console.log(`PolicyManager  ${c.PolicyManager}`);
  console.log(`Agent          ${await vault.agent()}`);
  console.log(`Mode           ${["ADVISE", "BOUNDED_AUTO", "DELEGATED"][Number(await vault.mode())]}`);
  console.log("");
  console.log(`Treasury total ${fmt(await vault.totalTreasury())} USDC`);
  console.log(`  deployed     ${fmt(await vault.totalDeployed())} USDC`);
  console.log(`  idle         ${fmt(await vault.idleBalance())} USDC`);
  console.log("");

  for (const name of Object.keys(c)) {
    if (["USDC", "Vault", "PolicyManager"].includes(name)) continue;
    const addr = c[name];
    const exposure = await vault.protocolExposure(addr);
    const cap = await pm.exposureCap(addr);
    const approved = await pm.approvedProtocol(addr);
    console.log(`${name.padEnd(10)} exposure ${fmt(exposure)} / cap ${fmt(cap)} USDC  ${approved ? "[approved]" : "[NOT approved]"}`);
  }

  const n = Number(await vault.proposalCount());
  console.log(`\nProposals: ${n}`);
  for (let i = Math.max(0, n - 6); i < n; i++) {
    const p = await vault.getProposal(i);
    console.log(`  #${i} ${StatusName[Number(p.status)]} ${fmt(p.amount)} USDC${p.policyReason ? " (" + p.policyReason + ")" : ""}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
