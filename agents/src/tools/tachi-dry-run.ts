// Checks the deployment against live Tachi Signet without spending anything:
// simulates each contract's deploy with evmCall (free, read-only), reports
// gas against Tachi's 1,000,000 per-transaction limit, exercises the Tachi
// client's read path, and estimates the sats needed to deploy and run.
//
//   npx tsx src/tools/tachi-dry-run.ts
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { encodeDeployData, parseAbi, type Address } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { parseHeader } from "../../../contracts/scripts/lib/btc.js";
import { GENESIS_HEADER } from "../../../contracts/scripts/lib/bitcoin-vectors.js";
import { TachiChain } from "../chain/tachi.js";
import { cfg } from "../config.js";
import { artifact, linkedBytecode, type ContractName } from "../lib/artifacts.js";

const client = new TachiClient({ baseUrl: cfg.tachiRpc });
const LIMIT = 1_000_000;
const dummy = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const lib = { EscrowLogic: dummy(0xe1), CoverLogic: dummy(0xc1), CoverSettlement: dummy(0xc2) };
const g = parseHeader(GENESIS_HEADER);

// Constructors of InclusionEscrow and CoverPool call the verifier, which only
// exists after a real deploy, so their gas is taken from the local deployment.
const plan: [ContractName, readonly unknown[]][] = [
  ["TestSats", [dummy(1)]],
  ["BtcDifficulty", []],
  ["BtcRelay", [1, dummy(2), g.hash, g.merkleRoot, 0n, g.time, g.bits, 1n, 0]],
  ["BtcTxVerifier", [dummy(3)]],
  ["SpendGuard", [dummy(1)]],
  ["AgentRegistry", [dummy(1)]],
  ["EscrowLogic", []],
  ["CoverLogic", []],
  ["CoverSettlement", []],
];

console.log(`Tachi RPC ${cfg.tachiRpc}\n`);
let total = 0;
let ok = true;
for (const [name, args] of plan) {
  const data = encodeDeployData({ abi: artifact(name).abi, bytecode: linkedBytecode(name, lib), args });
  const r = await client.evmCall({ from: dummy(0x1234), data });
  const gas = r.gas_used;
  total += gas;
  const fits = r.status === 1 && gas < LIMIT;
  ok &&= fits;
  console.log(`${fits ? "ok  " : "FAIL"} ${name.padEnd(16)} gas ${String(gas).padStart(8)}  (${((gas / LIMIT) * 100).toFixed(0)}% of limit)${r.status === 1 ? "" : `  ${r.error}`}`);
}
// from the local deploy (identical EVM rules)
const marketGas = 832_368 + 726_976;
total += marketGas;
console.log(`     InclusionEscrow + CoverPool  gas ~${marketGas} (measured on the local node)`);

// Read path: an existing contract on Signet, through the Tachi chain client.
const probe = new TachiChain(generatePrivateKey(), "dry-run");
const counter = "0x44569176fb95c275d3f7334327f12c9c795fe850";
const count = await probe.read<bigint>(counter, parseAbi(["function count() view returns (uint256)"]), "count");
console.log(`\nread path ok: Counter at ${counter} has count ${count}`);
console.log(`key handling ok: x-only pubkey ${probe.pubKey.slice(0, 16)}… -> EVM address ${probe.address}`);

// Gas is paid in sats: gasPrice 1 millisat/gas, so 1,000 gas = 1 sat.
const deploySats = Math.ceil(total / 1000);
const setupSats = Math.ceil((30 * 120_000) / 1000);
const demoSats = Math.ceil((40 * 250_000) / 1000);
console.log(`\nestimated sats: deploy ~${deploySats}, setup ~${setupSats}, one demo run ~${demoSats}`);
console.log(`each tx must also hold its full gasLimit in sats as inputs (up to 1,000 sats); unused gas is refunded.`);
console.log(ok ? "\nRESULT: every simulated deploy fits on Tachi." : "\nRESULT: some deploys do not fit.");
