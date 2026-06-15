// YieldRails agent - orchestration.
//
// The LLM brain is the decision-maker. Each turn:
//   1. observe   - gather live opportunities, positions, and the agent's own
//                  recent outcomes (including any onchain rejections)
//   2. reason    - the LLM chooses the next action and explains why (brain.js)
//   3. validate  - input hygiene only: well-formed JSON, real approved venue
//   4. act       - submit the action onchain via vault.propose()
//   5. learn     - next turn the brain sees the verdict and adapts
//
// If no ANTHROPIC_API_KEY is set, or the LLM output is unusable, the agent falls
// back to a deterministic risk-adjusted strategy so it always runs. Either way,
// the policy contract is the sole safety authority and rejects any breach.
//
// Usage:
//   node agent/index.js              one turn
//   node agent/index.js --loop 3     three turns (watch it adapt after a block)
//   node agent/index.js --fallback   force deterministic mode (no LLM)
const { connect } = require("./chain");
const { gatherState, gatherHistory, decide, decideDiversified, validateDecision } = require("./strategy");
const { think } = require("./brain");
const config = require("./config");

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const hasFlag = (n) => process.argv.includes(n);

async function decideAction(ctx, state, history, opts) {
  // --greedy: deterministic, no rotation. Re-proposes the top venue even when it
  // is capped, so the contract's rejection is guaranteed (reliable live demo).
  if (opts.greedy) {
    const d = decide(state);
    if (!d) return { valid: true, hold: true, reasoning: "nothing deployable", source: "greedy" };
    return { ...d, valid: true, hold: false, reasoning: "Maximize yield: concentrate into the top venue.", source: "greedy" };
  }
  // LLM brain (default when a key is present).
  if (!opts.fallback && config.anthropicApiKey) {
    try {
      const raw = await think(state, history);
      const v = validateDecision(raw, state);
      if (v.valid) return { ...v, source: "LLM" };
      console.warn(`[brain] invalid decision (${v.error}); falling back to deterministic.`);
    } catch (e) {
      console.warn(`[brain] LLM unavailable (${e.message}); falling back to deterministic.`);
    }
  }
  // Deterministic fallback (also when no API key): rotates to stay within policy.
  const d = await decideDiversified(ctx, state);
  if (!d) return { valid: true, hold: true, reasoning: "nothing deployable", source: "fallback" };
  return {
    ...d, valid: true, hold: false, source: "fallback",
    reasoning: d.diversifiedFrom
      ? `${d.diversifiedFrom} is at its policy limit; rotating to ${d.protocolName}.`
      : `Best risk-adjusted venue available.`,
  };
}

async function runOnce(ctx, opts) {
  const state = await gatherState(ctx);
  const history = await gatherHistory(ctx, 6);

  console.log("\n--- observe ---");
  for (const o of state.opportunities) {
    console.log(
      `  ${o.name.padEnd(9)} APY ${(o.apyBps / 100).toFixed(2)}%  risk ${o.risk}  ` +
        `exposure ${o.exposureUsdc.toLocaleString()} USDC` + (o.approved ? "" : "  [NOT APPROVED]")
    );
  }
  console.log(`  treasury ${state.totalTreasuryUsdc.toLocaleString()} USDC | idle ${state.idleUsdc.toLocaleString()}`);

  const decision = await decideAction(ctx, state, history, opts);

  console.log(`\n--- reason (${decision.source}) ---`);
  if (decision.hold) {
    console.log(`  HOLD: ${decision.reasoning}`);
    return false;
  }
  console.log(`  ${decision.actionName} ${decision.amountUsdc.toLocaleString()} USDC -> ${decision.protocolName}` +
    (decision.confidence != null ? `  (confidence ${decision.confidence})` : ""));
  console.log(`  "${decision.reasoning}"`);

  const [ok, reason] = await ctx.policy.evaluate(
    await ctx.vault.getAddress(), decision.action, decision.protocol, decision.amount
  );
  console.log(`  policy preview: ${ok ? "WOULD PASS" : `WOULD BLOCK (${reason})`}`);

  const tx = await ctx.vault.propose(decision.action, decision.protocol, decision.amount, decision.reasoning);
  await tx.wait();
  const id = (await ctx.vault.proposalCount()) - 1n;
  const p = await ctx.vault.getProposal(id);
  const st = ["PENDING", "EXECUTED", "REJECTED", "BLOCKED"][Number(p.status)];
  console.log(`\n--- act ---`);
  console.log(`  proposal #${id} -> ${st}${p.policyReason ? ` (${p.policyReason})` : ""}`);
  if (st === "BLOCKED") console.log(`  the contract overruled the agent. next turn it sees this and adapts.`);

  return Number(p.status) === 0 || Number(p.status) === 1;
}

async function main() {
  const ctx = connect();
  const opts = { greedy: hasFlag("--greedy"), fallback: hasFlag("--fallback") };
  const brain = opts.greedy ? "greedy (demo)" : (!opts.fallback && config.anthropicApiKey ? config.model : "deterministic fallback");
  console.log(`YieldRails agent | chainId ${ctx.deployment.chainId} | agent ${await ctx.signer.getAddress()} | brain ${brain}`);
  const loop = Number(arg("--loop", "1"));
  for (let i = 0; i < loop; i++) {
    console.log(`\n========== turn ${i + 1}/${loop} ==========`);
    await runOnce(ctx, opts);
  }
}

main().catch((e) => {
  console.error("agent error:", e.message);
  process.exit(1);
});
