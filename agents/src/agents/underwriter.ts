import type { Address, Hex } from "viem";
import { getAddress } from "viem";
import { reverseHex } from "../../../contracts/scripts/lib/btc.js";
import { findSpend, proofForSpend } from "../bitcoin/proofs.js";
import { btc, type BitcoinRpc } from "../bitcoin/rpc.js";
import { cfg } from "../config.js";
import { emit } from "../lib/events.js";
import type { Market, Quote } from "../lib/market.js";
import { paidFetch, x402Server } from "../lib/x402.js";
import { bountyFor, clearingRate } from "./miner.js";

export interface QuoteRequest {
  buyer: Address;
  /** pending transaction the buyer needs confirmed (display order) */
  txid: string;
  /** coins it spends: the covered outpoint (display order) */
  prevTxid: string;
  prevVout: number;
  deadlineBlocks: number;
  payout: string;
}

export interface QuoteResponse {
  quote: Quote;
  signature: Hex;
  reason: string;
  pricing: Record<string, number | string>;
}

/**
 * Sells confirmation cover. Prices each quote from the transaction's fee
 * rate against the live clearing rate: if the transaction is below market,
 * the premium funds a miner bounty the underwriter will post itself if the
 * deadline gets close. Collateral comes back once a Bitcoin proof shows the
 * coins moved in time.
 */
export class UnderwriterAgent {
  private nonce = BigInt(Date.now());
  private escalated = new Set<string>();

  constructor(
    readonly market: Market,
    readonly rpc: BitcoinRpc = btc,
    /** post a bounty when this many blocks (or fewer) remain */
    readonly escalateWithin = 3,
    /** demo switch: an underwriter that never escalates, so the buyer's claim path can be shown */
    readonly passive = false,
  ) {}

  async price(req: QuoteRequest): Promise<QuoteResponse> {
    const payout = BigInt(req.payout);
    if (payout <= 0n) throw new Error("payout must be positive");
    const entry = await this.rpc.mempoolEntry(req.txid);
    const vsize = entry.vsize;
    const feeRate = Math.round((entry.fees.base * 1e8) / vsize * 100) / 100;
    const { rate: clearing } = await clearingRate();
    const tip = await this.market.tipHeight();
    const deadlineHeight = tip + BigInt(req.deadlineBlocks);

    const limits = await this.market.limits();
    const { exposure } = await this.market.guardState();
    if (exposure + payout > limits.maxExposure) {
      throw new Error(`no capacity: exposure ${exposure} + ${payout} exceeds cap ${limits.maxExposure}`);
    }

    // Residual risk after escalation: a bounty large enough for the shortfall
    // almost always lands, so the remaining risk is a missed or reorged block.
    const belowMarket = feeRate < clearing;
    const plannedBounty = belowMarket ? bountyFor(vsize, feeRate, clearing) : 0;
    const residualRisk = belowMarket ? 0.03 : 0.01;
    const margin = 250;
    const premium = BigInt(plannedBounty + Math.ceil(Number(payout) * residualRisk) + margin);

    const quote: Quote = {
      underwriter: this.market.me,
      buyer: getAddress(req.buyer),
      prevTxid: reverseHex(req.prevTxid),
      prevVout: req.prevVout,
      deadlineHeight,
      premium,
      payout,
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + 3600),
      nonce: this.nonce++,
    };
    const signature = await this.market.signQuote(quote);
    const reason = belowMarket
      ? `tx pays ${feeRate} sat/vB, below the ${clearing.toFixed(1)} sat/vB clearing rate. Premium funds a ~${plannedBounty} sat miner bounty if it is still unconfirmed ${this.escalateWithin} blocks before the deadline, plus ${residualRisk * 100}% of the payout for residual risk and a ${margin} sat margin.`
      : `tx already pays ${feeRate} sat/vB (clearing ${clearing.toFixed(1)}); pricing only residual risk.`;
    emit("underwriter", "quote", `quoted cover for ${req.txid.slice(0, 12)}…: premium ${premium}, payout ${payout}, deadline block ${deadlineHeight}`, {
      reason,
      data: { vsize, feeRate, clearing, plannedBounty, premium: premium.toString() },
    });
    return { quote, signature, reason, pricing: { vsize, feeRate, clearing, plannedBounty, residualRisk, margin } };
  }

  serve(port = cfg.ports.underwriter) {
    return x402Server(
      this.market,
      [
        {
          method: "GET",
          path: "/info",
          description: "underwriter info",
          handler: async () => ({ agent: "underwriter", address: this.market.me, capability: "confirmation-cover" }),
        },
        {
          method: "POST",
          path: "/quote",
          price: 25n,
          description: "Signed confirmation-cover quote for a pending Bitcoin transaction",
          handler: async (req) => this.price(req.body as QuoteRequest),
        },
      ],
      port,
    );
  }

  /** Finds a registered miner and buys an inclusion quote over x402. */
  private async minerQuote(vsize: number, feeRate: number) {
    const ids = await this.market.findByCapability("btc-inclusion");
    if (!ids.length) throw new Error("no miners registered");
    // pick the miner with the best proven record
    const agents = await Promise.all(ids.map((id) => this.market.getAgent(id)));
    agents.sort((a, b) => b.successes - b.failures - (a.successes - a.failures));
    const miner = agents[0];
    const res = await paidFetch<{ bounty: number; reason: string }>(
      this.market,
      `${miner.endpoint}/quote?vsize=${vsize}&feeRate=${feeRate}`,
      {},
      20n,
    );
    return { miner, ...res };
  }

  async watchOnce() {
    const tipNode = await this.rpc.blockCount();
    const mine = (await this.market.policies()).filter(
      (p) => p.status === 1 && getAddress(p.underwriter) === getAddress(this.market.me),
    );
    for (const p of mine) {
      const prevDisplay = reverseHex(p.prevTxid).slice(2);
      const spend = await findSpend(prevDisplay, p.prevVout, Number(p.deadlineHeight) - 30, this.rpc);
      if (spend && spend.height <= Number(p.deadlineHeight)) {
        const confs = await this.market.confirmations(BigInt(spend.height));
        if (confs >= cfg.minConfirmations) {
          const proof = await proofForSpend(spend.blockHash, spend.txid, this.rpc);
          const r = await this.market.fulfill(p.id, proof, { allowRevert: true });
          emit("underwriter", "settle", `policy #${p.id} fulfilled: the covered coins moved in block ${spend.height}`, {
            result: r,
            reason: "proof of the spend releases the payout collateral back to the underwriter",
          });
        }
        continue;
      }

      const blocksLeft = Number(p.deadlineHeight) - tipNode;
      if (this.passive || blocksLeft > this.escalateWithin || this.escalated.has(p.id.toString())) continue;

      // Escalate: the tx is still unconfirmed close to the deadline.
      const pending = await this.findPendingSpend(prevDisplay, p.prevVout);
      if (!pending) continue;
      this.escalated.add(p.id.toString());
      try {
        const q = await this.minerQuote(pending.vsize, pending.feeRate);
        emit("underwriter", "decision", `escalating policy #${p.id}: ${blocksLeft} blocks left, posting a ${q.body.bounty} sat bounty`, {
          reason: `cheaper to pay a miner ${q.body.bounty} sats now than risk the ${p.payout} sat payout. Miner quote: ${q.body.reason}`,
          data: { quotePaid: q.paid?.amount.toString(), quoteTx: q.paid?.url ?? q.paid?.txHash },
        });
        const r = await this.market.postBounty(p.prevTxid, p.prevVout, p.deadlineHeight, BigInt(q.body.bounty));
        emit("underwriter", "bounty", `posted bounty on ${prevDisplay.slice(0, 12)}…:${p.prevVout} (deadline block ${p.deadlineHeight})`, { result: r });
      } catch (err) {
        this.escalated.delete(p.id.toString());
        emit("underwriter", "error", `escalation failed: ${(err as Error).message}`);
      }
    }
  }

  /** The buyer's still-unconfirmed transaction spending the covered coins, if it is in the mempool. */
  private async findPendingSpend(prevDisplay: string, vout: number) {
    for (const txid of await this.rpc.rawMempool()) {
      const info = await this.rpc.txInfo(txid);
      if (info.vin.some((i) => i.txid === prevDisplay && i.vout === vout)) {
        const entry = await this.rpc.mempoolEntry(txid);
        return { txid, vsize: entry.vsize, feeRate: (entry.fees.base * 1e8) / entry.vsize };
      }
    }
    return undefined;
  }

  loop(intervalMs = 4000) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        await this.watchOnce();
      } catch (err) {
        emit("underwriter", "error", `watch failed: ${(err as Error).message}`);
      }
      setTimeout(tick, intervalMs);
    };
    void tick();
    return () => (stopped = true);
  }
}
