# Deploying YieldRails to Arbitrum Sepolia

Arbitrum Sepolia is the expected target for the buildathon (mainnet is not
required). Chain ID `421614`, explorer `https://sepolia.arbiscan.io`.

## 1. Get a deployer account and testnet ETH

Use a fresh throwaway account for the buildathon - never a key with real funds.

- Export its private key (MetaMask: Account details -> Show private key).
- Fund it with Arbitrum Sepolia ETH from a faucet:
  - https://faucet.quicknode.com/arbitrum/sepolia
  - https://ethglobal.com/faucet/arbitrum-sepolia-421614
  - or bridge Sepolia L1 ETH via https://bridge.arbitrum.io
- A few hundredths of an ETH is plenty; deployment costs are tiny on L2.

## 2. Configure the environment

```bash
cp .env.example .env
```

Fill in:

```
PRIVATE_KEY=<deployer private key>
ARBITRUM_SEPOLIA_RPC=https://sepolia-rollup.arbitrum.io/rpc
ARBISCAN_API_KEY=<key from https://arbiscan.io/myapikey>   # for verification
AGENT_ADDRESS=<address allowed to propose>                 # optional; defaults to deployer
```

The agent address is the only account permitted to call `propose()`. For the
demo you can use the deployer as both governance and agent, or set a separate
`AGENT_ADDRESS` and run the agent from that key.

## 3. Deploy

```bash
npm run deploy:sepolia
```

This deploys MockUSDC, Vault, PolicyManager, and two MockYieldProtocol venues
(Aave, Compound), wires them, approves both venues, and funds the treasury with
100,000 mock USDC. It writes `deployment.json` and prints Arbiscan links for each
contract.

Copy the deployment into the dashboard so it auto-connects:

```bash
cp deployment.json frontend/public/
```

## 4. Verify the contracts on Arbiscan

```bash
npm run verify:sepolia
```

Uses the constructor args saved in `deployment.json`. Verified source on Arbiscan
is a credibility signal for judges and lets anyone read the policy logic.

## 5. Confirm the deployment is live

```bash
npm run check:sepolia
```

Prints the wired addresses, treasury balances, per-venue exposure vs cap, and the
proposal list - a quick sanity check that everything is connected and funded.

## 6. Run the agent against Sepolia

```bash
AGENT_PRIVATE_KEY=<agent key> \
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc \
node agent/index.js --loop 3
```

Each proposal is a real transaction on Arbitrum Sepolia, visible on Arbiscan and
in the dashboard. Add `--greedy` to force the onchain rejection.

## 7. Dashboard

```bash
cd frontend && npm install && npm run dev   # http://localhost:5173
```

It auto-reads `frontend/public/deployment.json`. Connect the governance wallet to
approve or reject pending proposals.

## Notes

- The public Arbitrum RPC is rate-limited. For a smoother live demo, use a free
  Alchemy or QuickNode Arbitrum Sepolia endpoint and set it as
  `ARBITRUM_SEPOLIA_RPC` and `RPC_URL`.
- MockUSDC has an open `faucet()` so you can top up the treasury anytime; swap it
  for canonical USDC and a real protocol adapter for a production deployment.
