// Prints bytecode sizes and an estimate of deployment gas for each contract.
// Tachi caps every transaction at 1,000,000 gas, so every deploy must fit.
//
//   npx tsx scripts/sizes.ts
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const LIMIT = 1_000_000;
const root = new URL("../artifacts/contracts/", import.meta.url).pathname;

function* artifacts(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) yield* artifacts(p);
    else if (p.endsWith(".json") && !p.endsWith(".dbg.json") && !p.includes("build-info")) yield p;
  }
}

const calldataGas = (hex: string) => {
  let g = 0;
  for (let i = 2; i < hex.length; i += 2) g += hex.slice(i, i + 2) === "00" ? 4 : 16;
  return g;
};

const rows = [];
for (const file of artifacts(root)) {
  if (file.includes(`${path.sep}test${path.sep}`) || file.includes(`${path.sep}probes${path.sep}`)) continue;
  const a = JSON.parse(readFileSync(file, "utf8")) as { contractName?: string; bytecode?: string; deployedBytecode?: string };
  if (!a.bytecode || a.bytecode === "0x") continue;
  const runtime = (a.deployedBytecode!.length - 2) / 2;
  const init = (a.bytecode.length - 2) / 2;
  // 21k base + 32k create + calldata + 200/byte code deposit (constructor execution not included)
  const estimate = 21_000 + 32_000 + calldataGas(a.bytecode) + 200 * runtime;
  rows.push({ name: a.contractName ?? path.basename(file, ".json"), runtime, init, estimate });
}

rows.sort((a, b) => b.estimate - a.estimate);
for (const r of rows) {
  const flag = r.estimate > LIMIT * 0.9 ? "  <-- too close to Tachi's 1M gas limit" : "";
  console.log(`${r.name.padEnd(18)} runtime ${String(r.runtime).padStart(6)} B   init ${String(r.init).padStart(6)} B   ~${r.estimate.toLocaleString()} gas${flag}`);
}
