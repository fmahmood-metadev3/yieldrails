const { ethers } = require("hardhat");

const USDC = (n) => ethers.parseUnits(n.toString(), 6);

// Default demo policy
const POLICY = {
  perActionCap: USDC(60_000),
  minIdleBalance: USDC(10_000),
  defaultExposureCap: USDC(50_000),
  maxConcentrationBps: 6000, // 60%
};

async function main() {
  const [gov, agent] = await ethers.getSigners();
  console.log("Governance:", gov.address);
  console.log("Agent:     ", agent ? agent.address : "(set AGENT_ADDRESS for testnet)");

  // 1. token
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  await usdc.waitForDeployment();

  // 2. vault
  const vault = await (await ethers.getContractFactory("Vault")).deploy(await usdc.getAddress(), gov.address);
  await vault.waitForDeployment();

  // 3. policy manager
  const pm = await (await ethers.getContractFactory("PolicyManager")).deploy(
    gov.address,
    POLICY.perActionCap,
    POLICY.minIdleBalance,
    POLICY.defaultExposureCap,
    POLICY.maxConcentrationBps
  );
  await pm.waitForDeployment();

  // 4. two yield venues
  const aave = await (await ethers.getContractFactory("MockYieldProtocol")).deploy(await usdc.getAddress(), "Aave", 480);
  const compound = await (await ethers.getContractFactory("MockYieldProtocol")).deploy(await usdc.getAddress(), "Compound", 410);
  await aave.waitForDeployment();
  await compound.waitForDeployment();

  // 5. wire
  const agentAddr = process.env.AGENT_ADDRESS || (agent ? agent.address : gov.address);
  await (await vault.setPolicyManager(await pm.getAddress())).wait();
  await (await vault.setAgent(agentAddr)).wait();
  await (await pm.setProtocolApproval(await aave.getAddress(), true)).wait();
  await (await pm.setProtocolApproval(await compound.getAddress(), true)).wait();

  // 6. fund treasury with 100k USDC
  await (await usdc.faucet(gov.address, USDC(100_000))).wait();
  await (await usdc.approve(await vault.getAddress(), USDC(100_000))).wait();
  await (await vault.deposit(USDC(100_000))).wait();

  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);
  const isArbSepolia = chainId === 421614;
  const explorer = isArbSepolia ? "https://sepolia.arbiscan.io/address/" : null;

  const out = {
    network: net.name,
    chainId,
    governance: gov.address,
    agent: agentAddr,
    contracts: {
      USDC: await usdc.getAddress(),
      Vault: await vault.getAddress(),
      PolicyManager: await pm.getAddress(),
      Aave: await aave.getAddress(),
      Compound: await compound.getAddress(),
    },
    // Saved so scripts/verify.js can verify on Arbiscan without re-deriving args.
    constructorArgs: {
      USDC: [],
      Vault: [await usdc.getAddress(), gov.address],
      PolicyManager: [
        gov.address,
        POLICY.perActionCap.toString(),
        POLICY.minIdleBalance.toString(),
        POLICY.defaultExposureCap.toString(),
        POLICY.maxConcentrationBps,
      ],
      Aave: [await usdc.getAddress(), "Aave", 480],
      Compound: [await usdc.getAddress(), "Compound", 410],
    },
    policy: {
      perActionCap: "60000 USDC",
      minIdleBalance: "10000 USDC",
      defaultExposureCap: "50000 USDC",
      maxConcentrationBps: "60%",
    },
  };

  console.log("\nDeployment complete:\n" + JSON.stringify(out, null, 2));
  require("fs").writeFileSync("deployment.json", JSON.stringify(out, null, 2));
  console.log("\nSaved to deployment.json");

  if (explorer) {
    console.log("\nExplorer links:");
    for (const [name, addr] of Object.entries(out.contracts)) {
      console.log(`  ${name.padEnd(13)} ${explorer}${addr}`);
    }
    console.log("\nVerify on Arbiscan:  npm run verify:sepolia");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
