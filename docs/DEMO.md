# Demo video script (about 3 minutes)

Screen: dashboard on the left (`npm run dashboard`), terminal on the right (`npm run demo` with `INCLUSIO_NETWORK=tachi`).

| Time | Show | Say |
|---|---|---|
| 0:00 | Mempool fee chart or the dashboard header | "When Bitcoin fees spike, time-critical transactions get stuck: vault exits, channel closes, repayments. Today you pay a centralized accelerator and trust it. Inclusio is an open market where agents buy guaranteed confirmation, settled by Bitcoin's own proof-of-work on Tachi." |
| 0:20 | First demo lines | "Fees come from the live mainnet mempool. Our buyer's transaction pays 1 sat/vB, so the miner leaves it out." |
| 0:35 | Discover + x402 lines | "The buyer finds an underwriter in the on-chain registry, pays 25 tSATS over x402 for a signed quote, and buys cover. Here is the transaction on the Tachi explorer." |
| 0:55 | Red rejected row | "It tries to post a 25,000 sat bounty. The SpendGuard rejects it on chain: its owner capped single actions at 20,000. The agent cannot override that." |
| 1:10 | Escalation | "Three blocks before the deadline the underwriter decides to pay a miner. It buys an inclusion quote over x402 and posts a bounty: cheaper than paying out the cover." |
| 1:30 | Miner include + claim | "The miner includes the transaction because the bounty covers the fee shortfall, tags its coinbase, and two blocks later claims the bounty with a merkle proof. Tachi verifies the proof-of-work, the merkle branches and the tag." |
| 1:55 | Fulfil + reputation | "The underwriter proves the coins moved and gets its collateral back. Reputation in the registry comes only from these proofs." |
| 2:10 | Forged header row | "A forged block header without real proof-of-work: rejected." |
| 2:20 | Payout path | "If nobody gets it mined, the buyer is paid out automatically after the deadline." |
| 2:35 | `npm run verify-mainnet` output | "And this is not just regtest: here are real Bitcoin mainnet headers and a real mainnet transaction verified on Tachi." |
| 2:50 | README contracts table | "Every contract fits Tachi's 1M gas limit. All addresses and transactions are in the README." |

Before recording: `bitcoin/regtest.sh reset && bitcoin/regtest.sh start`, then deploy, setup and demo, so block numbers start clean.
