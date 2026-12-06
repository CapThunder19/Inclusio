// One-time agent setup after deploy (safe to re-run):
// - the owner binds itself to the buyer and underwriter agents and sets their limits
// - agents get test sats and approve the market contracts
// - the miner and underwriter register in the agent registry
//
//   npx tsx src/setup.ts
import type { TxResult } from "./chain/types.js";
import { chainForRole } from "./chain/index.js";
import { cfg } from "./config.js";
import { emit } from "./lib/events.js";
import { loadDeployment, recordTx } from "./lib/deployments.js";
import { Market, type GuardLimits } from "./lib/market.js";

export const BUYER_LIMITS: GuardLimits = {
  maxPerAction: 20_000n, // largest single premium or bounty
  dailyBudget: 60_000n,
  maxDeadlineBlocks: 12n,
  restrictMiners: true,
  maxExposure: 0n,
};

export const UNDERWRITER_LIMITS: GuardLimits = {
  maxPerAction: 30_000n,
  dailyBudget: 150_000n,
  maxDeadlineBlocks: 20n,
  restrictMiners: true,
  maxExposure: 300_000n, // total payout collateral at risk
};

const MAX = 2n ** 255n;

const dep = loadDeployment();
const owner = new Market(chainForRole("owner"), dep);
const buyer = new Market(chainForRole("buyer"), dep);
const underwriter = new Market(chainForRole("underwriter"), dep);
const miner = new Market(chainForRole("miner"), dep);

async function step(label: string, fn: () => Promise<TxResult>) {
  const r = await fn();
  recordTx(label, r);
  emit("system", "setup", label, { result: r });
}

for (const [agent, limits] of [
  [buyer, BUYER_LIMITS],
  [underwriter, UNDERWRITER_LIMITS],
] as const) {
  const name = agent === buyer ? "buyer" : "underwriter";
  if ((await agent.balance()) < 200_000n) await step(`${name}: tSATS from faucet`, () => agent.faucet(1_000_000n));
  for (const spender of [dep.contracts.InclusionEscrow!.address, dep.contracts.CoverPool!.address]) {
    if ((await agent.allowance(spender)) < 10n ** 30n) await step(`${name}: approve ${spender}`, () => agent.approve(spender, MAX));
  }
  const state = await agent.guardState();
  if (state.owner === "0x0000000000000000000000000000000000000000") {
    await step(`${name}: bind guard owner ${owner.me}`, () => agent.bindOwner(owner.me));
  }
  await step(`owner: set ${name} limits`, () => owner.setLimits(agent.me, limits));
  await step(`owner: allow miner ${miner.me} for ${name}`, () => owner.setMinerAllowed(agent.me, miner.me, true));
}

if ((await miner.agentIdOf(miner.me)) === 0n) {
  await step("miner: register btc-inclusion", () => miner.register("btc-inclusion", `http://127.0.0.1:${cfg.ports.miner}`));
}
if ((await underwriter.agentIdOf(underwriter.me)) === 0n) {
  await step("underwriter: register confirmation-cover", () =>
    underwriter.register("confirmation-cover", `http://127.0.0.1:${cfg.ports.underwriter}`),
  );
}

emit("system", "setup", `agents ready: buyer ${buyer.me}, underwriter ${underwriter.me}, miner ${miner.me}, owner ${owner.me}`);
