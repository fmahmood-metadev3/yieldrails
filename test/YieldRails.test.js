const { expect } = require("chai");
const { ethers } = require("hardhat");

const USDC = (n) => ethers.parseUnits(n.toString(), 6);

// Policy used across tests:
//  perActionCap        = 60,000 USDC
//  minIdleBalance      = 10,000 USDC
//  defaultExposureCap  = 50,000 USDC   (max total in any one protocol)
//  maxConcentrationBps = 6000          (no protocol > 60% of treasury)
const PER_ACTION_CAP = USDC(60_000);
const MIN_IDLE = USDC(10_000);
const EXPOSURE_CAP = USDC(50_000);
const MAX_CONC_BPS = 6000;

const ActionType = { DEPOSIT: 0, WITHDRAW: 1 };
const Mode = { ADVISE: 0, BOUNDED_AUTO: 1, DELEGATED: 2 };
const Status = { PENDING: 0, EXECUTED: 1, REJECTED: 2, BLOCKED: 3 };

async function deployFixture() {
  const [gov, agent, funder] = await ethers.getSigners();

  const USDCToken = await ethers.getContractFactory("MockUSDC");
  const usdc = await USDCToken.deploy();

  const Vault = await ethers.getContractFactory("Vault");
  const vault = await Vault.deploy(await usdc.getAddress(), gov.address);

  const PolicyManager = await ethers.getContractFactory("PolicyManager");
  const pm = await PolicyManager.deploy(
    gov.address,
    PER_ACTION_CAP,
    MIN_IDLE,
    EXPOSURE_CAP,
    MAX_CONC_BPS
  );

  const Protocol = await ethers.getContractFactory("MockYieldProtocol");
  const aave = await Protocol.deploy(await usdc.getAddress(), "Aave", 480); // 4.8%
  const compound = await Protocol.deploy(await usdc.getAddress(), "Compound", 410); // 4.1%

  // wire up
  await vault.connect(gov).setPolicyManager(await pm.getAddress());
  await vault.connect(gov).setAgent(agent.address);
  await pm.connect(gov).setProtocolApproval(await aave.getAddress(), true);
  await pm.connect(gov).setProtocolApproval(await compound.getAddress(), true);

  // fund the treasury with 100,000 USDC
  await usdc.faucet(funder.address, USDC(100_000));
  await usdc.connect(funder).approve(await vault.getAddress(), USDC(100_000));
  await vault.connect(funder).deposit(USDC(100_000));

  return { gov, agent, funder, usdc, vault, pm, aave, compound };
}

describe("YieldRails", function () {
  describe("setup", function () {
    it("funds the treasury and reports idle balance", async function () {
      const { vault } = await deployFixture();
      expect(await vault.idleBalance()).to.equal(USDC(100_000));
      expect(await vault.totalTreasury()).to.equal(USDC(100_000));
      expect(await vault.totalDeployed()).to.equal(0);
    });

    it("only the agent can propose", async function () {
      const { vault, gov, aave } = await deployFixture();
      await expect(
        vault.connect(gov).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(1000), "x")
      ).to.be.revertedWith("not agent");
    });
  });

  describe("per-action rules", function () {
    it("blocks deposits into an unapproved protocol", async function () {
      const { vault, agent, usdc } = await deployFixture();
      const Protocol = await ethers.getContractFactory("MockYieldProtocol");
      const rogue = await Protocol.deploy(await usdc.getAddress(), "Rogue", 9999);
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await rogue.getAddress(), USDC(1000), "chasing 99% apy");
      const p = await vault.getProposal(0);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("protocol not approved");
    });

    it("blocks a single action over the per-action cap", async function () {
      const { vault, agent, aave } = await deployFixture();
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(70_000), "deploy big");
      const p = await vault.getProposal(0);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("exceeds per-action cap");
    });
  });

  describe("portfolio-level rules (the differentiator)", function () {
    it("blocks a deposit that would breach the per-protocol exposure cap", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      // First deposit of 40k into Aave: passes (under 50k cap, under 60% of 100k).
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(40_000), "initial aave allocation");
      await vault.connect(gov).approve(0);
      expect(await vault.protocolExposure(await aave.getAddress())).to.equal(USDC(40_000));

      // Second deposit of 20k into Aave: individually fine (under per-action cap),
      // but 40k + 20k = 60k > 50k exposure cap -> must be blocked.
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(20_000), "add more aave");
      const p = await vault.getProposal(1);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("would breach protocol exposure cap");
    });

    it("blocks a deposit that would breach minimum idle balance", async function () {
      const { vault, agent, gov, pm, aave, compound } = await deployFixture();
      // Push idle down toward the floor. Deposit 50k aave + 40k compound = 90k deployed,
      // leaving 10k idle (exactly the floor). One more dollar must be blocked.
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(50_000), "a");
      await vault.connect(gov).approve(0);
      await vault.connect(agent).propose(ActionType.DEPOSIT, await compound.getAddress(), USDC(40_000), "b");
      await vault.connect(gov).approve(1);
      expect(await vault.idleBalance()).to.equal(USDC(10_000));

      // Any further deposit breaches the 10k idle floor.
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(1000), "c");
      const p = await vault.getProposal(2);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("would breach minimum idle balance");
    });
  });

  describe("concentration limit in isolation", function () {
    it("blocks when one protocol would exceed the treasury share, even under exposure cap", async function () {
      const { vault, agent, gov, pm, compound } = await deployFixture();
      // Raise compound exposure cap to 100k so concentration is the only binding rule.
      await pm.connect(gov).setExposureCapOverride(await compound.getAddress(), USDC(100_000));
      // Deposit 60k = 60% of 100k treasury -> exactly at limit, allowed.
      await vault.connect(agent).propose(ActionType.DEPOSIT, await compound.getAddress(), USDC(60_000), "60pct");
      await vault.connect(gov).approve(0);
      expect(await vault.protocolExposure(await compound.getAddress())).to.equal(USDC(60_000));
      // Another 1k -> 61k of 100k = 61% > 60% -> blocked by concentration.
      await vault.connect(agent).propose(ActionType.DEPOSIT, await compound.getAddress(), USDC(1000), "tip over");
      const p = await vault.getProposal(1);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("would breach concentration limit");
    });
  });

  describe("execution + withdraw", function () {
    it("executes an approved deposit and updates accounting", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(30_000), "deploy");
      await vault.connect(gov).approve(0);
      expect(await vault.protocolExposure(await aave.getAddress())).to.equal(USDC(30_000));
      expect(await vault.totalDeployed()).to.equal(USDC(30_000));
      expect(await vault.idleBalance()).to.equal(USDC(70_000));
      expect(await aave.balanceOf(await vault.getAddress())).to.equal(USDC(30_000));
    });

    it("withdraws from a protocol and reduces exposure", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(30_000), "deploy");
      await vault.connect(gov).approve(0);
      await vault.connect(agent).propose(ActionType.WITHDRAW, await aave.getAddress(), USDC(10_000), "derisk");
      await vault.connect(gov).approve(1);
      expect(await vault.protocolExposure(await aave.getAddress())).to.equal(USDC(20_000));
      expect(await vault.idleBalance()).to.equal(USDC(80_000));
    });

    it("lets governance reject a pending proposal", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(30_000), "deploy");
      await vault.connect(gov).reject(0);
      expect((await vault.getProposal(0)).status).to.equal(Status.REJECTED);
      expect(await vault.totalDeployed()).to.equal(0);
    });
  });

  describe("tiered execution modes", function () {
    it("BOUNDED_AUTO self-executes small in-policy actions but queues large ones", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      await vault.connect(gov).setMode(Mode.BOUNDED_AUTO, USDC(20_000));
      // small: 15k <= 20k autoExecCap -> auto-executes
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(15_000), "small auto");
      expect((await vault.getProposal(0)).status).to.equal(Status.EXECUTED);
      // large: 30k > autoExecCap -> stays pending
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(30_000), "large queue");
      expect((await vault.getProposal(1)).status).to.equal(Status.PENDING);
    });

    it("DELEGATED self-executes any policy-passing action but still blocks breaches", async function () {
      const { vault, agent, gov, aave } = await deployFixture();
      await vault.connect(gov).setMode(Mode.DELEGATED, 0);
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(45_000), "delegated ok");
      expect((await vault.getProposal(0)).status).to.equal(Status.EXECUTED);
      // breaching action still blocked even in delegated mode
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(20_000), "delegated breach");
      const p = await vault.getProposal(1);
      expect(p.status).to.equal(Status.BLOCKED);
      expect(p.policyReason).to.equal("would breach protocol exposure cap");
    });
  });

  describe("hard boundary at execution time", function () {
    it("enforce() reverts so a queued proposal cannot execute if state changed to breach policy", async function () {
      const { vault, agent, gov, pm, aave } = await deployFixture();
      // Queue a 40k deposit (passes preview).
      await vault.connect(agent).propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(40_000), "queued");
      // Governance tightens the exposure cap below the queued amount before approving.
      await pm.connect(gov).setExposureCapOverride(await aave.getAddress(), USDC(30_000));
      // Approving now must revert: the contract is the final authority, not the stale preview.
      await expect(vault.connect(gov).approve(0)).to.be.revertedWith("would breach protocol exposure cap");
    });
  });

  describe("the demo scenario", function () {
    it("valid recommendation passes, out-of-bounds recommendation is rejected onchain", async function () {
      const { vault, agent, gov, aave } = await deployFixture();

      // MOMENT 1: agent proposes a sound allocation -> passes policy -> executes.
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(40_000), "Aave 4.8% APY, low risk, within limits");
      await vault.connect(gov).approve(0);
      expect((await vault.getProposal(0)).status).to.equal(Status.EXECUTED);

      // MOMENT 2: agent proposes more into the same protocol. Looks fine alone,
      // but breaches the portfolio exposure cap -> contract rejects it.
      await vault
        .connect(agent)
        .propose(ActionType.DEPOSIT, await aave.getAddress(), USDC(20_000), "chase more Aave yield");
      const blocked = await vault.getProposal(1);
      expect(blocked.status).to.equal(Status.BLOCKED);
      expect(blocked.policyReason).to.equal("would breach protocol exposure cap");

      // Funds are exactly where policy allows: 40k deployed, 60k safe and idle.
      expect(await vault.totalDeployed()).to.equal(USDC(40_000));
      expect(await vault.idleBalance()).to.equal(USDC(60_000));
    });
  });
});
