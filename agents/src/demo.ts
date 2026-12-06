// End-to-end demo of the Inclusio market.
//
//   npx tsx src/demo.ts
//
// Needs: the contracts deployed (src/deploy.ts), agents set up (src/setup.ts),
// a Bitcoin regtest node (bitcoin/regtest.sh start) and, for the local
// network, a Hardhat node.
import { BuyerAgent } from "./agents/buyer.js";
import { clearingRate, MinerAgent } from "./agents/miner.js";
import { RelayerAgent } from "./agents/relayer.js";
import { UnderwriterAgent } from "./agents/underwriter.js";
import { btc } from "./bitcoin/rpc.js";
import { chainForRole } from "./chain/index.js";
import { cfg, NETWORK } from "./config.js";
import { emit } from "./lib/events.js";
import { loadDeployment } from "./lib/deployments.js";
import { Market } from "./lib/market.js";

const BLOCK_PAUSE_MS = Number(process.env.DEMO_BLOCK_PAUSE_MS ?? 1500);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dep = loadDeployment();
const market = (role: Parameters<typeof chainForRole>[0]) => new Market(chainForRole(role), dep);

const relayer = new RelayerAgent(market("relayer"));
const miner = new MinerAgent(market("miner"));
const underwriter = new UnderwriterAgent(market("underwriter"));
const buyer = new BuyerAgent(market("buyer"));

await miner.init();
const servers = [miner.serve(), underwriter.serve()];

async function block() {
  await miner.mineOnce();
  await relayer.syncOnce();
  await miner.claimReady();
  await underwriter.watchOnce();
  await sleep(BLOCK_PAUSE_MS);
}


try {
  emit("system", "start", `Inclusio demo on ${NETWORK} (contracts ${dep.contracts.InclusionEscrow!.address.slice(0, 10)}…)`);
  // Leftover stuck transactions from earlier runs would clutter this one: confirm them first.
  if ((await btc.rawMempool()).length) {
    await btc.call("generatetoaddress", [1, await btc.wallet("miner").call<string>("getnewaddress")]);
  }
  await relayer.syncOnce();
  const { rate, fees } = await clearingRate();
  emit("system", "fees", `blockspace clears at ${rate.toFixed(1)} sat/vB`, {
    reason: fees.live
      ? `live Bitcoin mainnet next-block estimate from ${fees.source} is ${fees.nextBlock} sat/vB (demo floor ${process.env.INCLUSIO_MIN_CLEARING_RATE ?? 3})`
      : `using ${fees.source} fee level`,
  });

  // 1. A time-critical transaction that underpays.
  const tx = await buyer.createUrgentTx(1);
  await block();

  // 2. The buyer insures it: discover an underwriter, buy a quote over x402, buy cover.
  const cover = await buyer.buyCover(tx, 6, 50_000n, 15_000n);

  // 3. The guard rejects an action outside the owner's limits.
  await buyer.postBounty(tx, 6, 25_000n);

  // 4. Blocks pass. The underwriter escalates with a bounty, the miner includes the tx,
  //    claims the bounty with a proof, and the underwriter settles the policy.
  for (let i = 0; i < 12; i++) {
    await block();
    const p = cover ? await underwriter.market.policy(cover.id) : undefined;
    if (p && p.status !== 1 && miner.pendingClaims === 0) break;
  }

  // 5. A forged header is rejected by the relay.
  await relayer.submitFakeHeader();

  // 6. The other outcome: cover from an underwriter that does not escalate,
  //    so the coins do not move and the buyer collects the payout.
  if (process.argv.includes("--claim-path")) {
    const passive = new UnderwriterAgent(market("underwriter"), undefined, 3, true);
    servers.push(passive.serve(cfg.ports.underwriter + 10));
    const tx2 = await buyer.createUrgentTx(1);
    await block();
    const cover2 = await buyer.buyCover(tx2, 3, 20_000n, 15_000n);
    if (cover2) {
      const claimAt = cover2.quote.deadlineHeight + cfg.minConfirmations + cfg.claimWindow;
      while ((await buyer.market.tipHeight()) < claimAt) {
        await miner.mineOnce();
        await relayer.syncOnce();
        await passive.watchOnce();
      }
      await buyer.claimCover(cover2.id);
    }
  }

  // Summary
  const [mb, ub, bb] = await Promise.all([miner.market.balance(), underwriter.market.balance(), buyer.market.balance()]);
  const minerId = await miner.market.agentIdOf(miner.market.me);
  const uwId = await underwriter.market.agentIdOf(underwriter.market.me);
  const [ma, ua] = await Promise.all([miner.market.getAgent(minerId), underwriter.market.getAgent(uwId)]);
  emit("system", "summary", `balances (tSATS): miner ${mb}, underwriter ${ub}, buyer ${bb}`, {
    data: {
      minerReputation: { successes: ma.successes, failures: ma.failures },
      underwriterReputation: { successes: ua.successes, failures: ua.failures },
    },
    reason: `reputation from Bitcoin proofs: miner ${ma.successes} delivered, underwriter ${ua.successes} fulfilled / ${ua.failures} paid out`,
  });
} finally {
  servers.forEach((s) => s.close());
}
