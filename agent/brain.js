// The agent's brain. The LLM is the actual decision-maker: given live market
// data, current positions, and the history of its own past outcomes (including
// any onchain rejections), it chooses the next action and returns structured
// JSON. It is deliberately NOT told the numeric policy limits - it maximizes
// risk-adjusted yield, hits the contract's boundary, reads the rejection from
// its history, and adapts. The contract is the teacher; safety is never the
// agent's responsibility.
const config = require("./config");

const SYSTEM = `You are an autonomous treasury agent for an onchain organization.
Your job: keep the treasury productive by allocating idle USDC into DeFi yield
venues for the best RISK-ADJUSTED return, and de-risk when warranted.

You decide ONE next action per turn. You may:
- DEPOSIT idle USDC into a venue
- WITHDRAW from a venue to de-risk or rebalance
- HOLD if no good action exists

Important truths about your environment:
- An independent onchain policy contract has final authority over every action.
  It will REJECT anything that violates the treasury's safety policy. You do not
  know the exact limits and you are not responsible for enforcing them.
- If your recent history shows a REJECTED/BLOCKED action with a reason, LEARN from
  it: that reason tells you where a boundary is. Adapt - e.g. if a venue was
  rejected for too much exposure, diversify into another venue or size down.
- Keep some idle reserve for liquidity; do not try to deploy every last dollar.

Return ONLY a JSON object, no prose, no markdown fences, with exactly these keys:
{
  "action": "DEPOSIT" | "WITHDRAW" | "HOLD",
  "protocol": "<venue name, or null for HOLD>",
  "amount": <number in USDC, or 0 for HOLD>,
  "reasoning": "<one or two sentences of plain-language justification>",
  "confidence": <number between 0 and 1>
}`;

function buildUserMessage(state, history) {
  const venues = state.opportunities
    .map(
      (o) =>
        `- ${o.name}: APY ${(o.apyBps / 100).toFixed(2)}%, risk weight ${o.risk}, ` +
        `current exposure ${o.exposureUsdc.toLocaleString()} USDC` +
        (o.approved ? "" : " (NOT approved - cannot deposit)")
    )
    .join("\n");

  const hist =
    history && history.length
      ? history
          .map(
            (h) =>
              `- #${h.id} ${h.action} ${h.amountUsdc.toLocaleString()} USDC into ${h.protocol}: ${h.status}` +
              (h.policyReason ? ` (reason: ${h.policyReason})` : "")
          )
          .join("\n")
      : "(no prior actions yet)";

  return `Treasury: ${state.totalTreasuryUsdc.toLocaleString()} USDC total, ${state.idleUsdc.toLocaleString()} idle.

Available venues:
${venues}

Your recent actions and their onchain outcomes (newest first):
${hist}

Decide the single best next action now. Return JSON only.`;
}

function parseDecision(text) {
  let t = (text || "").trim();
  // strip accidental code fences
  t = t.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  // grab the first {...} block if the model added stray text
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) t = t.slice(start, end + 1);
  return JSON.parse(t);
}

// Calls the LLM and returns a raw decision object, or throws.
async function think(state, history) {
  if (!config.anthropicApiKey) throw new Error("no ANTHROPIC_API_KEY");

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": config.anthropicApiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 400,
      temperature: 0,
      system: SYSTEM,
      messages: [{ role: "user", content: buildUserMessage(state, history) }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}`);
  const data = await res.json();
  const text = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ");
  return parseDecision(text);
}

module.exports = { think, SYSTEM, buildUserMessage, parseDecision };
