// Checks the SHA-256 precompile on Tachi Signet with a read-only deploy
// simulation (no key or funds needed), and estimates its gas cost.
//
//   npx tsx scripts/probe-sha256.ts
import { readFile } from "node:fs/promises";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { encodeDeployData, type Abi, type Hex } from "viem";
import { GENESIS_HASH_LE, GENESIS_HEADER } from "./lib/bitcoin-vectors.js";

const RPC_URL = process.env.TACHI_RPC_URL ?? "https://rpc-signet.tachibtc.com";

const artifact = JSON.parse(
  await readFile(new URL("../artifacts/contracts/probes/Sha256Probe.sol/Sha256Probe.json", import.meta.url), "utf8"),
) as { abi: Abi; bytecode: Hex };

const client = new TachiClient({ baseUrl: RPC_URL });

async function simulate(rounds: bigint) {
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: [GENESIS_HEADER, rounds] });
  return client.evmCall({ data });
}

console.log(`Tachi RPC: ${RPC_URL}`);

const one = await simulate(1n);
console.log("rounds=1  ", one);

if (one.status !== 1) {
  console.log("\nRESULT: NO-GO. The simulation failed, so SHA-256 is unavailable or reverted.");
  process.exit(1);
}

const matches = one.return_data?.toLowerCase() === GENESIS_HASH_LE;
console.log(`\ngenesis hash ${matches ? "matches" : "DOES NOT match"} (${one.return_data})`);

const many = await simulate(101n);
console.log("rounds=101", many);

if (many.status === 1) {
  // Each round is two SHA-256 calls (32-80 bytes each).
  const perRound = (many.gas_used - one.gas_used) / 100;
  console.log(`\ngas per double-SHA256 of a header: ~${Math.round(perRound)}`);
  console.log(`headers verifiable in one 1,000,000-gas tx (hashing only): ~${Math.floor(1_000_000 / perRound)}`);
}

console.log(`\nRESULT: ${matches ? "GO. SHA-256 precompile works on Tachi." : "NO-GO. Wrong hash."}`);
