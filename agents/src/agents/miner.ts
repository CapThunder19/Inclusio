import type { Hex } from "viem";
import { parseTx } from "../../../contracts/scripts/lib/btc.js";
import { buildBlock, getTemplate, submitBlock, type BlockTemplate } from "../bitcoin/blocks.js";
import { feeSnapshot } from "../bitcoin/feeMarket.js";
import { proofForSpend } from "../bitcoin/proofs.js";
import { btc, type BitcoinRpc } from "../bitcoin/rpc.js";
import { cfg } from "../config.js";
import { emit } from "../lib/events.js";
import type { Bounty, Market } from "../lib/market.js";
import { x402Server } from "../lib/x402.js";

/** Demo floor so the local chain always has a "congested" fee level to price against. */
export const MIN_CLEARING_RATE = Number(process.env.INCLUSIO_MIN_CLEARING_RATE ?? 3);

export async function clearingRate() {
  const fees = await feeSnapshot();
  return { rate: Math.max(fees.nextBlock, MIN_CLEARING_RATE), fees };
}

/** Sats a transaction is short of the clearing fee for its size. */
export const shortfall = (vsize: number, feeRate: number, clearing: number) =>
  Math.max(0, Math.ceil((clearing - feeRate) * vsize));

/** What the miner asks for to include a below-market transaction: shortfall plus a margin. */
export const bountyFor = (vsize: number, feeRate: number, clearing: number) =>
  Math.ceil(shortfall(vsize, feeRate, clearing) * 1.25) + 300;

interface PendingClaim {
  bountyId: bigint;
  txid: string; // display order
  blockHash: string;
  height: number;
}

/**
 * A miner agent. Builds its own blocks from the node's template: includes
 * transactions paying at least the clearing fee rate (live mainnet estimate),
 * and below-market ones only when an open bounty on their coins covers the
 * shortfall. Tags its coinbase with its payout address and claims bounties
 * once the relay shows enough confirmations.
 */
export class MinerAgent {
  private payoutScript?: Hex;
  private pending: PendingClaim[] = [];

  constructor(
    readonly market: Market,
    readonly rpc: BitcoinRpc = btc,
  ) {}

  async init() {
    const wallet = this.rpc.wallet("miner");
    const addr = await wallet.call<string>("getnewaddress");
    const info = await wallet.call<{ scriptPubKey: string }>("getaddressinfo", [addr]);
    this.payoutScript = `0x${info.scriptPubKey}`;
  }

  /** Paid quote endpoint: what bounty would get a transaction of this size and fee rate mined. */
  serve(port = cfg.ports.miner) {
    return x402Server(
      this.market,
      [
        {
          method: "GET",
          path: "/info",
          description: "miner info",
          handler: async () => ({ agent: "miner", address: this.market.me, capability: "btc-inclusion" }),
        },
        {
          method: "GET",
          path: "/quote",
          price: 5n,
          description: "Inclusion quote: bounty needed to mine a below-market transaction",
          handler: async (req) => {
            const url = new URL(req.url ?? "/", "http://x");
            const vsize = Number(url.searchParams.get("vsize"));
            const feeRate = Number(url.searchParams.get("feeRate"));
            if (!(vsize > 0) || !(feeRate >= 0)) throw new Error("vsize and feeRate are required");
            const { rate, fees } = await clearingRate();
            const amount = bountyFor(vsize, feeRate, rate);
            return {
              clearingRate: rate,
              shortfall: shortfall(vsize, feeRate, rate),
              bounty: amount,
              feeSource: fees.source,
              reason: `a ${vsize} vB tx at ${feeRate} sat/vB is ${shortfall(vsize, feeRate, rate)} sats short of the ${rate.toFixed(1)} sat/vB clearing rate; asking that plus 25% and a 300 sat floor`,
            };
          },
        },
      ],
      port,
    );
  }

  private async openBounties(nextHeight: number) {
    const all = await this.market.bounties();
    return all.filter((b) => b.status === 1 && b.deadlineHeight >= BigInt(nextHeight));
  }

  /** Builds, mines and submits one block. Returns the new height. */
  async mineOnce(): Promise<number> {
    if (!this.payoutScript) await this.init();
    const template: BlockTemplate = await getTemplate(this.rpc);
    const { rate: clearing, fees } = await clearingRate();
    const bounties = await this.openBounties(template.height);
    const byOutpoint = new Map<string, Bounty & { id: bigint }>();
    for (const b of bounties) byOutpoint.set(`${b.prevTxid.toLowerCase()}:${b.prevVout}`, b);

    const selected: number[] = [];
    const included: { txid: string; bountyId: bigint }[] = [];
    template.transactions.forEach((t, i) => {
      const vsize = Math.ceil(t.weight / 4);
      const feeRate = t.fee / vsize;
      const inputs = parseTx(t.data).inputs;
      const bounty = inputs.map((x) => byOutpoint.get(`${x.prevTxid.toLowerCase()}:${x.prevVout}`)).find(Boolean);
      if (feeRate >= clearing) {
        selected.push(i);
        return;
      }
      if (bounty) {
        const short = shortfall(vsize, feeRate, clearing);
        if (bounty.amount >= BigInt(short)) {
          selected.push(i);
          included.push({ txid: t.txid, bountyId: bounty.id });
          emit("miner", "decision", `including ${t.txid.slice(0, 12)}… for bounty #${bounty.id}`, {
            reason: `pays ${feeRate.toFixed(2)} sat/vB vs clearing ${clearing.toFixed(1)} sat/vB; bounty of ${bounty.amount} sats covers the ${short} sat shortfall`,
            data: { txid: t.txid, bountyId: bounty.id.toString(), feeRate, clearing, shortfall: short },
          });
        } else {
          emit("miner", "decision", `skipping ${t.txid.slice(0, 12)}…: bounty #${bounty.id} too small`, {
            reason: `bounty of ${bounty.amount} sats does not cover the ${short} sat shortfall`,
          });
        }
        return;
      }
      emit("miner", "decision", `leaving ${t.txid.slice(0, 12)}… in the mempool`, {
        reason: `pays ${feeRate.toFixed(2)} sat/vB, below the ${clearing.toFixed(1)} sat/vB clearing rate (${fees.live ? "live mainnet estimate" : fees.source}) and no bounty on its coins`,
      });
    });

    const block = buildBlock(template, selected, this.payoutScript!, this.market.me);
    await submitBlock(block, this.rpc);
    emit("miner", "block", `mined block ${block.height} with ${block.txids.length - 1} txs, coinbase tagged INCL:${this.market.me}`, {
      data: { height: block.height, hash: block.hash, txs: block.txids.length },
    });
    for (const inc of included) {
      this.pending.push({ bountyId: inc.bountyId, txid: inc.txid, blockHash: block.hash, height: block.height });
    }
    return block.height;
  }

  /** Claims bounties whose blocks now have enough confirmations on the relay. */
  async claimReady() {
    const still: PendingClaim[] = [];
    for (const p of this.pending) {
      const confs = await this.market.confirmations(BigInt(p.height));
      if (confs < cfg.minConfirmations) {
        still.push(p);
        continue;
      }
      const b = await this.market.bounty(p.bountyId);
      if (b.status !== 1) continue;
      const proof = await proofForSpend(p.blockHash, p.txid, this.rpc);
      const r = await this.market.claimBounty(p.bountyId, proof, { allowRevert: true });
      emit("miner", "claim", `claimed bounty #${p.bountyId} with a Bitcoin inclusion proof (block ${p.height}, ${confs} confs)`, {
        result: r,
        reason: "the verifier checks the tx spends the bounty's coins, the merkle proofs, and the INCL tag in the coinbase",
      });
    }
    this.pending = still;
  }

  get pendingClaims() {
    return this.pending.length;
  }

  loop(intervalMs = 6000) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        await this.mineOnce();
        await this.claimReady();
      } catch (err) {
        emit("miner", "error", `mining failed: ${(err as Error).message}`);
      }
      setTimeout(tick, intervalMs);
    };
    void tick();
    return () => (stopped = true);
  }
}

