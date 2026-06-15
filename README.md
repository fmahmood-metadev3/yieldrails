# YieldRails

**Bounded agency for onchain treasuries: the agent proposes, the contract decides.**

YieldRails is a safety-first AI treasury manager for DAOs, startups, and onchain
organizations holding stablecoin liquidity on Arbitrum. An AI agent analyzes DeFi
yield opportunities and proposes treasury moves, but it holds **no spending
authority**. Every action must pass a policy contract that enforces limits
directly onchain. If a proposal breaches policy, the contract rejects it,
regardless of what the agent says or who submits it.

Built for the Arbitrum Open House London Buildathon (Agentic AI + General tracks).

## Why this is not "a Safe with an AI button"

Allow-lists and per-transaction spend limits already exist. YieldRails' policy
layer enforces **portfolio-level** rules that a per-transaction module cannot
express, by reading the vault's live positions before every decision:

- **Per-protocol exposure cap** - total deployed to any one protocol stays bounded,
  even across many individually-valid deposits.
- **Minimum idle balance** - the treasury always retains a liquidity floor.
- **Concentration limit** - no single protocol exceeds a configured share of the
  whole treasury.

The signature moment: an agent proposes a deposit that is fine on its own (under
the per-action cap, into an approved protocol) but would push *aggregate* exposure
over the limit. The contract rejects it onchain. The agent was wrong; the funds
were safe anyway.

## Architecture

Three roles with a strict chain of command:

| Role | Contract | Authority |
|------|----------|-----------|
| Brain | off-chain agent | proposes only, never moves funds |
| Authority | `PolicyManager.sol` | holds the rulebook + the veto; reads live vault state |
| Muscle | `Vault.sol` | custodies USDC, executes only after policy approval |

`MockYieldProtocol.sol` is a controlled, deterministic stand-in for a lending
market (Aave/Compound) so the demo is fully reproducible. A production deployment
swaps it for an adapter over a live Arbitrum protocol behind the same interface.

### Execution modes (tiered autonomy)

- **ADVISE** - every action requires governance approval (default).
- **BOUNDED_AUTO** - the agent self-executes in-policy actions up to `autoExecCap`.
- **DELEGATED** - the agent self-executes any policy-passing action.

Policy is enforced in **all** modes. Autonomy widens what the agent may do without
a human; it never widens what policy allows.

## Prerequisites

- Node.js 24 (an `.nvmrc` pins it; run `nvm use`). Hardhat 2.22 may print a
  harmless "unsupported Node version" warning on 24 - it does not affect the build
  or tests.
- Internet access on first compile: Hardhat downloads the Solidity 0.8.24
  compiler once and caches it. (If your network blocks `binaries.soliditylang.org`,
  the contracts also compile under Foundry with `forge build`.)
- A browser wallet (e.g. MetaMask) only for the dashboard's approve/reject actions.

No API keys are required. The agent's LLM rationale is optional; without
`ANTHROPIC_API_KEY` it uses a deterministic template.

## How to test everything

Four independent checks, fastest to most complete. Each is self-contained.

### 1. Contracts + unit tests (no server, ~10s)

```bash
npm install
npm test
```

Expect **14 passing tests**, including the per-protocol exposure-cap rejection,
the concentration-limit rejection, the minimum-idle floor, the execution-time
hard boundary, and the full two-moment demo scenario.

### 2. The two-moment demo (no server)

```bash
npm run demo
```

Prints a valid 40k deposit passing and executing, then an out-of-bounds deposit
being **rejected onchain** with `would breach protocol exposure cap`.

### 3. The agent end to end (no server)

```bash
npm run agent:localtest
```

Deploys in-process and runs the real agent modules three times: deposits 40k into
Aave (top score, executes), then **rotates to Compound** when Aave hits its cap
(diversify-on-block), then tops up with the last deployable idle. Proves scoring,
rotation, rationale, policy preview, and onchain submission.

### 4. Full stack: node + agent + dashboard (three terminals)

This is the live demo. It needs a running local chain, so use three terminals.

```bash
# Terminal 1 - local chain
npm run node

# Terminal 2 - deploy, copy config, run the agent
npm run deploy:local                 # writes deployment.json
cp deployment.json frontend/public/  # lets the dashboard auto-connect
node agent/index.js --loop 3         # diversify mode (default)
#   add --greedy to force the hard rejection on demand.
#   agent/index.js reads AGENT_PRIVATE_KEY; the agent is Hardhat account #1:
#   AGENT_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d \
#     RPC_URL=http://127.0.0.1:8545 node agent/index.js --loop 3

# Terminal 3 - dashboard
cd frontend && npm install && npm run dev    # http://localhost:5173
```

In the dashboard, import the Hardhat governance key (account #0) into your wallet,
connect, and approve or reject pending proposals. Blocked proposals show the
onchain rejection reason in the feed; the exposure rails fill toward each
protocol's cap wall.

### Deploy to Arbitrum Sepolia

See **[DEPLOY.md](DEPLOY.md)** for the full step-by-step (faucet, deploy, verify
on Arbiscan, sanity-check, run the agent). Short version:

```bash
cp .env.example .env       # set PRIVATE_KEY, ARBITRUM_SEPOLIA_RPC, ARBISCAN_API_KEY, AGENT_ADDRESS
npm run deploy:sepolia     # writes deployment.json with live addresses + Arbiscan links
npm run verify:sepolia     # verify contracts on Arbiscan
npm run check:sepolia      # read back live state
cp deployment.json frontend/public/
AGENT_PRIVATE_KEY=0x... RPC_URL=$ARBITRUM_SEPOLIA_RPC node agent/index.js --loop 3
```

For recording a demo, **[DEMO.md](DEMO.md)** has a timed ~3-minute shot list and
narration built around the live onchain rejection.

All npm scripts: `test`, `demo`, `agent:localtest`, `node`, `deploy:local`,
`deploy:sepolia`, `agent`, `compile`.

## The agent

The agent's **brain is an LLM** (`agent/brain.js`): each turn it observes live
opportunities, current positions, and the history of its own past outcomes, then
decides the next action and returns structured JSON (`DEPOSIT` / `WITHDRAW` /
`HOLD`, venue, amount, reasoning, confidence). Crucially, the brain is **not told
the numeric policy limits** — it maximizes risk-adjusted yield, hits the
contract's boundary, reads the on-chain rejection from its history, and adapts on
the next turn. The contract is the teacher.

Around the brain: `strategy.js` gathers context and validates the LLM's output
(input hygiene — well-formed JSON, real approved venue — not safety), and
`index.js` runs the observe → reason → act → learn loop. Without an
`ANTHROPIC_API_KEY`, or if the LLM returns something unusable, the agent falls
back to a deterministic risk-adjusted strategy so it always runs. Either way the
policy contract is the sole safety authority.

```bash
# in-process proof of the brain's parser, the validator, and the fallback loop:
npm run agent:localtest

# against a deployment (LLM brain if ANTHROPIC_API_KEY is set, else fallback):
AGENT_PRIVATE_KEY=0x... RPC_URL=https://... node agent/index.js --loop 3

# flags:
#   --loop N     run N turns (watch it adapt after a block)
#   --greedy     deterministic, concentrates into the top venue and gets
#                rejected onchain — a guaranteed live rejection for demos
#   --fallback   force the deterministic strategy (ignore the LLM)
```

Design principle: the agent genuinely decides and is allowed to be wrong, greedy,
or manipulated. Safety never depends on it — the PolicyManager rejects any breach
onchain. Making the agent smarter does not weaken the guarantee; it makes the
rejection more meaningful.

## Dashboard

A treasury operator's control panel (`frontend/`, Vite + React + ethers). It
shows treasury allocation, the policy limits, an **exposure-rails** view (each
protocol's deployed amount filling toward its hard cap), and the live agent
proposal feed with PASS / PENDING / BLOCKED verdicts. Governance can approve or
reject pending proposals from a connected wallet.

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

On first load it auto-reads `frontend/public/deployment.json` if present (copy
the output of `scripts/deploy.js` there); otherwise paste the deployment JSON and
an RPC URL on the connect screen. Reads refresh every 4s. Approve/reject use an
injected wallet (the governance account).

The signature view is the exposure rails: the red wall is the per-protocol cap.
When the agent over-allocates, the proposal shows up BLOCKED in the feed with the
onchain rejection reason - the project's whole thesis, made visible.

## Repo layout

```
contracts/              Solidity: Vault, PolicyManager, MockYieldProtocol, MockUSDC
agent/                  LLM-driven agent (brain.js decides, strategy.js validates + fallback)
frontend/               Vite + React dashboard
scripts/                deploy, demo, agent-localtest
test/                   full Hardhat suite (14 tests)
```

## Roadmap (post-buildathon)

- Portable policy schema so any agent framework can plug into YieldRails enforcement.
- Live adapters for Aave/Compound/GMX on Arbitrum One.
- Drawdown and time-weighted exposure rules.
- Verifiable agent reasoning (inference attestation).

## License

MIT
