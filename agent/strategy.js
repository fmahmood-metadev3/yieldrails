// Strategy layer: read live opportunities, score them deterministically on
// risk-adjusted yield, and pick the single best next action. The scoring is
// pure code (no LLM) so the agent can never hallucinate an action - the LLM
// only narrates the decision (see reasoner.js).
const { ethers } = require("ethers");
const config = require("./config");

const USDC = (n) => ethers.parseUnits(n.toString(), 6);
const fmt = (x) => Number(ethers.formatUnits(x, 6));

// Gather the current opportunity set and vault/policy state.
async function gatherState({ vault, policy, protocols }) {
  const idle = await vault.idleBalance();
  const totalDeployed = await vault.totalDeployed();
  const totalTreasury = await vault.totalTreasury();
  const pol = await policy.policy();

  const opps = [];
  for (const p of protocols) {
    const approved = await policy.approvedProtocol(p.address);
    const apyBps = Number(await p.contract.currentApyBps());
    const exposure = await vault.protocolExposure(p.address);
    const risk = config.protocolRisk[p.name] ?? config.defaultRisk;
    // risk-adjusted score: discount APY by up to half its value at max risk.
    const score = apyBps * (1 - risk * 0.5);
    opps.push({
      name: p.name,
      address: p.address,
      approved,
      apyBps,
      risk,
      score,
      exposure,
      exposureUsdc: fmt(exposure),
    });
  }

  return {
    idle,
    idleUsdc: fmt(idle),
    totalDeployed,
    totalTreasury,
    totalTreasuryUsdc: fmt(totalTreasury),
    minIdle: pol.minIdleBalance,
    minIdleUsdc: fmt(pol.minIdleBalance),
    perActionCap: pol.perActionCap,
    opportunities: opps,
  };
}

// Decide the best next action. The agent chases the top risk-adjusted yield.
// It deliberately does NOT pre-filter on portfolio caps: sizing is bounded only
// by deployable idle and the per-action cap. Whether the move is actually
// allowed is the policy contract's decision, not the agent's.
function decide(state) {
  const approved = state.opportunities.filter((o) => o.approved);
  if (approved.length === 0) return null;

  // rank by risk-adjusted score, highest first
  approved.sort((a, b) => b.score - a.score);
  const best = approved[0];

  const deployable = state.idle - state.minIdle; // idle we could in principle deploy
  if (deployable <= 0n) return null;

  const tranche = USDC(config.trancheUsdc);
  let amount = tranche;
  if (amount > deployable) amount = deployable;
  if (amount > state.perActionCap) amount = state.perActionCap;
  if (amount <= 0n) return null;

  return {
    action: 0, // DEPOSIT
    actionName: "DEPOSIT",
    protocol: best.address,
    protocolName: best.name,
    amount,
    amountUsdc: fmt(amount),
    target: best,
    ranking: approved,
  };
}

// Size a tranche for a given protocol, bounded by deployable idle and per-action cap.
function sizeFor(state) {
  const deployable = state.idle - state.minIdle;
  if (deployable <= 0n) return 0n;
  let amount = USDC(config.trancheUsdc);
  if (amount > deployable) amount = deployable;
  if (amount > state.perActionCap) amount = state.perActionCap;
  return amount;
}

function buildDecision(target, amount, ranking) {
  return {
    action: 0, // DEPOSIT
    actionName: "DEPOSIT",
    protocol: target.address,
    protocolName: target.name,
    amount,
    amountUsdc: fmt(amount),
    target,
    ranking,
  };
}

// Diversify-on-block decision. Ranks venues by risk-adjusted score, then walks
// the ranking and returns the best one whose tranche WOULD PASS policy. This is
// an optimization (avoid proposing a doomed action and rotate capital sensibly),
// NOT the safety mechanism: the policy contract is still the authority and
// rejects any breach at execution time regardless of what the agent previews.
// If every venue would be blocked, it returns the top-ranked venue anyway so
// enforcement remains visible.
async function decideDiversified(ctx, state) {
  const approved = state.opportunities.filter((o) => o.approved).sort((a, b) => b.score - a.score);
  if (approved.length === 0) return null;

  const amount = sizeFor(state);
  if (amount <= 0n) return null;

  const vaultAddr = await ctx.vault.getAddress();
  for (const cand of approved) {
    const [ok] = await ctx.policy.evaluate(vaultAddr, 0, cand.address, amount);
    if (ok) {
      const d = buildDecision(cand, amount, approved);
      d.diversifiedFrom = approved[0].name !== cand.name ? approved[0].name : null;
      return d;
    }
  }
  // none pass: propose the top venue anyway so the contract's rejection is shown
  const d = buildDecision(approved[0], amount, approved);
  d.wouldBlock = true;
  return d;
}

// Validate a raw LLM decision into a submittable action, or return {valid:false}.
// This is INPUT HYGIENE, not safety: it only checks the decision is well-formed
// and refers to a real approved venue. Whether the action is allowed remains the
// policy contract's decision.
function validateDecision(raw, state) {
  if (!raw || typeof raw !== "object") return { valid: false, error: "not an object" };
  const action = String(raw.action || "").toUpperCase();
  if (action === "HOLD") return { valid: true, hold: true, reasoning: raw.reasoning || "hold" };
  if (action !== "DEPOSIT" && action !== "WITHDRAW") return { valid: false, error: `bad action '${raw.action}'` };

  const venue = state.opportunities.find(
    (o) => o.name.toLowerCase() === String(raw.protocol || "").toLowerCase()
  );
  if (!venue) return { valid: false, error: `unknown venue '${raw.protocol}'` };

  const amt = Number(raw.amount);
  if (!Number.isFinite(amt) || amt <= 0) return { valid: false, error: `bad amount '${raw.amount}'` };

  return {
    valid: true,
    hold: false,
    action: action === "DEPOSIT" ? 0 : 1,
    actionName: action,
    protocol: venue.address,
    protocolName: venue.name,
    amount: USDC(amt),
    amountUsdc: amt,
    target: venue,
    ranking: state.opportunities,
    reasoning: raw.reasoning || "",
    confidence: typeof raw.confidence === "number" ? raw.confidence : null,
  };
}

// Pull the agent's recent proposal outcomes so the brain can learn from them.
async function gatherHistory(ctx, n = 6) {
  const count = Number(await ctx.vault.proposalCount());
  const StatusName = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"];
  const ActionName = ["DEPOSIT", "WITHDRAW"];
  const protoName = (addr) =>
    ctx.protocols.find((p) => p.address.toLowerCase() === addr.toLowerCase())?.name || addr.slice(0, 8);
  const out = [];
  for (let i = count - 1; i >= 0 && i >= count - n; i--) {
    const p = await ctx.vault.getProposal(i);
    out.push({
      id: Number(p.id),
      action: ActionName[Number(p.action)],
      protocol: protoName(p.protocol),
      amountUsdc: fmt(p.amount),
      status: StatusName[Number(p.status)],
      policyReason: p.policyReason,
    });
  }
  return out;
}

module.exports = {
  gatherState,
  gatherHistory,
  decide,
  decideDiversified,
  validateDecision,
  sizeFor,
  USDC,
  fmt,
};
