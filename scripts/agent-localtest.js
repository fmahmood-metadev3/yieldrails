// In-process test of the agent without an LLM key:
//  1. brain.parseDecision robustness (plain JSON + code-fenced JSON)
//  2. strategy.validateDecision (good / HOLD / unknown venue / bad amount)
//  3. the deterministic fallback decision loop end to end (deploy -> decide ->
//     submit -> verdict), showing it rotates venues and gets enforced onchain.
const { ethers } = require("hardhat");
const { gatherState, gatherHistory, decideDiversified, validateDecision } = require("../agent/strategy");
const { parseDecision } = require("../agent/brain");

const USDC = (n) => ethers.parseUnits(n.toString(), 6);
const StatusName = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"];
const assert = (c, m) => { if (!c) throw new Error("ASSERT FAILED: " + m); console.log("  ok:", m); };

async function main() {
  // ---- 1. brain.parseDecision ----
  console.log("== parseDecision ==");
  const a = parseDecision('{"action":"DEPOSIT","protocol":"Aave","amount":40000,"reasoning":"x","confidence":0.8}');
  assert(a.action === "DEPOSIT" && a.amount === 40000, "parses plain JSON");
  const b = parseDecision('```json\n{"action":"HOLD","protocol":null,"amount":0,"reasoning":"wait"}\n```');
  assert(b.action === "HOLD", "parses code-fenced JSON");

  // ---- deploy for validator + fallback tests ----
  const [gov, agent] = await ethers.getSigners();
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const vault = await (await ethers.getContractFactory("Vault")).deploy(await usdc.getAddress(), gov.address);
  const pm = await (await ethers.getContractFactory("PolicyManager")).deploy(gov.address, USDC(60000), USDC(10000), USDC(50000), 6000);
  const aave = await (await ethers.getContractFactory("MockYieldProtocol")).deploy(await usdc.getAddress(), "Aave", 480);
  const compound = await (await ethers.getContractFactory("MockYieldProtocol")).deploy(await usdc.getAddress(), "Compound", 410);
  await vault.setPolicyManager(await pm.getAddress());
  await vault.setAgent(agent.address);
  await pm.setProtocolApproval(await aave.getAddress(), true);
  await pm.setProtocolApproval(await compound.getAddress(), true);
  await usdc.faucet(gov.address, USDC(100000));
  await usdc.approve(await vault.getAddress(), USDC(100000));
  await vault.deposit(USDC(100000));

  const ctx = { vault, policy: pm, protocols: [
    { name: "Aave", address: await aave.getAddress(), contract: aave },
    { name: "Compound", address: await compound.getAddress(), contract: compound },
  ]};
  const state = await gatherState(ctx);

  // ---- 2. validateDecision ----
  console.log("== validateDecision ==");
  assert(validateDecision({ action: "DEPOSIT", protocol: "Aave", amount: 40000 }, state).valid, "accepts good DEPOSIT");
  assert(validateDecision({ action: "HOLD" }, state).hold, "accepts HOLD");
  assert(!validateDecision({ action: "DEPOSIT", protocol: "Frax", amount: 1 }, state).valid, "rejects unknown venue");
  assert(!validateDecision({ action: "DEPOSIT", protocol: "Aave", amount: -5 }, state).valid, "rejects bad amount");

  // ---- 3. deterministic fallback loop ----
  console.log("== deterministic fallback loop ==");
  const vaultAgent = vault.connect(agent);
  for (let turn = 1; turn <= 3; turn++) {
    const s = await gatherState(ctx);
    const d = await decideDiversified(ctx, s);
    if (!d) { console.log(`  turn ${turn}: HOLD`); break; }
    await vaultAgent.propose(d.action, d.protocol, d.amount, d.diversifiedFrom ? `rotated from ${d.diversifiedFrom}` : "best venue");
    const id = (await vault.proposalCount()) - 1n;
    const p = await vault.getProposal(id);
    console.log(`  turn ${turn}: DEPOSIT ${d.amountUsdc} -> ${d.protocolName}${d.diversifiedFrom ? ` (rotated from ${d.diversifiedFrom})` : ""} => ${StatusName[Number(p.status)]}`);
    if (Number(p.status) === 0) await vault.connect(gov).approve(id);
  }
  console.log(`\nfinal: deployed ${ethers.formatUnits(await vault.totalDeployed(), 6)} | idle ${ethers.formatUnits(await vault.idleBalance(), 6)} USDC`);
  console.log("\nAll agent checks passed.");
}

main().catch((e) => { console.error(e); process.exit(1); });
