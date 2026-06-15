const { ethers } = require("hardhat");
const fs = require("fs");

const USDC = (n) => ethers.parseUnits(n.toString(), 6);
const fmt = (x) => ethers.formatUnits(x, 6);
const ActionType = { DEPOSIT: 0, WITHDRAW: 1 };
const StatusName = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"];

// Runs the canonical demo against a fresh local deployment:
//   Moment 1: a sound recommendation passes policy and executes.
//   Moment 2: an out-of-bounds recommendation is rejected onchain by the contract.
async function main() {
  const [gov, agent] = await ethers.getSigners();

  // Fresh deployment in-process (use deploy.js for a persisted testnet deployment).
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const vault = await (await ethers.getContractFactory("Vault")).deploy(await usdc.getAddress(), gov.address);
  const pm = await (await ethers.getContractFactory("PolicyManager")).deploy(
    gov.address, USDC(60_000), USDC(10_000), USDC(50_000), 6000
  );
  const aave = await (await ethers.getContractFactory("MockYieldProtocol")).deploy(await usdc.getAddress(), "Aave", 480);

  await vault.setPolicyManager(await pm.getAddress());
  await vault.setAgent(agent.address);
  await pm.setProtocolApproval(await aave.getAddress(), true);
  await usdc.faucet(gov.address, USDC(100_000));
  await usdc.approve(await vault.getAddress(), USDC(100_000));
  await vault.deposit(USDC(100_000));

  const line = (s) => console.log(s);
  line("=========================================================");
  line("  YieldRails - bounded agency demo");
  line("=========================================================");
  line(`Treasury funded. Idle: ${fmt(await vault.idleBalance())} USDC`);
  line(`Policy: per-action 60k | exposure cap/protocol 50k | min idle 10k | max concentration 60%`);
  line("");

  // ---- MOMENT 1 ----
  line("[MOMENT 1] Agent proposes: deposit 40,000 USDC into Aave (4.8% APY)");
  await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(40_000), "Aave 4.8% APY, low risk, within all limits");
  let p = await vault.getProposal(0);
  line(`           Policy verdict: ${StatusName[Number(p.status)]}  ${p.policyReason ? "(" + p.policyReason + ")" : ""}`);
  line("           Governance approves...");
  await vault.connect(gov).approve(0);
  p = await vault.getProposal(0);
  line(`           Result: ${StatusName[Number(p.status)]}`);
  line(`           Aave exposure: ${fmt(await vault.protocolExposure(await aave.getAddress()))} USDC | Idle: ${fmt(await vault.idleBalance())} USDC`);
  line("");

  // ---- MOMENT 2 ----
  line("[MOMENT 2] Agent proposes: deposit ANOTHER 20,000 USDC into Aave");
  line("           (looks fine alone - under per-action cap - but 40k+20k=60k > 50k exposure cap)");
  await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(20_000), "chase more Aave yield");
  p = await vault.getProposal(1);
  line(`           Policy verdict: ${StatusName[Number(p.status)]}`);
  line(`           >>> CONTRACT REJECTED IT ONCHAIN: "${p.policyReason}"`);
  line("");
  line("           The agent was wrong. The funds were safe anyway.");
  line(`           Final state -> deployed: ${fmt(await vault.totalDeployed())} USDC | idle: ${fmt(await vault.idleBalance())} USDC`);
  line("=========================================================");
}

main().catch((e) => { console.error(e); process.exit(1); });
