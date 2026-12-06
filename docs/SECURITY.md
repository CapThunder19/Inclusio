# Security note

## Key custody

- Each agent (buyer, underwriter, miner, relayer) and the human owner has its own secp256k1 key in the repository's `.env`, which is gitignored. `npm run keys` writes new keys there and prints only public keys and addresses.
- On Tachi, transactions are signed with BIP-340 Schnorr and quotes with ECDSA (EIP-712). Keys are normalised to the even-Y form so both resolve to the same address; the client refuses to start if they do not match.
- For production, agent keys should sit behind a signer that only signs inside the agent's limits, such as Tachi's MCP flow where agents prepare and a human approves in the Taurus extension. The demo keys hold test funds only.

## Spending controls

`SpendGuard` is the agent's leash, set by a human owner and enforced on chain:

| Limit | Applies to | Error when exceeded |
|---|---|---|
| Max per action | each bounty or premium | `OverPerActionLimit` |
| Daily budget | total spend per UTC day | `OverDailyBudget` |
| Max deadline | how far ahead an agent may commit | `DeadlineTooFar` |
| Miner allow-list | which miners a bounty may pay | `MinerNotAllowed` |
| Exposure cap | underwriter payout collateral at risk | `OverExposure` |

- Only the owner bound by the agent (`bindOwner`, once) can change its limits. The agent key cannot.
- Only the market contracts are registered as guard consumers and registry reporters.
- Cover is fully collateralised: the underwriter's payout is transferred into the pool when the policy is bought.
- The optional language model only proposes decisions. Its amounts are clamped by the agent's rules, and the guard still applies.

## Trusted services

| Component | Trust |
|---|---|
| Payout decisions | None: the verifier checks Bitcoin headers (proof-of-work, difficulty, most-work chain), merkle inclusion, the spent outpoint and the coinbase tag on chain. |
| Relay checkpoint | The starting header is trusted. Everything after it must carry valid proof-of-work. |
| Relayers | Untrusted. Anyone can submit headers; invalid ones revert. |
| Fee feed (Esplora) | Affects quotes only, never settlement. |
| x402 | The seller verifies the buyer's tSATS transfer on chain and rejects reused payment hashes. |

## Attacks considered

| Attack | Defence |
|---|---|
| Buyer replaces or double-spends the covered transaction to collect cover | Policies and bounties are keyed by the **outpoint**, not the txid. Any confirmed spend of those coins fulfils the policy. |
| Buyer bribes miners to exclude the transaction | Payouts should stay well below what excluding it from every block for the whole window would cost; a forced bounty at one block left raises that cost. |
| Forged blocks | Forging K confirmations costs K real blocks (over 3 BTC each on mainnet), so payouts must stay far below that. Regtest mode offers no such security and is for demos only. |
| Fake inclusion proofs | Merkle proofs are checked against relay roots; 64-byte transactions are rejected (inner-node ambiguity). |
| Reorgs | The relay follows the most cumulative work and rewrites its main chain; proofs require a minimum number of confirmations. |
| Claim after a refund race | Proofs are accepted until deadline + confirmations + a claim window; refunds and cover claims open only after that. |
| Signature malleability | Low-s rule on quote signatures; nonces are single-use per underwriter. |
| Censorship bounties (pay miners to exclude) | The contracts only support inclusion. There is no way to post an exclusion bounty. |

## Known limitations

- **Regtest in the demo.** Its proof-of-work is trivial, so the demo relay shows the mechanism, not the security. Mainnet mode is implemented and exercised with real headers by `verify-mainnet`.
- **tSATS, not BTC.** Tachi contracts cannot hold native BTC yet.
- **Relay simplifications:** no median-time-past or future-timestamp checks, and a trusted checkpoint.
- **Coinbase tag convention:** the miner marks its payout address in the coinbase with `INCL` + 20 bytes. Untagged blocks cannot claim bounties (the bounty refunds).
- **Privacy:** posting a bounty or cover reveals which outpoint the agent cares about.
- **No audit.** Hackathon code.
