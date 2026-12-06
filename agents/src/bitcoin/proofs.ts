import type { Hex } from "viem";
import { merkleProof, reverseHex, stripWitness } from "../../../contracts/scripts/lib/btc.js";
import { btc, type BitcoinRpc } from "./rpc.js";

export interface InclusionProof {
  rawTx: Hex;
  height: bigint;
  txProof: Hex;
  txIndex: bigint;
  rawCoinbase: Hex;
  coinbaseProof: Hex;
}

/** Finds the confirmed transaction spending `prevTxid:prevVout` (display order) and builds its proof. */
export async function proofForSpend(
  blockHash: string,
  spendTxid: string,
  rpc: BitcoinRpc = btc,
): Promise<InclusionProof> {
  const block = await rpc.block(blockHash);
  const txidsLE = block.tx.map((t) => reverseHex(t.txid));
  const index = block.tx.findIndex((t) => t.txid === spendTxid);
  if (index < 0) throw new Error(`tx ${spendTxid} not in block ${blockHash}`);
  return {
    rawTx: stripWitness(block.tx[index].hex),
    height: BigInt(block.height),
    txProof: merkleProof(txidsLE, index),
    txIndex: BigInt(index),
    rawCoinbase: stripWitness(block.tx[0].hex),
    coinbaseProof: merkleProof(txidsLE, 0),
  };
}

/** Looks through blocks `fromHeight..tip` for a transaction spending the outpoint. */
export async function findSpend(
  prevTxidDisplay: string,
  prevVout: number,
  fromHeight: number,
  rpc: BitcoinRpc = btc,
): Promise<{ blockHash: string; txid: string; height: number } | undefined> {
  const tip = await rpc.blockCount();
  for (let h = Math.max(fromHeight, 0); h <= tip; h++) {
    const hash = await rpc.blockHash(h);
    const block = await rpc.block(hash);
    for (const tx of block.tx) {
      if (tx.vin.some((i) => i.txid === prevTxidDisplay && i.vout === prevVout)) {
        return { blockHash: hash, txid: tx.txid, height: h };
      }
    }
  }
  return undefined;
}
