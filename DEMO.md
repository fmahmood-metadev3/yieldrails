# YieldRails — Demo Script

Target length: ~3 minutes. The buildathon rewards a working, deployed MVP and a
demo that actually runs, so this script centers on a live onchain rejection, not
slides. Judging axes it speaks to are noted in brackets.

## Before you hit record

- Deployed to Arbitrum Sepolia and verified (`DEPLOY.md`). Have the Vault open in
  a Sepolia Arbiscan tab.
- `deployment.json` copied into `frontend/public/`; dashboard running at
  localhost:5173; governance wallet connected.
- A terminal ready in the repo root for the agent.
- Reset to a clean treasury (re-deploy if you have leftover proposals) so the feed
  starts empty.

## The one line to anchor everything

> "The agent proposes. The contract decides. Safety is a property of the code, not
> the agent's good behavior."

Say it at the start and again at the end.

## Shot list

### 0:00–0:25 — The problem  [Real Problem Solving]
On the dashboard, idle treasury showing 100,000 USDC.

> "This is an onchain treasury. Teams want an AI agent to put idle stablecoins to
> work in DeFi — but handing an agent the keys is unsafe. One hallucination, one
> prompt injection, and the funds are gone. YieldRails fixes that without trusting
> the agent at all."

### 0:25–0:50 — The architecture  [Innovation, Smart Contract Quality]
Point at the exposure rails and the policy panel.

> "Funds live in a vault. A policy contract holds the rulebook and the veto. The
> agent can only propose. The interesting part is the rules: not just per-transfer
> limits — those exist everywhere — but portfolio-level limits the contract checks
> against live positions. Per-protocol exposure caps, a minimum idle floor, a
> concentration limit."

### 0:50–1:30 — The agent works  [Product-Market Fit, Agentic]
Run the agent. Watch it reason and a proposal appear, then execute.

```bash
node agent/index.js --loop 1
```

> "The agent is driven by an LLM. It reads live yields and current positions,
> reasons about risk-adjusted return, and decides — here, deposit into Aave, with
> its own plain-language rationale. Governance approves, and it executes onchain."

Approve it in the dashboard; the Aave rail fills toward its cap.

### 1:30–2:15 — The money shot: the contract rejects the agent  [Innovation]
Run greedy mode so the agent concentrates and over-allocates.

```bash
node agent/index.js --loop 1 --greedy
```

> "Now watch what happens when the agent gets greedy and piles more into its
> favorite venue. Each transfer is under the per-transaction limit, into an
> approved protocol — a per-transfer guard would wave it through. But it would
> push Aave's total exposure over the cap."

The proposal lands in the feed as **BLOCKED**, red, with the onchain reason.

> "The contract rejected it. Onchain. The agent genuinely decided to do this — and
> it was overruled anyway, because safety lives in the contract, not the agent."

Optionally open the blocked record on Arbiscan to show it is real chain state.

### 2:15–2:45 — It learns  [Innovation, Product-Market Fit]
Run the agent normally again; with an LLM key it sees the rejection in its history
and adapts (diversifies or sizes down).

```bash
node agent/index.js --loop 1
```

> "And it is not just stopped. The agent sees the rejection in its own history,
> learns where the boundary is, and adapts — rotating to another venue that fits.
> The contract taught it. Safe and useful."

### 2:45–3:00 — Close
Show the treasury allocation spread across venues, all within the rails.

> "YieldRails makes agentic DeFi practical for real treasuries. The agent proposes,
> the contract decides. Deployed on Arbitrum Sepolia, contracts verified, fully
> open source."

## If something fails live

- RPC flaky or a tx stalls: cut to the in-process proof — `npm run demo` prints
  the exact pass-then-reject sequence deterministically. Keep that terminal ready
  as a backup.
- Keep `npm test` output (14 passing) on a tab as evidence the logic is covered.

## What to put in the submission text / repo

- Link the verified Vault and PolicyManager on `sepolia.arbiscan.io`.
- Link the GitHub repo and this demo recording.
- One-line thesis (above) as the project tagline.
