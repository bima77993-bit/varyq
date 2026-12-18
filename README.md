# VaryQ — QUBO portfolio optimizer on QMS

**Live app:** https://bima77993-bit.github.io/varyq/
**Analytics (measurement):** https://bima77993-bit.github.io/varyq/#analytics
**Contract (QMS Testnet, chain 19480):** see [`deployment.json`](deployment.json)
**Explorer:** https://testnet.qmsscan.io

VaryQ is a DeFi × compute product built for the QMS Builder Program Cohort II.
The QMS whitepaper (v1.1, §8) names **Markowitz portfolio optimization** as the
first commercial problem class for its useful-work solver marketplace, and
imagines *platforms submitting problems on behalf of their users* (§8.1).
VaryQ is that platform client, live on Testnet 2 today:

1. **Formulate** — risk aversion `q` and position cap `K` become a QUBO over
   8 sleeves (QMS, test USDC, WETH, WBTC, QWAP LP basket, post-quantum
   infra basket, AI agent basket, QMS staking sleeve):
   `minimize q·xᵀΣx − μᵀx + P(Σxᵢ − K)²`.
2. **Solve & verify** — simulated annealing with cardinality-preserving swap
   moves, proven optimal by exact enumeration for this universe, and
   re-checked against the original constraints before commit (whitepaper
   §8.3). A seed makes every run reproducible by anyone.
3. **Commit under post-quantum finality** — weights, solution hash, and
   objective are committed to the `VaryQVault` contract. The UI tracks each
   transaction from *pending* to *finalized* (hybrid ML-DSA-44 + Ed25519
   finality) before calling an allocation settled.
4. **Withdraw anytime** — pause can stop deposits/commits, never withdrawals.

On testnet, sleeves are on-chain accounting buckets for the committed
allocation. μ/Σ are illustrative model inputs (labelled in the UI), not market
data. Test QMS has no monetary value. Not financial advice.

## Why QMS

- **Useful work:** portfolio optimization is QMS's first marketplace problem
  class. VaryQ already formulates, solves, verifies, and commits in exactly
  that shape; when v2 client rewards open, problems move to QMS miners.
- **Post-quantum finality:** allocation commits settle under hybrid PQ
  finality — the property a long-horizon portfolio product actually needs.
- **EVM compatibility:** standard tooling, verified contract, public RPC.

## 90-day plan

- **Days 1–30:** QWAP swap execution for sleeve rebalances
  (WQMS/USDC/USDT/WETH/WBTC), μ/Σ estimation from QWAP pool prices, public
  solver API.
- **Days 31–60:** 32+ asset universes where annealing beats enumeration,
  treasury mode for DAOs (whitepaper §8.4), allocation alerts, security
  review and bug bounty.
- **Days 61–90:** useful-work marketplace integration when v2 opens,
  ERC-4337 smart-account vaults with session keys, mainnet readiness with
  the QMS team.

Revenue (mainnet only): small management fee on vault TVL plus a solver fee
per marketplace problem. Testnet is free.

## Run it

```bash
npm install
npm test            # solver tests + selector tests + Hardhat contract tests
npm run compile     # solc compile check
```

Frontend is dependency-free static HTML/CSS/JS (`index.html`, `styles.css`,
`src/`), served by GitHub Pages. Reads use the public QMS RPC
(`https://rpc.testnet.qms.finance`); writes go through the visitor's wallet.
VaryQ never asks for a seed phrase or private key.

Deploy (needs a funded testnet deployer key at `~/.qms-builder/deployer.json`):

```bash
npm run deploy      # deploy + Blockscout source verification
npm run seed        # two disclosed founder test positions
```

## Layout

```
contracts/VaryQVault.sol   vault: deposits, allocation commits, sleeves, withdrawals
src/solver.js              QUBO formulation + annealing + exact verification
src/app.js                 frontend: RPC reads, wallet writes, finality tracking
src/config.js              chain + contract config (written by deploy)
scripts/                   compile / deploy / seed / rpc helpers
test/                      solver + selector tests
test-hardhat/              contract tests (7 passing)
```

## Security notes

- Custom errors, checks-effects-interactions, reentrancy lock, two-step
  ownership, per-sleeve concentration cap (70% contract-level; solver 25% for 4+ positions),
  sleeve accounting always sums to the user balance (rounding remainder is
  explicitly assigned, tested to the wei).
- Withdrawals remain open while paused.
- Built by a security researcher; a public bug bounty is in the 90-day plan.

## License

MIT © Rommy Ariandi
