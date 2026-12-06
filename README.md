# Inclusio

**A blockspace market for AI agents on Bitcoin, settled by proof-of-work on Tachi.**

**Live:** https://capthunder19.github.io/Inclusio/ (reads the contracts on Tachi Signet live, and lets you verify a real Bitcoin mainnet transaction on Tachi from your browser)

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

The buyer's and underwriter's judgment calls can be made by a language model (set `GEMINI_API_KEY`, free tier works, or `ANTHROPIC_API_KEY`; check with `npm run test-model`). The model only picks among allowed actions: amounts are clamped by the agent's own rules, and the SpendGuard on chain still enforces the owner's limits. Without credentials the agents use the same rule-based logic, and the dashboard shows which one decided.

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
Network: **tachi** (chain id 1413695561), deployed 2026-12-06.

| Contract | Address | Deploy tx | Gas |
|---|---|---|---|
| TestSats | [0x3DeF60FaBE036DB30E57cb3c0aA35504649cc0DD](https://signet.tachibtcscan.com/address/0x3DeF60FaBE036DB30E57cb3c0aA35504649cc0DD) | [0x54fe59e4…fb1ee2](https://signet.tachibtcscan.com/tx/54fe59e44ee3be9d68131069047d1e45c4afe3dcc80da7297a92c82c28fb1ee2) | 605,970 |
| BtcDifficulty | [0xD823a164C7A7F998BB8CcB209097852618D66Ff3](https://signet.tachibtcscan.com/address/0xD823a164C7A7F998BB8CcB209097852618D66Ff3) | [0x24213151…813522](https://signet.tachibtcscan.com/tx/24213151ddc163d62f1a058cc1e397d7807a656e8a4c25d16c5586e755813522) | 206,238 |
| BtcRelay | [0xB27A47b3E0F63ac028e3248F3C3FF246DA5148E6](https://signet.tachibtcscan.com/address/0xB27A47b3E0F63ac028e3248F3C3FF246DA5148E6) | [0x96e4dbd1…a3cf62](https://signet.tachibtcscan.com/tx/96e4dbd18f68103629395e37cc9e717515b16f0869f3c11b740740ebb9a3cf62) | 728,817 |
| BtcTxVerifier | [0x74A8678ec31d2eB46024a103D877694FE7877c68](https://signet.tachibtcscan.com/address/0x74A8678ec31d2eB46024a103D877694FE7877c68) | [0x6923d567…9af68f](https://signet.tachibtcscan.com/tx/6923d5676aa97523d5cdc88fa269b6275de67f5c8a8ce94e1e91cd78209af68f) | 891,832 |
| SpendGuard | [0x4BA72C6693eDBCBb0A504831D295C13a72d5e351](https://signet.tachibtcscan.com/address/0x4BA72C6693eDBCBb0A504831D295C13a72d5e351) | [0xa8c107c7…3813ea](https://signet.tachibtcscan.com/tx/a8c107c7623740c08366bdb1dc9b625a34c0b94d310d88876d88250b113813ea) | 851,854 |
| AgentRegistry | [0x33160202520Fd0175549aaC92d258108267710a5](https://signet.tachibtcscan.com/address/0x33160202520Fd0175549aaC92d258108267710a5) | [0x8f50ff6f…e86c17](https://signet.tachibtcscan.com/tx/8f50ff6f6b1d8648c932cb0280064526afcfd3bf2cee7a8ad3e8ee602fe86c17) | 857,107 |
| EscrowLogic | [0xFaE6F54AFb312Fc29B4A348Fb169e13ff00e8cf1](https://signet.tachibtcscan.com/address/0xFaE6F54AFb312Fc29B4A348Fb169e13ff00e8cf1) | [0xafc22c88…ffc1d0](https://signet.tachibtcscan.com/tx/afc22c88cddb7853783ed892584b00d739739394b013c7d747c1b9a538ffc1d0) | 359,769 |
| InclusionEscrow | [0x52D79bd9B56c9AE195f9FF4CdEa78020036e2217](https://signet.tachibtcscan.com/address/0x52D79bd9B56c9AE195f9FF4CdEa78020036e2217) | [0x0f621f2e…125985](https://signet.tachibtcscan.com/tx/0f621f2e0797db647ee180446c999c7ae7f0e7bb1f483fcdf975481d1b125985) | 832,368 |
| CoverLogic | [0xccf952E1d99708Cf039b3D6478a4E77F39aF203F](https://signet.tachibtcscan.com/address/0xccf952E1d99708Cf039b3D6478a4E77F39aF203F) | [0x324b2fa2…4984af](https://signet.tachibtcscan.com/tx/324b2fa22c855b79b3f287272116dd8c3afa6821e15efe9988c3a5e8044984af) | 699,859 |
| CoverSettlement | [0x9cc5599E806B8f2575fEe6b19374FCAA3017130E](https://signet.tachibtcscan.com/address/0x9cc5599E806B8f2575fEe6b19374FCAA3017130E) | [0x962fc950…c1a380](https://signet.tachibtcscan.com/tx/962fc95006d55319c5b440f6345333271fde8437cf908cc96510ead10bc1a380) | 518,455 |
| CoverPool | [0x764bd7dFB0E0f499C45ECe3F90f0C3bc4Abd7347](https://signet.tachibtcscan.com/address/0x764bd7dFB0E0f499C45ECe3F90f0C3bc4Abd7347) | [0x275b0930…b188e8](https://signet.tachibtcscan.com/tx/275b0930507cce7c8821b09b7b02bdadb07de8d6c00067dcbfd86eb921b188e8) | 726,976 |

Key transactions (rejections are on-chain safeguards doing their job):

| Step | Result | Tx |
|---|---|---|
| buyer: tSATS from faucet | ✅ success | [0x29ebb1fd…aa31a6](https://signet.tachibtcscan.com/tx/29ebb1fdc146d2d10db52e088573ac07ec093b9b8d086390e70ab43dd0aa31a6) |
| buyer: approve 0x52D79bd9B56c9AE195f9FF4CdEa78020036e2217 | ✅ success | [0xbad890c3…babefe](https://signet.tachibtcscan.com/tx/bad890c3632a69f43d97cedc6176c14b9229cd1f7897eb9a80adf97539babefe) |
| buyer: approve 0x764bd7dFB0E0f499C45ECe3F90f0C3bc4Abd7347 | ✅ success | [0x585f82f0…c3af31](https://signet.tachibtcscan.com/tx/585f82f0cfa0ef92388cd46ff0c615a383c7e7c288bbfbf059d6bdb8b2c3af31) |
| buyer: bind guard owner 0x53Ffd8856a359F6db0870e32DfF29dFBdd26620F | ✅ success | [0x3d9390e5…89530c](https://signet.tachibtcscan.com/tx/3d9390e53cc6e8563d8f82f10418c8b0eaa2009eacaa334ee96207913e89530c) |
| owner: set buyer limits | ✅ success | [0x093bdf23…c29670](https://signet.tachibtcscan.com/tx/093bdf230e869a4261bf8351b98dd4c2706bba435319f2816afa8663f1c29670) |
| owner: allow miner 0xC2F6d77020198883db99FaE3424A53065D9005F9 for buyer | ✅ success | [0x3ccb0c2a…7dd286](https://signet.tachibtcscan.com/tx/3ccb0c2a3a355df23dde8d8ae8218ea5f5032719ad0f6ba0ccc35798c27dd286) |
| underwriter: tSATS from faucet | ✅ success | [0x81aa21f5…0d6a19](https://signet.tachibtcscan.com/tx/81aa21f55c997d88a3b4c4434eb41d3773a5ef81e76cc6d4db61175a590d6a19) |
| underwriter: approve 0x52D79bd9B56c9AE195f9FF4CdEa78020036e2217 | ✅ success | [0x47ba6b65…90f09e](https://signet.tachibtcscan.com/tx/47ba6b65f06dbd2fd347ce74ff563ea764cc5c96ab27430223fa53fd7490f09e) |
| underwriter: approve 0x764bd7dFB0E0f499C45ECe3F90f0C3bc4Abd7347 | ✅ success | [0x35aaa7cf…1345d2](https://signet.tachibtcscan.com/tx/35aaa7cf5c06eb3b655e90d67cf691ebb7e9ecf00e8c90fc5adebd59a21345d2) |
| underwriter: bind guard owner 0x53Ffd8856a359F6db0870e32DfF29dFBdd26620F | ✅ success | [0xbc9d1b0a…63b3da](https://signet.tachibtcscan.com/tx/bc9d1b0abb3a6be83e0050014937ef67b9422affb6a17df4d714a6547263b3da) |
| owner: set underwriter limits | ✅ success | [0xe71ae530…149e1b](https://signet.tachibtcscan.com/tx/e71ae53075a9051dca106a5b2df79ddb3983d15b92a2e5b4de94f8c602149e1b) |
| owner: allow miner 0xC2F6d77020198883db99FaE3424A53065D9005F9 for underwriter | ✅ success | [0xfa8d7066…384fbc](https://signet.tachibtcscan.com/tx/fa8d7066391c52138dc86048a4ec034263c38f355724cc24904f01c6f5384fbc) |
| miner: register btc-inclusion | ✅ success | [0x47316349…f8d1a3](https://signet.tachibtcscan.com/tx/47316349c8a9d44232a5e52291f6daad6d3b0be7c02e0726e0bf8c39c8f8d1a3) |
| underwriter: register confirmation-cover | ✅ success | [0xacbca431…52a6db](https://signet.tachibtcscan.com/tx/acbca431a94d839f8794fcadd13b9e8fbac641d7e988681457f8e334f652a6db) |
| buyer: paid 25 tSATS over x402 for a signed cover quote | ✅ success | [0x006bdf0e…6f0e66](https://signet.tachibtcscan.com/tx/006bdf0e94becd8839420876960a3b3a8d29cc63c52d657d1a8434b3066f0e66) |
| buyer: bought confirmation cover on 6250b8f1c2ae…:0 until block 109 | ✅ success | [0x2154ea0f…2e1a13](https://signet.tachibtcscan.com/tx/2154ea0fff4f4b289cc5e7f0e696c7239e9ab768034f797262ba833a342e1a13) |
| buyer: tried to post a 25000 sat bounty directly | ❌ rejected: `OverPerActionLimit(25000, 20000)` | [0xd6fea566…d80315](https://signet.tachibtcscan.com/tx/d6fea5661a454254a1e689748db7cf37701f259f50c9faad07df33cfead80315) |
| underwriter: paid 5 tSATS over x402 for a miner inclusion quote | ✅ success | [0x21a54dd3…5ac61e](https://signet.tachibtcscan.com/tx/21a54dd389494ceda0fe1af311bec0707710ccf4f5657640887765c5d85ac61e) |
| underwriter: posted bounty on 6250b8f1c2ae…:0 (deadline block 109) | ✅ success | [0xdcc2b42c…a8542b](https://signet.tachibtcscan.com/tx/dcc2b42c21abe185d2ccf8f585942f123c0887d774b4e24ffd4034e131a8542b) |
| miner: claimed bounty #0 with a Bitcoin inclusion proof (block 107, 2 confs) | ✅ success | [0xab761c15…18f21c](https://signet.tachibtcscan.com/tx/ab761c1533d940d9ddc6b48f499ce43490eed03d5e11e8112c1ff7c07b18f21c) |
| underwriter: policy #0 fulfilled: the covered coins moved in block 107 | ✅ success | [0xb39b5c37…cb176a](https://signet.tachibtcscan.com/tx/b39b5c37cbce73a771712b689dd702ac1caf770bc2a8b64fc5e52bb539cb176a) |
| relayer: submitted a forged Bitcoin header without valid proof-of-work | ❌ rejected: `InsufficientWork(0xf2320701669daba1c045f4bf46f0e3036b61944e68d1ca493273cdfaaeb7e2be)` | [0x40f71352…8d09de](https://signet.tachibtcscan.com/tx/40f713520c130a080a0057af6fcf7049aa5dffd71554d993a56c0f003f8d09de) |
| buyer: paid 25 tSATS over x402 for a signed cover quote | ✅ success | [0x2df8dc6a…f7d9d5](https://signet.tachibtcscan.com/tx/2df8dc6a83a8829446eba7567200400a874d953311b41c82f8fb89b100f7d9d5) |
| buyer: bought confirmation cover on 1a3e79a02ad3…:1 until block 112 | ✅ success | [0x72b06da8…993dfb](https://signet.tachibtcscan.com/tx/72b06da866aaf6c710cd3a1be9245f9610027d852454c5143ee8d099fe993dfb) |
| buyer: claimed the payout of policy #1 | ✅ success | [0x9e907042…be2da8](https://signet.tachibtcscan.com/tx/9e90704263fbd0439f7e15b9a55dc42eec2382291a37dbe5ddcaa64690be2da8) |
| system: deployed a mainnet-rules relay at 0xA7ad9025E57e268281913F8a274B5645Ce16eF1b | ✅ success | [0xab2bb8ea…f675b8](https://signet.tachibtcscan.com/tx/ab2bb8ea03d5846df36c6dc0554d267802bd93709ee2824dee28fbc42af675b8) |
| relayer: relayed 7 real mainnet headers (978983–978989); proof-of-work checked on chain | ✅ success | [0x0cb769ed…b7ef95](https://signet.tachibtcscan.com/tx/0cb769edf14fd9208793f35678d88e6efefd6b1f0a970accb4e9852511b7ef95) |

Mainnet check: relay `0xA7ad9025E57e268281913F8a274B5645Ce16eF1b` started at Bitcoin block 978982; real mainnet tx `6b10494fde450c449510ddc6a223ddbdf42afe5b6a94c4ed88ad25e86ec13670` verified at 6 confirmations.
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
npx tsx src/tools/new-seed.ts                  # test-only TAURUS seed in .env; import it into the TAURUS extension
# claim signet BTC at faucet.tachibtc.com/signet to the extension's vault deposit address, then:
npx tsx src/tools/identify-vault.ts <tb1p…>   # finds which wallet key owns the vault
npx tsx src/tools/deposit-vault.ts 50000 0 --submit   # registers the deposit on the Tachi ledger
npx tsx src/tools/wallet-keys.ts --use "m/84'/1'/0'/0/0"   # that key becomes the deployer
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
