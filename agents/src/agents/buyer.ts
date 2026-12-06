import { getAddress, type Hex } from "viem";
import { reverseHex } from "../../../contracts/scripts/lib/btc.js";
import { clearingRate } from "./miner.js";
import { btc, type BitcoinRpc } from "../bitcoin/rpc.js";
import { emit } from "../lib/events.js";
import type { Market } from "../lib/market.js";
import { paidFetch } from "../lib/x402.js";
import { decide } from "../lib/reasoner.js";
import { z } from "zod";
import type { QuoteResponse } from "./underwriter.js";

const CoverDecision = z.object({
  accept: z.boolean().describe("buy this cover"),
  reason: z.string(),
});

export interface UrgentTx {
  txid: string;
  prevTxid: string; // display order
  prevVout: number;
  vsize: number;
  feeRate: number;
}

/**
 * The buyer agent manages a wallet with a time-critical Bitcoin transaction
 * (an exit, a channel close, a loan repayment). It discovers underwriters in
 * the registry, buys quotes over x402, and buys cover within the limits its
 * owner set on chain.
 */
export class BuyerAgent {
  constructor(
    readonly market: Market,
    readonly rpc: BitcoinRpc = btc,
  ) {}

  /** Broadcasts a low-fee transaction spending one of the buyer's coins. */
  async createUrgentTx(feeRate = 1): Promise<UrgentTx> {
    const wallet = this.rpc.wallet("buyer");
    type Utxo = { txid: string; vout: number; amount: number; confirmations: number };
    let utxos = await wallet.call<Utxo[]>("listunspent", [1]);
    if (!utxos.length) {
      // Demo chain housekeeping: top the buyer up from the miner's wallet and confirm it.
      const miner = this.rpc.wallet("miner");
      for (let i = 0; i < 3; i++) await miner.call("sendtoaddress", [await wallet.call<string>("getnewaddress"), 1]);
      await this.rpc.call("generatetoaddress", [1, await miner.call<string>("getnewaddress")]);
      utxos = await wallet.call<Utxo[]>("listunspent", [1]);
    }
    const coin = utxos.sort((a, b) => b.amount - a.amount)[0];
    if (!coin) throw new Error("buyer wallet has no confirmed coins");
    const to = await this.rpc.wallet("miner").call<string>("getnewaddress");
    const sent = await wallet.call<{ txid: string }>("send", [
      [{ [to]: coin.amount }],
      null,
      "unset",
      feeRate,
      { inputs: [{ txid: coin.txid, vout: coin.vout }], add_inputs: false, subtract_fee_from_outputs: [0] },
    ]);
    const entry = await this.rpc.mempoolEntry(sent.txid);
    const tx: UrgentTx = {
      txid: sent.txid,
      prevTxid: coin.txid,
      prevVout: coin.vout,
      vsize: entry.vsize,
      feeRate: (entry.fees.base * 1e8) / entry.vsize,
    };
    const { rate } = await clearingRate();
    emit("buyer", "tx", `broadcast time-critical tx ${tx.txid.slice(0, 12)}… paying ${tx.feeRate.toFixed(2)} sat/vB`, {
      reason: `the market clears at ${rate.toFixed(1)} sat/vB, so this transaction will sit in the mempool unless someone pays to include it`,
      data: { ...tx },
    });
    return tx;
  }

  /** Lists agents with a capability and their proof-based track record. */
  async discover(capability: string) {
    const ids = await this.market.findByCapability(capability);
    const agents = await Promise.all(ids.map(async (id) => ({ id, ...(await this.market.getAgent(id)) })));
    emit("buyer", "discover", `found ${agents.length} '${capability}' agent(s) in the ERC-8004 registry`, {
      data: { agents: agents.map((a) => ({ id: a.id.toString(), wallet: a.wallet, endpoint: a.endpoint, successes: a.successes, failures: a.failures })) },
    });
    return agents;
  }

  /** Buys a signed quote over x402 and, if the premium is acceptable, buys the cover on chain. */
  async buyCover(tx: UrgentTx, deadlineBlocks: number, payout: bigint, maxPremium: bigint) {
    const [best] = (await this.discover("confirmation-cover")).sort((a, b) => b.successes - b.failures - (a.successes - a.failures));
    if (!best) throw new Error("no underwriters registered");
    const { body, paid } = await paidFetch<QuoteResponse>(
      this.market,
      `${best.endpoint}/quote`,
      {
        method: "POST",
        body: { buyer: this.market.me, txid: tx.txid, prevTxid: tx.prevTxid, prevVout: tx.prevVout, deadlineBlocks, payout: payout.toString() },
      },
      50n,
    );
    emit("buyer", "x402", `paid ${paid?.amount} tSATS over x402 for a signed cover quote`, {
      data: { underwriter: best.wallet },
      tx: paid ? { hash: paid.txHash, url: paid.url, status: 1 } : undefined,
    });

    const q = { ...body.quote, deadlineHeight: BigInt(body.quote.deadlineHeight), premium: BigInt(body.quote.premium), payout: BigInt(body.quote.payout), expiresAt: BigInt(body.quote.expiresAt), nonce: BigInt(body.quote.nonce) };
    if (getAddress(q.buyer) !== getAddress(this.market.me) || q.prevTxid.toLowerCase() !== reverseHex(tx.prevTxid)) {
      throw new Error("quote does not cover our coins");
    }
    const { rate: clearing } = await clearingRate();
    const pct = (Number(q.premium) / Number(q.payout)) * 100;
    const d = await decide(
      "buyer agent: you must get this transaction confirmed before the deadline; missing it costs you the payout amount",
      CoverDecision,
      {
        transaction: { vsize: tx.vsize, feeRate: tx.feeRate, marketClearingRate: clearing },
        deadlineBlocks,
        cover: { premium: q.premium, payout: q.payout, premiumPercentOfPayout: pct.toFixed(1), underwriterPricing: body.reason },
        underwriterTrackRecord: { fulfilled: best.successes, paidOut: best.failures },
        ownerPremiumCeiling: maxPremium,
      },
      () => ({
        value: { accept: q.premium <= maxPremium, reason: "" },
        reason:
          q.premium <= maxPremium
            ? `the premium is ${pct.toFixed(1)}% of the payout and within the ${maxPremium} sat ceiling`
            : `premium ${q.premium} is above the ${maxPremium} sat ceiling`,
      }),
    );
    // The model may decline, but never accept above the owner's ceiling.
    const accept = d.value.accept && q.premium <= maxPremium;
    emit(
      "buyer",
      "decision",
      accept ? `accepting cover: premium ${q.premium} sats for a ${q.payout} sat payout` : `declining cover quote (premium ${q.premium} sats)`,
      { reason: d.reason, data: { decidedBy: d.by } },
    );
    if (!accept) return undefined;
    const r = await this.market.buyCover(q, body.signature as Hex, { allowRevert: true });
    emit("buyer", "cover", `bought confirmation cover on ${tx.prevTxid.slice(0, 12)}…:${tx.prevVout} until block ${q.deadlineHeight}`, { result: r });
    const id = (await this.market.policyCount()) - 1n;
    return { id, quote: q, result: r };
  }

  /** Tries to post a bounty; the guard contract decides whether it is within limits. */
  async postBounty(tx: UrgentTx, deadlineBlocks: number, amount: bigint) {
    const tip = await this.market.tipHeight();
    const r = await this.market.postBounty(reverseHex(tx.prevTxid), tx.prevVout, tip + BigInt(deadlineBlocks), amount, { allowRevert: true });
    emit("buyer", "bounty", `tried to post a ${amount} sat bounty directly`, {
      result: r,
      reason: r.status === 1 ? "within the owner's limits" : "the on-chain guard enforces the owner's limits, the agent cannot override them",
    });
    return r;
  }

  async claimCover(policyId: bigint) {
    const r = await this.market.claimCover(policyId, { allowRevert: true });
    emit("buyer", "claim", `claimed the payout of policy #${policyId}`, { result: r });
    return r;
  }
}
