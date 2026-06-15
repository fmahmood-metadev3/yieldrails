// Verify all deployed contracts on Arbiscan using the args saved in deployment.json.
// Usage: npx hardhat run scripts/verify.js --network arbitrumSepolia
const { run } = require("hardhat");
const fs = require("fs");

const FQN = {
  USDC: "contracts/MockUSDC.sol:MockUSDC",
  Vault: "contracts/Vault.sol:Vault",
  PolicyManager: "contracts/PolicyManager.sol:PolicyManager",
  Aave: "contracts/MockYieldProtocol.sol:MockYieldProtocol",
  Compound: "contracts/MockYieldProtocol.sol:MockYieldProtocol",
};

async function main() {
  if (!fs.existsSync("deployment.json")) throw new Error("deployment.json not found - deploy first");
  const d = JSON.parse(fs.readFileSync("deployment.json", "utf8"));

  for (const [name, address] of Object.entries(d.contracts)) {
    const args = (d.constructorArgs && d.constructorArgs[name]) || [];
    console.log(`\nVerifying ${name} at ${address} ...`);
    try {
      await run("verify:verify", { address, constructorArguments: args, contract: FQN[name] });
      console.log(`  ${name} verified`);
    } catch (e) {
      const msg = e.message || String(e);
      if (/already verified/i.test(msg)) console.log(`  ${name} already verified`);
      else console.warn(`  ${name} verify failed: ${msg.split("\n")[0]}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
