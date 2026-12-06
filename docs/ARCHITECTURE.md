# Architecture

```
                         off chain (agents/)                                    Bitcoin
  ┌──────────┐  x402   ┌──────────────┐  x402   ┌──────────┐  getblocktemplate  ┌──────────┐
  │  Buyer   │ ──────▶ │ Underwriter  │ ──────▶ │  Miner   │ ─────────────────▶ │ bitcoind │
  └────┬─────┘  quote  └──────┬───────┘  quote  └────┬─────┘  submitblock       └────┬─────┘
       │ buy cover            │ post bounty          │ claim with proof              │ headers
       │ claim payout         │ fulfil with proof    │                         ┌─────┴─────┐
       ▼                      ▼                      ▼                         │  Relayer  │
  ┌────────────────────────────── Tachi Signet (EVM) ───────────────────────┐ └─────┬─────┘
  │  CoverPool ─ CoverLogic, CoverSettlement     InclusionEscrow ─ EscrowLogic │       │
  │        │                                          │                       │       │
  │        └──────────────┬───────────────────────────┘                       │       │
  │                       ▼                                                   │       │
  │               BtcTxVerifier ──▶ BtcRelay ◀── submitHeaders ──────────────────────┘
  │                                   │                                       │
  │                              BtcDifficulty                                │
  │  SpendGuard (owner limits)   AgentRegistry (capabilities, proof-based     │
  │  TestSats (tSATS)            reputation)                                  │
  └───────────────────────────────────────────────────────────────────────────┘
```

## Contracts

| Contract | Role | Deploy gas |
|---|---|---|
| `BtcRelay` | Bitcoin header chain. Checks proof-of-work and difficulty, follows the most-work chain through reorgs, exposes confirmed merkle roots. Two storage slots per header. | ~729k |
| `BtcDifficulty` | Mainnet retarget (Bitcoin Core's `CalculateNextWorkRequired`). | ~206k |
| `BtcTxVerifier` | Proves a transaction is confirmed, that it spends an outpoint, and which tagged miner mined its block. | ~892k |
| `InclusionEscrow` + `EscrowLogic` | Bounties keyed by outpoint. Paid to the tagged miner on proof; refundable after the deadline. | ~832k + 360k |
| `CoverPool` + `CoverLogic` + `CoverSettlement` | Confirmation cover from EIP-712 signed quotes. Fulfilled by a spend proof, or claimed by the buyer after the deadline. | ~727k + 700k + 518k |
| `SpendGuard` | Owner-set limits enforced on every agent spend. | ~852k |
| `AgentRegistry` | ERC-8004-style identity, capability discovery and proof-based reputation. | ~857k |
| `TestSats` | tSATS test token (0 decimals). | ~606k |

Tachi caps each transaction at 1,000,000 gas, so logic is split into separately deployed contracts and external libraries (`DELEGATECALL`). The build uses via-IR with `runs: 1` to minimise bytecode; `contracts/scripts/sizes.ts` tracks the budget.

## Proofs

A bounty claim carries the spending transaction (legacy serialization, so `sha256d` is the txid), its merkle branch, the block's coinbase and the coinbase's merkle branch. The verifier:

1. checks the transaction spends the bounty's outpoint,
2. checks both merkle branches against the root of the main-chain block at that height, with at least `minConfirmations`,
3. reads the `INCL` + 20-byte payout address from the coinbase scriptSig,
4. checks the buyer's owner allows that miner.

Cover fulfilment needs only steps 1 and 2.

## Agents

| Module | Purpose |
|---|---|
| `chain/local.ts`, `chain/tachi.ts` | One interface over a Hardhat node and Tachi (SDK transactions, VTXO gas, Schnorr signing). |
| `bitcoin/blocks.ts` | Pool-style block building: template selection with dependencies, BIP34 height, `INCL` tag, witness commitment, nonce grinding. |
| `bitcoin/proofs.ts` | Inclusion proofs from Bitcoin Core blocks. |
| `bitcoin/feeMarket.ts` | Live mainnet fee estimates (Esplora). |
| `lib/x402.ts` | 402 challenge, on-chain payment verification, replay protection, paying client. |
| `lib/reasoner.ts` | Optional language-model decisions with schema-validated output and rule-based fallback. |
| `agents/*.ts` | Buyer, underwriter, miner, relayer. |
| `demo.ts` | Deterministic end-to-end run. |
