import { bytesToHex, hexToBytes, merkleRoot, minerTag, sha256d, type Hex } from "../../scripts/lib/btc.js";

/** Legacy coinbase tx: BIP34 height push, optional "INCL" miner tag, one OP_TRUE output. */
export function buildCoinbase(height: number, miner?: string, extra = "inclusio"): Hex {
  const heightBytes = Buffer.alloc(4);
  heightBytes.writeUInt32LE(height);
  const script = Buffer.concat([
    Buffer.from([4]),
    heightBytes,
    miner ? minerTag(miner) : Buffer.alloc(0),
    Buffer.from(extra, "ascii"),
  ]);
  return bytesToHex(
    Buffer.concat([
      Buffer.from("01000000", "hex"),
      Buffer.from([1]),
      Buffer.alloc(32),
      Buffer.from("ffffffff", "hex"),
      Buffer.from([script.length]),
      script,
      Buffer.from("ffffffff", "hex"),
      Buffer.from([1]),
      Buffer.from("00f2052a01000000", "hex"),
      Buffer.from([1, 0x51]),
      Buffer.from("00000000", "hex"),
    ]),
  );
}

/** Legacy tx spending `prevTxid:prevVout` (internal order) to one OP_TRUE output. */
export function buildSpend(prevTxid: string, prevVout: number, value = 90_000n, salt = 0): Hex {
  const vout = Buffer.alloc(4);
  vout.writeUInt32LE(prevVout);
  const val = Buffer.alloc(8);
  val.writeBigUInt64LE(value);
  const lock = Buffer.alloc(4);
  lock.writeUInt32LE(salt);
  return bytesToHex(
    Buffer.concat([
      Buffer.from("02000000", "hex"),
      Buffer.from([1]),
      hexToBytes(prevTxid),
      vout,
      Buffer.from([0]),
      Buffer.from("fdffffff", "hex"),
      Buffer.from([1]),
      val,
      Buffer.from([1, 0x51]),
      lock,
    ]),
  );
}

export const REGTEST_BITS = 0x207fffff;
const REGTEST_TARGET = 0x7fffffn << 232n;

export interface MinedHeader {
  header: Hex;
  hash: Hex; // internal order
  merkleRoot: Hex;
}

/** Mines a regtest header (trivial difficulty) on top of `prevHash`. */
export function mineHeader(prevHash: string, merkle: string, time: number, bits = REGTEST_BITS): MinedHeader {
  const buf = Buffer.alloc(80);
  buf.writeUInt32LE(0x20000000, 0);
  hexToBytes(prevHash).copy(buf, 4);
  hexToBytes(merkle).copy(buf, 36);
  buf.writeUInt32LE(time, 68);
  buf.writeUInt32LE(bits, 72);
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    buf.writeUInt32LE(nonce, 76);
    const hash = sha256d(buf);
    const value = BigInt(`0x${Buffer.from(hash).reverse().toString("hex")}`);
    if (value <= REGTEST_TARGET) return { header: bytesToHex(buf), hash: bytesToHex(hash), merkleRoot: bytesToHex(hexToBytes(merkle)) };
  }
  throw new Error("could not mine regtest header");
}

/** Mines a header whose hash does NOT meet the regtest target. */
export function mineInvalidHeader(prevHash: string, merkle: string, time: number): Hex {
  const buf = Buffer.alloc(80);
  buf.writeUInt32LE(0x20000000, 0);
  hexToBytes(prevHash).copy(buf, 4);
  hexToBytes(merkle).copy(buf, 36);
  buf.writeUInt32LE(time, 68);
  buf.writeUInt32LE(REGTEST_BITS, 72);
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    buf.writeUInt32LE(nonce, 76);
    const value = BigInt(`0x${Buffer.from(sha256d(buf)).reverse().toString("hex")}`);
    if (value > REGTEST_TARGET) return bytesToHex(buf);
  }
  throw new Error("unreachable");
}

/** Mines `count` headers in a row; each block commits to the given txids (or a dummy). */
export function mineChain(prevHash: string, count: number, startTime: number, txids?: string[][]): MinedHeader[] {
  const out: MinedHeader[] = [];
  let prev = prevHash;
  for (let i = 0; i < count; i++) {
    const ids = txids?.[i] ?? [bytesToHex(sha256d(Buffer.from(`block-${prevHash}-${i}`)))];
    const h = mineHeader(prev, merkleRoot(ids), startTime + i * 600);
    out.push(h);
    prev = h.hash;
  }
  return out;
}

export const concatHeaders = (headers: { header: Hex }[]): Hex =>
  `0x${headers.map((h) => h.header.slice(2)).join("")}`;
