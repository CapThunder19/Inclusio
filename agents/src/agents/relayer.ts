import type { Hex } from "viem";
import { bytesToHex, reverseHex, sha256d } from "../../../contracts/scripts/lib/btc.js";
import { btc, type BitcoinRpc } from "../bitcoin/rpc.js";
import { emit } from "../lib/events.js";
import type { Market } from "../lib/market.js";

/**
 * Keeps the on-chain BtcRelay in step with the Bitcoin node: submits new
 * headers in batches and follows reorgs back to the fork point.
 */
export class RelayerAgent {
  constructor(
    readonly market: Market,
    readonly rpc: BitcoinRpc = btc,
    // ~100k gas per header; 8 keeps a batch under Tachi's 1,000,000 gas limit
    readonly batchSize = 8,
  ) {}

  /** Height of the highest block the relay and the Bitcoin node agree on. */
  private async commonHeight(): Promise<number> {
    let h = Number(await this.market.tipHeight());
    for (;;) {
      const onRelay = await this.market.mainChain(BigInt(h));
      const onNode = reverseHex(await this.rpc.blockHash(h));
      if (onRelay.toLowerCase() === onNode.toLowerCase()) return h;
      if (h === 0) throw new Error("relay and node share no history");
      h--;
    }
  }

  async syncOnce(): Promise<number> {
    const nodeTip = await this.rpc.blockCount();
    const from = (await this.commonHeight()) + 1;
    if (from > nodeTip) return 0;
    let submitted = 0;
    for (let start = from; start <= nodeTip; start += this.batchSize) {
      const end = Math.min(nodeTip, start + this.batchSize - 1);
      const headers: string[] = [];
      for (let h = start; h <= end; h++) headers.push(await this.rpc.headerHex(await this.rpc.blockHash(h)));
      const r = await this.market.submitHeaders(`0x${headers.join("")}`);
      emit("relayer", "headers", `relayed Bitcoin headers ${start}–${end} to Tachi`, { result: r, data: { from: start, to: end } });
      submitted += end - start + 1;
    }
    return submitted;
  }

  /**
   * Submits a header that claims to extend the tip but has no valid
   * proof-of-work. The relay must reject it (recorded on chain).
   */
  async submitFakeHeader() {
    const tipHash = await this.market.tipHash();
    const header = Buffer.alloc(80);
    header.writeUInt32LE(0x20000000, 0);
    Buffer.from(tipHash.slice(2), "hex").copy(header, 4);
    sha256d(Buffer.from("forged block")).copy(header, 36);
    header.writeUInt32LE(Math.floor(Date.now() / 1000), 68);
    header.writeUInt32LE(0x207fffff, 72);
    // pick a nonce whose hash is above the regtest target
    for (let nonce = 0; ; nonce++) {
      header.writeUInt32LE(nonce, 76);
      if (sha256d(header)[31] >= 0x80) break;
    }
    const r = await this.market.submitHeaders(bytesToHex(header) as Hex, { allowRevert: true });
    emit("relayer", "attack", "submitted a forged Bitcoin header without valid proof-of-work", {
      result: r,
      reason: "the relay recomputes the block hash and checks it against the difficulty target",
    });
    return r;
  }

  loop(intervalMs = 3000) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        await this.syncOnce();
      } catch (err) {
        emit("relayer", "error", `sync failed: ${(err as Error).message}`);
      }
      setTimeout(tick, intervalMs);
    };
    void tick();
    return () => (stopped = true);
  }
}
