// Verifies real Bitcoin mainnet proof-of-work and a real mainnet transaction
// on the market chain: deploys a mainnet-mode relay from a recent block,
// submits the following real headers, then proves a transaction's inclusion.
//
//   npx tsx src/tools/verify-mainnet.ts
import type { Address, Hex } from "viem";
import { merkleProof, parseHeader, reverseHex, stripWitness } from "../../../contracts/scripts/lib/btc.js";
import { chainForRole } from "../chain/index.js";
import { cfg } from "../config.js";
import { abiOf } from "../lib/artifacts.js";
import { emit } from "../lib/events.js";
import { loadDeployment, recordTx, saveDeployment } from "../lib/deployments.js";

const MAINNET = 0;
const CONFS = 6;

async function get(path: string) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(`${cfg.esplora}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) return res.text();
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`GET ${path} failed`);
}
const header = async (height: number) => `0x${await get(`/block/${await get(`/block-height/${height}`)}/header`)}` as Hex;

const tip = Number(await get("/blocks/tip/height"));
const checkpointHeight = tip - CONFS - 1;
const epochStartHeight = checkpointHeight - (checkpointHeight % 2016);
const epochStart = parseHeader(await header(epochStartHeight)).time;
const cp = parseHeader(await header(checkpointHeight));
emit("system", "mainnet", `checkpoint: Bitcoin mainnet block ${checkpointHeight}, epoch started at block ${epochStartHeight}`);

const deployer = chainForRole("deployer");
const relayer = chainForRole("relayer");
const difficulty = (await deployer.deploy("BtcDifficulty", [])).contractAddress;
const relayRes = await deployer.deploy("BtcRelay", [MAINNET, difficulty, cp.hash, cp.merkleRoot, BigInt(checkpointHeight), cp.time, cp.bits, 1n, epochStart]);
const relay = relayRes.contractAddress;
const verifier = (await deployer.deploy("BtcTxVerifier", [relay])).contractAddress as Address;
emit("system", "mainnet", `deployed a mainnet-rules relay at ${relay}`, { result: relayRes });

// Submit the real headers that follow the checkpoint.
const headers: Hex[] = [];
for (let h = checkpointHeight + 1; h <= checkpointHeight + 1 + CONFS; h++) headers.push(await header(h));
const sub = await relayer.write(relay, abiOf("BtcRelay"), "submitHeaders", [`0x${headers.map((x) => x.slice(2)).join("")}`]);
emit("relayer", "mainnet", `relayed ${headers.length} real mainnet headers (${checkpointHeight + 1}–${checkpointHeight + CONFS + 1}); proof-of-work checked on chain`, { result: sub });

// Prove a real transaction from the first relayed block.
const blockHeight = checkpointHeight + 1;
const blockHash = await get(`/block-height/${blockHeight}`);
const txids = JSON.parse(await get(`/block/${blockHash}/txids`)) as string[];
const index = Math.min(1, txids.length - 1);
const raw = stripWitness(await get(`/tx/${txids[index]}/hex`));
const proof = merkleProof(txids.map((t) => reverseHex(t)), index);
const confirmed = await relayer.read<boolean>(verifier, abiOf("BtcTxVerifier"), "verifyTx", [
  reverseHex(txids[index]),
  BigInt(blockHeight),
  proof,
  BigInt(index),
  BigInt(CONFS),
]);
emit("system", "mainnet", `mainnet tx ${txids[index].slice(0, 16)}… in block ${blockHeight}: ${confirmed ? "verified with" : "NOT verified at"} ${CONFS} confirmations`, {
  reason: `the merkle proof (${(proof.length - 2) / 64} levels, ${txids.length} txs in the block) checks against a header whose proof-of-work the relay verified`,
  data: { txid: txids[index], blockHeight, legacyTxBytes: (raw.length - 2) / 2 },
});

const dep = loadDeployment();
saveDeployment({ ...dep, mainnetRelay: { relay, verifier, checkpointHeight, verifiedTx: txids[index], verified: confirmed } } as typeof dep);
recordTx("relayer: real mainnet headers verified on chain", sub);
