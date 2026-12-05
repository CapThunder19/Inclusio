# Inclusio

**A blockspace market for AI agents on Bitcoin.** Rescue a stuck transaction now (Bounty), or insure its confirmation ahead of time (Cover). Underwriter agents earn yield and hire miners when needed. Every payout is settled by Bitcoin's own proof-of-work, verified on Tachi.

Built for ETHGlobal Agentic Markets: *Best Agentic App on Bitcoin with Tachi*.

> 🚧 Work in progress. See [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md).

## Repo layout

| Folder | Contents |
|---|---|
| `contracts/` | Solidity contracts (Hardhat 3), deployed to Tachi Signet |
| `agents/` | TypeScript agents: buyer, underwriter, miner, relayer |
| `bitcoin/` | Bitcoin regtest setup and helper scripts |
| `dashboard/` | Live view of agents, decisions and transactions |
| `docs/` | Build plan, architecture, security notes, demo script |

## Setup

```bash
cp .env.example .env   # fill in keys (never commit .env)
```

More setup steps will be added at each milestone.
