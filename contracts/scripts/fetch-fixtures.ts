// Downloads real Bitcoin mainnet data used by the contract tests and writes
// test/fixtures/mainnet.json. Re-run only if fixtures need to change.
//
//   npx tsx scripts/fetch-fixtures.ts
import { mkdir, writeFile } from "node:fs/promises";
import { hashLE, merkleProof, parseTx, reverseHex, type Hex } from "./lib/btc.js";

const API = process.env.ESPLORA_API_URL ?? "https://blockstream.info/api";

async function get(path: string): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API}${path}`);
    if (res.ok) return res.text();
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  throw new Error(`GET ${path} failed`);
}
const getJson = async <T>(path: string): Promise<T> => JSON.parse(await get(path)) as T;

interface BlockInfo {
  id: string;
  height: number;
  timestamp: number;
  bits: number;
}

async function block(height: number) {
  const hash = await get(`/block-height/${height}`);
  const [header, info] = await Promise.all([get(`/block/${hash}/header`), getJson<BlockInfo>(`/block/${hash}`)]);
  return { height, hashDisplay: hash, header: `0x${header}` as Hex, time: info.timestamp, bits: info.bits };
}

/** A block plus one transaction (and the coinbase) with merkle proofs. */
async function blockWithTx(height: number, txIndex: number) {
  const b = await block(height);
  const txidsDisplay = await getJson<string[]>(`/block/${b.hashDisplay}/txids`);
  const txidsLE = txidsDisplay.map((t) => reverseHex(t));
  const rawTx = await get(`/tx/${txidsDisplay[txIndex]}/hex`);
  const rawCoinbase = await get(`/tx/${txidsDisplay[0]}/hex`);
  const tx = parseTx(rawTx);
  return {
    ...b,
    txCount: txidsLE.length,
    tx: {
      index: txIndex,
      txidLE: txidsLE[txIndex],
      raw: `0x${rawTx}` as Hex,
      legacy: tx.legacyHex,
      hasWitness: tx.hasWitness,
      firstInput: { prevTxid: tx.inputs[0].prevTxid, prevVout: tx.inputs[0].prevVout },
      proof: merkleProof(txidsLE, txIndex),
    },
    coinbase: {
      txidLE: txidsLE[0],
      legacy: parseTx(rawCoinbase).legacyHex,
      proof: merkleProof(txidsLE, 0),
    },
  };
}

// Classic pre-segwit block (4 transactions).
const legacyBlock = await blockWithTx(100_000, 2);
// Modern block with segwit transactions.
const segwitBlock = await blockWithTx(800_000, 1);

// A run of consecutive headers inside one difficulty epoch, for relay tests.
const chainStart = 100_000;
const chain = [];
for (let h = chainStart; h <= chainStart + 5; h++) chain.push(await block(h));
const epochOf = (h: number) => Math.floor(h / 2016) * 2016;
const chainEpochStart = await block(epochOf(chainStart));

// First difficulty change in Bitcoin's history happened at height 32256.
const retarget = {
  firstOfEpoch: await block(32_256 - 2016),
  lastOfEpoch: await block(32_255),
  next: await block(32_256),
};

for (const b of [legacyBlock, segwitBlock]) {
  if (hashLE(b.tx.legacy) !== b.tx.txidLE) throw new Error(`txid mismatch at ${b.height}`);
}

const fixtures = { source: API, legacyBlock, segwitBlock, chain, chainEpochStart, retarget };
await mkdir(new URL("../test/fixtures/", import.meta.url), { recursive: true });
await writeFile(new URL("../test/fixtures/mainnet.json", import.meta.url), JSON.stringify(fixtures, null, 2) + "\n");
console.log("wrote test/fixtures/mainnet.json");
