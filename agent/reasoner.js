// Produces the plain-language rationale attached to a proposal. Uses the
// Anthropic API when ANTHROPIC_API_KEY is set; otherwise falls back to a
// deterministic template so the agent always runs (important for live demos).
const config = require("./config");

function templateRationale(decision, state) {
  const t = decision.target;
  const others = decision.ranking
    .filter((o) => o.name !== t.name)
    .map((o) => `${o.name} ${(o.apyBps / 100).toFixed(2)}%`)
    .join(", ");
  const lead = decision.diversifiedFrom
    ? `Allocate ${decision.amountUsdc.toLocaleString()} USDC to ${t.name} (${(t.apyBps / 100).toFixed(2)}% APY, risk weight ${t.risk}). ` +
      `${decision.diversifiedFrom} ranks higher but is at its policy limit, so capital rotates to the next-best venue`
    : `Allocate ${decision.amountUsdc.toLocaleString()} USDC to ${t.name} (${(t.apyBps / 100).toFixed(2)}% APY, risk weight ${t.risk}). ` +
      `Highest risk-adjusted yield available`;
  return (
    lead +
    (others ? ` (vs ${others}).` : ".") +
    ` ${state.idleUsdc.toLocaleString()} USDC idle; min idle floor ${state.minIdleUsdc.toLocaleString()}.`
  );
}

async function llmRationale(decision, state) {
  const sys =
    "You are the reasoning layer of an onchain treasury agent. You optimize for " +
    "risk-adjusted yield. You do NOT enforce safety limits - an onchain policy " +
    "contract does that independently. Explain your recommendation in 2-3 plain " +
    "sentences for a treasury operator. Be concrete about APY and risk. Do not " +
    "claim the action is safe or compliant; that is the contract's job to decide.";

  const ranking = decision.ranking
    .map((o) => `- ${o.name}: ${(o.apyBps / 100).toFixed(2)}% APY, risk ${o.risk}, current exposure ${o.exposureUsdc} USDC`)
    .join("\n");

  const user =
    `Treasury: ${state.totalTreasuryUsdc} USDC total, ${state.idleUsdc} idle.\n` +
    `Opportunities:\n${ranking}\n\n` +
    `My chosen action: deposit ${decision.amountUsdc} USDC into ${decision.protocolName}.\n` +
    `Write the rationale.`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": config.anthropicApiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 300,
      system: sys,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}`);
  const data = await res.json();
  const text = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();
  return text || templateRationale(decision, state);
}

async function rationale(decision, state) {
  if (!config.anthropicApiKey) return templateRationale(decision, state);
  try {
    return await llmRationale(decision, state);
  } catch (e) {
    console.warn(`[reasoner] LLM unavailable (${e.message}); using template.`);
    return templateRationale(decision, state);
  }
}

module.exports = { rationale, templateRationale };
