import type { Address, Hex } from "viem";
import {
  bytesToHex,
  encodeVarInt,
  hexToBytes,
  merkleRoot,
  minerTag,
  reverseHex,
  sha256d,
} from "../../../contracts/scripts/lib/btc.js";
import { btc, type BitcoinRpc } from "./rpc.js";

export interface TemplateTx {
  data: string; // full serialization (with witness)
  txid: string; // display order
  hash: string; // wtxid, display order
  fee: number;
  weight: number;
  depends: number[]; // 1-based indices into the template's transactions
}

export interface BlockTemplate {
  version: number;
  previousblockhash: string;
  transactions: TemplateTx[];
  coinbasevalue: number;
  height: number;
  bits: string;
  target: string;
  curtime: number;
  mintime: number;
}

export interface BuiltBlock {
  hex: string;
  hash: string; // display order
  height: number;
  txids: string[]; // display order, coinbase first
  coinbaseLegacy: Hex;
  reward: number;
}

/** Minimal CScriptNum push of a block height (BIP34). */
function heightPush(height: number): Buffer {
  const bytes: number[] = [];
  let n = height;
  while (n > 0) {
    bytes.push(n & 0xff);
    n >>= 8;
  }
  if (bytes.length && bytes[bytes.length - 1] & 0x80) bytes.push(0);
  return Buffer.from([bytes.length, ...bytes]);
}

function push(data: Buffer): Buffer {
  if (data.length > 75) throw new Error("push too large");
  return Buffer.concat([Buffer.from([data.length]), data]);
}

function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

function u64(n: bigint) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}

/** Picks the given template transactions plus everything they depend on, in template order. */
export function withDependencies(template: BlockTemplate, wanted: number[]): number[] {
  const keep = new Set<number>();
  const visit = (i: number) => {
    if (keep.has(i)) return;
    keep.add(i);
    for (const d of template.transactions[i].depends) visit(d - 1);
  };
  wanted.forEach(visit);
  return [...keep].sort((a, b) => a - b);
}

/**
 * Builds a block from a template and a chosen subset of its transactions.
 * The coinbase carries the BIP34 height, the optional "INCL" payout tag for
 * Inclusio bounties, and a segwit witness commitment.
 */
export function buildBlock(
  template: BlockTemplate,
  selected: number[],
  payoutScript: Hex,
  tag?: Address,
  extra = Date.now(),
): BuiltBlock {
  const chosen = withDependencies(template, selected).map((i) => template.transactions[i]);
  const allFees = template.transactions.reduce((s, t) => s + t.fee, 0);
  const reward = template.coinbasevalue - allFees + chosen.reduce((s, t) => s + t.fee, 0);

  // Witness commitment over wtxids (the coinbase's wtxid is defined as zero).
  const wtxids = [bytesToHex(Buffer.alloc(32)), ...chosen.map((t) => reverseHex(t.hash))];
  const witnessRoot = hexToBytes(merkleRoot(wtxids));
  const commitment = sha256d(Buffer.concat([witnessRoot, Buffer.alloc(32)]));
  const commitmentScript = Buffer.concat([Buffer.from("6a24aa21a9ed", "hex"), commitment]);

  const extraBytes = Buffer.alloc(8);
  extraBytes.writeBigUInt64LE(BigInt(extra));
  const scriptSig = Buffer.concat([
    heightPush(template.height),
    tag ? push(minerTag(tag)) : Buffer.alloc(0),
    push(extraBytes),
  ]);

  const payout = hexToBytes(payoutScript);
  const input = Buffer.concat([Buffer.alloc(32), Buffer.from("ffffffff", "hex"), encodeVarInt(scriptSig.length), scriptSig, Buffer.from("ffffffff", "hex")]);
  const outputs = Buffer.concat([
    encodeVarInt(2),
    u64(BigInt(reward)),
    encodeVarInt(payout.length),
    payout,
    u64(0n),
    encodeVarInt(commitmentScript.length),
    commitmentScript,
  ]);
  const version = u32(2);
  const locktime = u32(0);
  const coinbaseLegacy = Buffer.concat([version, encodeVarInt(1), input, outputs, locktime]);
  const coinbaseWitness = Buffer.concat([
    version,
    Buffer.from([0x00, 0x01]),
    encodeVarInt(1),
    input,
    outputs,
    encodeVarInt(1), // one witness item
    encodeVarInt(32),
    Buffer.alloc(32), // witness reserved value
    locktime,
  ]);

  const txidsLE = [bytesToHex(sha256d(coinbaseLegacy)), ...chosen.map((t) => reverseHex(t.txid))];
  const root = hexToBytes(merkleRoot(txidsLE));

  const header = Buffer.alloc(80);
  header.writeUInt32LE(template.version >>> 0, 0);
  hexToBytes(reverseHex(template.previousblockhash)).copy(header, 4);
  root.copy(header, 36);
  header.writeUInt32LE(Math.max(template.curtime, template.mintime), 68);
  header.writeUInt32LE(parseInt(template.bits, 16), 72);
  const target = BigInt(`0x${template.target}`);
  let hash: Buffer | undefined;
  for (let nonce = 0; nonce <= 0xffffffff; nonce++) {
    header.writeUInt32LE(nonce, 76);
    const h = sha256d(header);
    if (BigInt(`0x${Buffer.from(h).reverse().toString("hex")}`) <= target) {
      hash = h;
      break;
    }
  }
  if (!hash) throw new Error("nonce space exhausted");

  const body = Buffer.concat([
    header,
    encodeVarInt(chosen.length + 1),
    coinbaseWitness,
    ...chosen.map((t) => hexToBytes(t.data)),
  ]);
  return {
    hex: body.toString("hex"),
    hash: Buffer.from(hash).reverse().toString("hex"),
    height: template.height,
    txids: txidsLE.map((t) => reverseHex(t).slice(2)),
    coinbaseLegacy: bytesToHex(coinbaseLegacy),
    reward,
  };
}

export async function getTemplate(rpc: BitcoinRpc = btc): Promise<BlockTemplate> {
  return rpc.call<BlockTemplate>("getblocktemplate", [{ rules: ["segwit"] }]);
}

/** Submits a block; throws with Bitcoin Core's reason if it is rejected. */
export async function submitBlock(block: BuiltBlock, rpc: BitcoinRpc = btc): Promise<void> {
  const res = await rpc.call<string | null>("submitblock", [block.hex]);
  if (res !== null) throw new Error(`block rejected: ${res}`);
}
