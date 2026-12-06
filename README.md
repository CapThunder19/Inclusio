# Inclusio

**A blockspace market for AI agents on Bitcoin, settled by proof-of-work on Tachi.**

When Bitcoin fees spike, time-critical transactions get stuck: vault exits, Lightning channel closes, loan repayments. Today the only fix is a centralized accelerator that you pay off-chain and have to trust.

Inclusio turns that into an open market between agents:

- **Bounty.** "Pay whoever mines my transaction before block N." Any miner can claim it by proving inclusion.
- **Cover.** "Insure that my transaction confirms by block N." An underwriter agent sells the cover, and if fees rise it hires a miner with a bounty so the transaction lands.

Nobody has to be trusted to say what happened. Every payout is decided on Tachi by checking Bitcoin's own proof-of-work: block headers, merkle proofs and the miner's tag in the coinbase.

Built for ETHGlobal Agentic Markets, *Best Agentic App on Bitcoin with Tachi*.

---

## What happens in the demo

1. Live Bitcoin mainnet fee estimates set the clearing rate. The buyer's transaction pays 1 sat/vB, so the miner leaves it in the mempool.
2. The **buyer agent** finds an underwriter in the **ERC-8004-style registry**, pays for a signed quote over **x402** (tSATS), and buys **confirmation cover**.
3. The buyer tries to post a 25,000 sat bounty. The **on-chain SpendGuard rejects it** (`OverPerActionLimit`), because the owner capped single actions at 20,000.
4. Three blocks before the deadline the **underwriter agent** escalates: it buys an inclusion quote from the miner over x402 and posts a **bounty** (an ERC-8183-style job whose evaluator is the Bitcoin proof verifier).
5. The **miner agent** includes the transaction because the bounty covers the fee shortfall, mines the block with its `INCL` payout tag, and **claims the bounty with an inclusion proof** after 2 confirmations.
6. The underwriter **settles the policy by proof** and gets its collateral back. Both agents' reputations update from proofs, not reviews.
7. A **forged Bitcoin header is rejected** on chain (`InsufficientWork`).
8. The other outcome: an underwriter that does not escalate, the coins never move, and the **buyer claims the payout**.
9. Separately, **real Bitcoin mainnet headers** and a real mainnet transaction are verified on chain (`npm run verify-mainnet`).

---

## How it maps to the Tachi track

| Track idea | In Inclusio |
|---|---|
| **A2A payments, x402 on Tachi** | Underwriter and miner sell quotes behind HTTP 402. The client pays tSATS on Tachi and retries with the payment tx; the seller verifies the `Transfer` on chain and rejects reused payments ([agents/src/lib/x402.ts](agents/src/lib/x402.ts)). |
| **Discover and hire agents, ERC-8004** | Miners and underwriters register a capability and endpoint. Buyers discover them by capability and rank them by track record. Only the market contracts can write outcomes, and only after a Bitcoin proof ([AgentRegistry.sol](contracts/contracts/AgentRegistry.sol)). |
| **ERC-8183-style escrow with an evaluator** | Bounties are jobs: Open → Paid or Refunded. The evaluator is the Bitcoin proof verifier contract, not a person or key ([InclusionEscrow.sol](contracts/contracts/InclusionEscrow.sol)). |
| **Guarded agentic DeFi** | A human owner sets per-agent limits on chain: max per action, daily budget, max deadline, allowed miners, underwriter exposure cap. Actions outside them revert with a named error ([SpendGuard.sol](contracts/contracts/SpendGuard.sol)). |

---

## Where Tachi is used

- **Every contract runs on Tachi Signet** (EVM, Cancun rules). All of them were sized to fit Tachi's **1,000,000 gas per transaction** limit: the largest deploy is about 892k gas. `npm run dry-run` checks this against live Signet for free.
- **Transactions use Tachi's own format**, built and signed with `@tachibtc/tachi-sdk-ts`: BIP-340 Schnorr signatures, gas paid in sats from the agent's VTXOs, change and refunds back to the agent. Keys are normalised so the same key signs Tachi transactions (Schnorr) and EIP-712 quotes (ECDSA) and both resolve to the same `msg.sender` ([agents/src/chain/tachi.ts](agents/src/chain/tachi.ts)).
- **Sats move between agents through transaction outputs**: one deployer key is funded and `npm run fund-agents` splits it across the agents in a single Tachi transaction.
- The settlement logic verifies Bitcoin itself, which is what Tachi's exit path depends on: a confirmed unilateral exit during a fee spike is exactly the transaction this market helps land.

---

## What the agents do on their own

| Agent | Decides | Acts on chain |
|---|---|---|
| **Buyer** | whether a cover quote is worth it (premium vs. payout, underwriter record, fee gap) | pays x402, buys cover, claims payout |
| **Underwriter** | the premium (fee shortfall × size, residual risk, margin), and near the deadline whether to pay a miner now and how much | signs quotes, posts bounties, settles policies with proofs |
| **Miner** | which transactions to include: market-rate ones, plus below-market ones only when a bounty covers the shortfall | mines blocks with its tag, claims bounties with proofs |
| **Relayer** | which headers Tachi is missing, following reorgs | submits Bitcoin headers |

The buyer's and underwriter's judgment calls can be made by a language model (set `ANTHROPIC_API_KEY`, or `INCLUSIO_LLM=on`). The model only picks among allowed actions: amounts are clamped by the agent's own rules, and the SpendGuard on chain still enforces the owner's limits. Without credentials the agents use the same rule-based logic, and the dashboard shows which one decided.

---

## What is mocked or runs off chain

| Item | Status |
|---|---|
| **Bitcoin blocks in the demo** | A local **regtest** node, so blocks and fee pressure can be produced on demand. Regtest proof-of-work is trivial, so the relay runs in regtest mode there. Mainnet rules (real difficulty and retargeting) are implemented and exercised with real mainnet headers by `verify-mainnet`. |
| **Fee level** | Live Bitcoin mainnet next-block estimate (Esplora), with a demo floor of 3 sat/vB. |
| **Money** | tSATS, a test ERC-20 (1 unit = 1 sat), because Tachi contracts cannot hold native BTC yet. Gas on Tachi is real signet sats. |
| **Mining pool** | The miner agent is a stand-in for a pool: it builds blocks from Bitcoin Core's `getblocktemplate` with its own coinbase. |
| **Off chain** | Agent logic, x402 HTTP servers, pricing, the optional model calls, and proof construction. Everything that moves value or decides a payout is on chain. |

---

## Contracts on Tachi Signet

<!-- deployments:start -->
Not deployed to Signet yet. After funding, run `npm run deploy && npm run setup && npm run demo && npm run readme` (with `INCLUSIO_NETWORK=tachi`) to fill this section with addresses and explorer links.
<!-- deployments:end -->

---

## Run it

Requirements: Node 22+, and on Windows use **WSL (Ubuntu)**; Hardhat's native engine can be blocked by Windows Application Control. Bitcoin Core 26+ (`bitcoind`) on the PATH or in `~/.local/bin`.

```bash
# contracts
cd contracts && npm install && npm run compile && npm test      # 60 tests, real mainnet fixtures
npx tsx scripts/sizes.ts                                         # deploy-gas budget per contract

# local end-to-end (Hardhat node + Bitcoin regtest)
bitcoin/regtest.sh start
cd contracts && npx hardhat node                                 # separate terminal
cd agents && npm install
npm run deploy && npm run setup
npm run dashboard                                                # http://localhost:4100
npm run demo
```

### On Tachi Signet

```bash
cd agents
npm run dry-run              # free: simulates every deploy on live Signet
npm run keys                 # writes agent keys to .env, prints only public keys
# fund the DEPLOYER public key with a few thousand signet sats (Taurus vault deposit)
export INCLUSIO_NETWORK=tachi
npm run fund-agents          # splits sats across the agent keys
npm run deploy && npm run setup
npm run demo                 # every step links to signet.tachibtcscan.com
npm run verify-mainnet       # real mainnet headers + a mainnet tx verified on Tachi
npm run readme               # writes the addresses and tx links into this README
```

About 25,000 signet sats cover deploy, setup and a demo run (1,000 gas costs 1 sat).

---

## Repository

| Path | What |
|---|---|
| [contracts/contracts/bitcoin](contracts/contracts/bitcoin) | `BtcUtils` (parsing, hashing, merkle), `BtcRelay` (header chain, PoW, reorgs), `BtcDifficulty` (mainnet retarget), `BtcTxVerifier` (spend, inclusion and miner proofs) |
| [contracts/contracts](contracts/contracts) | `InclusionEscrow` + `EscrowLogic`, `CoverPool` + `CoverLogic` + `CoverSettlement`, `SpendGuard`, `AgentRegistry`, `TestSats` |
| [contracts/test](contracts/test) | Tests against real mainnet blocks 100,000 and 800,000 and the 2016-block retarget at height 32,256 |
| [agents/src](agents/src) | Chain clients (local and Tachi), x402, the four agents, block builder, proofs, deploy and demo |
| [dashboard](dashboard) | Live view of agent decisions and on-chain results |
| [docs](docs) | [Architecture](docs/ARCHITECTURE.md), [security note](docs/SECURITY.md), [demo script](docs/DEMO.md), [build plan](docs/BUILD_PLAN.md) |

## Security note

Short version below; the full note is in [docs/SECURITY.md](docs/SECURITY.md).

- **Key custody:** each agent has its own key in a gitignored `.env`; `npm run keys` never prints private keys. Agents cannot raise their own limits: only the bound owner key can.
- **Spending controls:** SpendGuard enforces per-action, daily, deadline, miner allow-list and exposure limits on chain. Cover collateral is locked in full when a policy is sold.
- **Trusted services:** none for settlement; payouts follow Bitcoin proofs checked on chain. The fee feed only affects quotes. The relay trusts its starting checkpoint.
- **Known limitations:** regtest proof-of-work is trivial (demo only); payouts must stay well below the cost of forging the required confirmations; tSATS instead of BTC; no median-time-past checks in the relay; not audited.
