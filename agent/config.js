// Agent configuration. All values overridable via environment variables.
require("dotenv").config();

module.exports = {
  // chain
  rpcUrl: process.env.RPC_URL || "http://127.0.0.1:8545",
  privateKey: process.env.AGENT_PRIVATE_KEY || process.env.PRIVATE_KEY || "",
  deploymentPath: process.env.DEPLOYMENT_PATH || "deployment.json",

  // strategy
  // Size of each deposit the agent proposes (token units, 6-dp USDC). The agent
  // proposes one tranche per run into the best risk-adjusted protocol. It does
  // NOT pre-check portfolio caps - that is the policy contract's job.
  trancheUsdc: Number(process.env.TRANCHE_USDC || 40_000),

  // Per-protocol risk weight in [0,1]. Higher = riskier, which discounts its
  // advertised APY when ranking. Keyed by protocol name from deployment.json.
  // A real agent would derive these from audits, TVL, oracle quality, history.
  protocolRisk: {
    Aave: 0.10,
    Compound: 0.18,
  },
  defaultRisk: 0.30,

  // LLM rationale (optional). If no key is set, a deterministic template is used
  // so the agent always runs.
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  model: process.env.AGENT_MODEL || "claude-sonnet-4-6",
};
