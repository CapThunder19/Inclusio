// Bitcoin serialization helpers shared by tests, scripts and agents.
// Hashes are hex strings in internal (little-endian) byte order unless the
// name says "display".
import { createHash } from "node:crypto";

export type Hex = `0x${string}`;

export const strip0x = (h: string) => (h.startsWith("0x") ? h.slice(2) : h);
export const to0x = (h: string): Hex => `0x${strip0x(h).toLowerCase()}`;
export const hexToBytes = (h: string) => Buffer.from(strip0x(h), "hex");
export const bytesToHex = (b: Uint8Array): Hex => to0x(Buffer.from(b).toString("hex"));

export function reverseHex(h: string): Hex {
  return bytesToHex(Buffer.from(hexToBytes(h)).reverse());
}

export function sha256d(data: Uint8Array): Buffer {
  const first = createHash("sha256").update(data).digest();
  return createHash("sha256").update(first).digest();
}

/** txid / block hash in internal byte order. */
export const hashLE = (rawHex: string): Hex => bytesToHex(sha256d(hexToBytes(rawHex)));

/** txid / block hash as explorers show it. */
export const hashDisplay = (rawHex: string): Hex => reverseHex(hashLE(rawHex));

class Reader {
  off = 0;
  constructor(readonly buf: Buffer) {}
  take(n: number): Buffer {
    if (this.off + n > this.buf.length) throw new Error("tx parse: out of bounds");
    const out = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return out;
  }
  varint(): number {
    const p = this.take(1)[0];
    if (p < 0xfd) return p;
    if (p === 0xfd) return this.take(2).readUInt16LE();
    if (p === 0xfe) return this.take(4).readUInt32LE();
    return Number(this.take(8).readBigUInt64LE());
  }
}

export function encodeVarInt(n: number): Buffer {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return b;
  }
  if (n <= 0xffffffff) {
    const b = Buffer.alloc(5);
    b[0] = 0xfe;
    b.writeUInt32LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = 0xff;
  b.writeBigUInt64LE(BigInt(n), 1);
  return b;
}

export interface ParsedInput {
  prevTxid: Hex; // internal order
  prevVout: number;
  scriptSig: Hex;
  sequence: number;
}

export interface ParsedOutput {
  value: bigint;
  scriptPubKey: Hex;
}

export interface ParsedTx {
  version: number;
  inputs: ParsedInput[];
  outputs: ParsedOutput[];
  locktime: number;
  hasWitness: boolean;
  /** Legacy serialization (witness removed): what the txid commits to. */
  legacyHex: Hex;
}

export function parseTx(rawHex: string): ParsedTx {
  const r = new Reader(hexToBytes(rawHex));
  const version = r.take(4).readUInt32LE();
  let hasWitness = false;
  if (r.buf[r.off] === 0x00 && r.buf[r.off + 1] === 0x01) {
    hasWitness = true;
    r.take(2);
  }
  const inStart = r.off;
  const inputs: ParsedInput[] = [];
  const nIn = r.varint();
  for (let i = 0; i < nIn; i++) {
    const prevTxid = bytesToHex(r.take(32));
    const prevVout = r.take(4).readUInt32LE();
    const scriptSig = bytesToHex(r.take(r.varint()));
    const sequence = r.take(4).readUInt32LE();
    inputs.push({ prevTxid, prevVout, scriptSig, sequence });
  }
  const outputs: ParsedOutput[] = [];
  const nOut = r.varint();
  for (let i = 0; i < nOut; i++) {
    const value = r.take(8).readBigUInt64LE();
    const scriptPubKey = bytesToHex(r.take(r.varint()));
    outputs.push({ value, scriptPubKey });
  }
  const ioEnd = r.off;
  if (hasWitness) {
    for (let i = 0; i < nIn; i++) {
      const items = r.varint();
      for (let j = 0; j < items; j++) r.take(r.varint());
    }
  }
  const locktimeBytes = r.take(4);
  if (r.off !== r.buf.length) throw new Error("tx parse: trailing bytes");

  const legacy = Buffer.concat([r.buf.subarray(0, 4), r.buf.subarray(inStart, ioEnd), locktimeBytes]);
  return { version, inputs, outputs, locktime: locktimeBytes.readUInt32LE(), hasWitness, legacyHex: bytesToHex(legacy) };
}

/** Removes witness data, returning the serialization the txid commits to. */
export const stripWitness = (rawHex: string): Hex => parseTx(rawHex).legacyHex;

/**
 * Builds a merkle inclusion proof for `index` from all txids of a block.
 * Txids in internal order. Returns concatenated siblings, leaf level first.
 */
export function merkleProof(txidsLE: string[], index: number): Hex {
  if (index < 0 || index >= txidsLE.length) throw new Error("merkle: index out of range");
  let level: Buffer[] = txidsLE.map((t) => hexToBytes(t));
  let pos = index;
  const siblings: Buffer[] = [];
  while (level.length > 1) {
    if (level.length % 2 === 1) level.push(level[level.length - 1]);
    siblings.push(level[pos ^ 1]);
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256d(Buffer.concat([level[i], level[i + 1]])));
    level = next;
    pos >>= 1;
  }
  return bytesToHex(Buffer.concat(siblings));
}

export function merkleRoot(txidsLE: string[]): Hex {
  let level: Buffer[] = txidsLE.map((t) => hexToBytes(t));
  if (level.length === 0) throw new Error("merkle: empty");
  while (level.length > 1) {
    if (level.length % 2 === 1) level.push(level[level.length - 1]);
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256d(Buffer.concat([level[i], level[i + 1]])));
    level = next;
  }
  return bytesToHex(level[0]);
}

export interface ParsedHeader {
  hash: Hex; // internal order
  prevHash: Hex;
  merkleRoot: Hex;
  time: number;
  bits: number;
  nonce: number;
}

export function parseHeader(headerHex: string): ParsedHeader {
  const b = hexToBytes(headerHex);
  if (b.length !== 80) throw new Error("header must be 80 bytes");
  return {
    hash: bytesToHex(sha256d(b)),
    prevHash: bytesToHex(b.subarray(4, 36)),
    merkleRoot: bytesToHex(b.subarray(36, 68)),
    time: b.readUInt32LE(68),
    bits: b.readUInt32LE(72),
    nonce: b.readUInt32LE(76),
  };
}

/** "INCL" + 20-byte address, the tag a miner puts in its coinbase scriptSig. */
export function minerTag(address: string): Buffer {
  const addr = hexToBytes(address);
  if (addr.length !== 20) throw new Error("miner tag: address must be 20 bytes");
  return Buffer.concat([Buffer.from("INCL", "ascii"), addr]);
}
