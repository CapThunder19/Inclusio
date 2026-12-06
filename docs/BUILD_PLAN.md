# Inclusio: Build Plan

> A blockspace market for AI agents on Bitcoin. A buyer agent can rescue a stuck transaction now (Bounty) or insure its confirmation ahead of time (Cover). Underwriter agents earn yield and hire miners when needed. Every payout is settled by Bitcoin's own proof-of-work and verified on Tachi.

Target: ETHGlobal Agentic Markets, **Best Agentic App on Bitcoin with Tachi**

---

## 1. Architecture

```
            ┌──────────────── Off-chain (TypeScript agents) ────────────────┐
            │                                                               │
 mempool.space API ──► 👤 Buyer agent ──x402──► 🧠 Underwriter agent ──x402──► ⛏️ Miner agent
 (live mainnet fees)       │                         │                          │
                           │                         │                          ▼
                           │                         │                 Bitcoin regtest (bitcoind)
                           │                         │                          │
                           │                         │                  📡 Relayer agent
            └──────────────┼─────────────────────────┼──────────────────────────┼────┘
                           ▼                         ▼                          ▼
            ┌──────────────────────── Tachi Signet (EVM, Cancun) ─────────────────────┐
            │  SpendGuard ──► InclusionEscrow (Bounty)   CoverPool (Cover)            │
            │                         │                       │                       │
            │                         └────────► BtcRelay ◄───┘  (headers + PoW)      │
            │                                   BtcTx lib (txid, outpoints, coinbase) │
            │  AgentRegistry (ERC-8004 subset)        TestSats (tSATS ERC-20)         │
            └─────────────────────────────────────────────────────────────────────────┘
```

**Core rule:** policies and bounties are keyed by **outpoints (the coins)**, not txids. "Delivered" means that any transaction spending the insured coins was included in a Bitcoin block with at least K confirmations. This blocks RBF/double-spend payout fraud and transaction malleability.

---

## 2. Tech stack

| Layer | Choice |
|---|---|
| Contracts | Solidity ^0.8.24, Hardhat 3 (viem toolbox, TypeScript + Solidity tests), `evmVersion: "cancun"`, ≤ 1,000,000 gas per tx |
| Chain | Tachi Signet: RPC `https://rpc-signet.tachibtc.com`, chain id `0x54434849`, explorer `https://signet.tachibtcscan.com` |
| Bitcoin | Bitcoin Core regtest (Docker or native `bitcoind`) for demo blocks; real mainnet headers for the "wow" verification |
| Agents | Node 24 + TypeScript, `viem`, `@tachibtc/tachi-sdk-ts`, Express (x402 endpoints) |
| Pricing data | mempool.space public API (live mainnet fee histogram, "shadow mode") |
| AI | LLM for planning and explanations; quantitative pricing model for numbers |
| Dashboard | Vite + React (single page), reads contract events |

---

## 3. Repo layout

```
contracts/        Hardhat 3 project
  contracts/BtcRelay.sol          header store, PoW + chain-work check, height tracking
  contracts/lib/BtcTx.sol         parse tx, txid, outpoints, coinbase tag, merkle verify
  contracts/InclusionEscrow.sol   Bounty: post / claim (proof) / refund (deadline)
  contracts/CoverPool.sol         Cover: quote-accept / underwrite / claim / void-by-spend-proof
  contracts/SpendGuard.sol        per-agent limits: max per tx, daily budget, allowed miners
  contracts/AgentRegistry.sol     ERC-8004 subset: register, capability, reputation
  contracts/TestSats.sol          tSATS ERC-20 (faucet mint for demo)
  test/                           TypeScript (node:test + viem) and Solidity tests
  scripts/                        deploy scripts → deployments/signet.json
agents/
  src/shared/               chain client, bitcoin rpc, proof builder, x402 helpers
  src/buyer.ts              watches deadline + mempool, buys Cover or posts Bounty
  src/underwriter.ts        prices Cover, manages exposure, escalates to Bounty
  src/miner.ts              evaluates bounties, mines regtest blocks with coinbase tag
  src/relayer.ts            pushes headers, submits inclusion proofs, earns fee
  src/scenario.ts           scripted end-to-end demo run
dashboard/                  live view of agents, decisions, txs, rejections
docs/                       BUILD_PLAN.md, ARCHITECTURE.md, SECURITY.md, DEMO.md
README.md
```

---

## 4. Contract specs

### BtcRelay
- `constructor(checkpointHeader, height, chainWork, network)`; `network` sets the difficulty rules (regtest or mainnet).
- `submitHeaders(bytes headers)`: verify prev-hash link, `sha256d(header) <= target(bits)`, and retarget rules (mainnet mode). Track best tip by cumulative work.
- `verifyInclusion(txid, height, merkleProof, index) → bool`, requiring `tip - height >= K` (K = 6 mainnet, configurable for regtest).
- Security bound (documented): the maximum payout must stay below the cost of forging K blocks.

### BtcTx (library)
- `txid(rawTxNoWitness)`, `outpoints(rawTx)`, `coinbaseTag(rawCoinbase) → address` (parses a `INCL:<20-byte addr>` marker in the coinbase scriptSig).

### InclusionEscrow (Bounty)
- `post(outpoints[], deadlineHeight, amount)`: goes through SpendGuard and pulls tSATS.
- `claim(id, rawTx, height, proof, index, rawCoinbase, coinbaseProof)`: checks the tx spends one of the outpoints, checks inclusion, pays the coinbase-tag address (it must be an allowed miner for that buyer).
- `refund(id)`: after the deadline, if unclaimed.
- Events: `BountyPosted`, `BountyPaid`, `BountyRefunded`, plus custom errors for each rejection.

### CoverPool (Cover)
- `buy(quoteSig, outpoints[], deadlineHeight, premium, payout)`: an underwriter-signed quote (obtained over x402). The underwriter's payout collateral is locked at purchase (fully collateralised).
- `voidBySpend(id, rawTx, height, proof, index)`: anyone can prove the coins moved before the deadline. The underwriter keeps the premium and the collateral is released.
- `claim(id)`: after `deadline + K` with no spend proof, pays the buyer the payout.
- Underwriter exposure cap enforced (Guard).

### SpendGuard
- Per agent: `maxPerTx`, `dailyBudget`, `allowedMiners`, `maxDeadlineBlocks`, `maxExposure` (underwriters).
- Owner (human) sets the limits; the agent key can only act inside them. Rejections revert with named errors (`OverBudget`, `MinerNotAllowed`, …) so they show up in the explorer.

### AgentRegistry (ERC-8004 subset)
- `register(capability, endpoint, metadataURI)`, `find(capability)`, `recordOutcome(agentId, success)`; only the escrow and pool contracts can write outcomes, so **reputation comes from proofs**.

---

## 5. Agents

| Agent | Inputs | Decision | On-chain actions |
|---|---|---|---|
| Buyer | deadline, mempool (live mainnet), budget | Cover vs Bounty vs wait; how much | `buy` / `post` (via guard) |
| Underwriter | fee histogram, exposure, miner hashrate share | premium quote; when to escalate to a Bounty | signs quotes, `post` bounty |
| Miner | bounty value vs displaced fee, hashrate share | accept or ignore | mines regtest block with coinbase tag |
| Relayer | Bitcoin tip | push headers and proofs | `submitHeaders`, `claim`, `voidBySpend` |

Pricing model: P(coins moved by deadline) from fee-rate position in the projected blocks, plus a Poisson model of block arrival. The premium is the expected loss × margin. The LLM writes a short plain-English reason for each decision, shown in the dashboard.

x402 flow: `GET /quote` → `402` with {amount, token, payTo, nonce}. The buyer pays tSATS on Tachi and retries with `X-PAYMENT: <txHash>`. The server checks the transfer on-chain and returns a signed quote.

---

## 6. Milestones and checkpoints (each checkpoint = commit + push)

### Phase 0: Setup and go/no-go
- [x] CP0.1 Repo scaffold (folders, .gitignore, README stub)
- [x] CP0.2 Hardhat project (compile + local tests, run from WSL on Windows); `Counter` toolchain check
- [x] CP0.3 **SHA-256 probe**: read-only deploy simulation of `Sha256Probe` on Tachi Signet. **Result: GO.** The genesis header hashes to the correct block hash; one double-SHA256 of a header costs ~1,076 gas (`npm run probe:sha256`)
- [x] CP0.3b Tachi chain client (`agents/src/chain/tachi.ts`): VTXO selection, Schnorr signing, receipts; every deploy simulated on live Signet with `npm run dry-run`
- [x] CP0.4 Bitcoin regtest running; script to mine blocks and fetch headers and proofs

### Phase 1: Bitcoin truth layer
- [x] CP1.1 `BtcTx` library + tests (txid, outpoints, merkle) using real mainnet vectors
- [x] CP1.2 `BtcRelay` + tests (PoW check, linking, fork choice, K confirmations)
- [ ] CP1.3 Deploy relay on Signet; relayer agent pushes regtest headers
- [x] CP1.4 "Wow" check: verify a real mainnet block header and tx inclusion on Tachi

### Phase 2: Bounty + Guard (the MVP; must ship)
- [x] CP2.1 `TestSats` + `SpendGuard` + tests
- [x] CP2.2 `InclusionEscrow` (post / claim / refund) + tests, including rejection cases
- [ ] CP2.3 Deploy to Signet; scripted flow: post → mine → claim ✅, over-budget ❌, fake header ❌
- [x] CP2.4 Miner agent (regtest, coinbase tag) + buyer agent (basic)

### Phase 3: Agent market (x402 + ERC-8004)
- [x] CP3.1 `AgentRegistry` + tests + deploy
- [x] CP3.2 x402 server/client helpers (tSATS payment verified on-chain)
- [x] CP3.3 Discovery: buyer finds miners or underwriters by capability; reputation written from proofs

### Phase 4: Cover (insurance)
- [x] CP4.1 `CoverPool` + tests (buy, voidBySpend, claim, exposure cap)
- [x] CP4.2 Underwriter agent: pricing model + escalation to Bounty
- [x] CP4.3 Full scenario: buyer buys Cover → fees rise → underwriter posts Bounty → mined → policy voided by spend proof

### Phase 5: Demo and submission
- [x] CP5.1 Dashboard (agents, decisions, tx links, rejections)
- [x] CP5.2 README: setup, addresses table, tx links, autonomy, Tachi usage, mocked/off-chain list
- [x] CP5.3 SECURITY.md: key custody, spending controls, trusted services, known limitations
- [ ] CP5.4 Demo video (≤ 3 min) + submission

**Cut order if time runs short:** dashboard polish → reputation → Cover (pitch it as next) → mainnet "wow". Phases 0–2 plus the README and security note are the minimum qualifying submission.

---

## 7. Known risks

| Risk | Mitigation |
|---|---|
| SHA-256 precompile missing on Tachi | CP0.3 probe first; fallback to signed relayers |
| 1M gas cap | One header per tx; cap tx size; split verification steps |
| Regtest PoW is trivial | Demo-only, stated clearly; mainnet mode enforces real difficulty |
| Buyer double-spend / bribery | Outpoint-keyed policies, spend-proof voiding, payout caps |
| Scope | Strict phase order and cut list above |

---

## 8. Conventions
- Small commits at every checkpoint, pushed immediately.
- Commit format: `type(scope): summary` (e.g. `feat(relay): verify header PoW`).
- Never commit secrets: keys go in `.env` (gitignored); `.env.example` is committed.

## 9. Status

Done and tested locally (Hardhat node + Bitcoin regtest), with every deploy simulated on live Tachi Signet. Remaining: fund the deployer key, deploy and run on Signet (CP1.3, CP2.3 on Signet), fill the README with `npm run readme`, record the video (CP5.4) and submit.

## 10. Open inputs needed
- [ ] Exact submission deadline (sets the phase timeline)
- [ ] Team members and who owns contracts, agents and dashboard
- [ ] Tachi Signet funded key (sats for gas) and optional MCP access token
