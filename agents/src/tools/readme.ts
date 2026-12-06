// Writes the deployed contract addresses and recorded transactions (with
// explorer links) into the README between the deployments markers.
//
//   INCLUSIO_NETWORK=tachi npx tsx src/tools/readme.ts
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { loadDeployment } from "../lib/deployments.js";

const dep = loadDeployment() as ReturnType<typeof loadDeployment> & {
  mainnetRelay?: { relay: string; verifier: string; checkpointHeight: number; verifiedTx: string; verified: boolean };
};
const link = (text: string, url?: string) => (url ? `[${text}](${url})` : `\`${text}\``);
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

const lines: string[] = [];
lines.push(`Network: **${dep.network}** (chain id ${dep.chainId}), deployed ${dep.deployedAt.slice(0, 10)}.`, "");
lines.push("| Contract | Address | Deploy tx | Gas |", "|---|---|---|---|");
for (const [name, c] of Object.entries(dep.contracts)) {
  if (!c) continue;
  const addrUrl = c.url ? c.url.replace(/\/tx\/.*/, `/address/${c.address}`) : undefined;
  lines.push(`| ${name} | ${link(c.address, addrUrl)} | ${link(short(c.tx), c.url)} | ${c.gasUsed ? Number(c.gasUsed).toLocaleString("en-US") : ""} |`);
}

lines.push("", "Key transactions (rejections are on-chain safeguards doing their job):", "", "| Step | Result | Tx |", "|---|---|---|");
for (const t of dep.txs) {
  if (t.label.startsWith("guard.") || t.label.startsWith("registry.")) continue;
  const result = t.status === 1 ? "✅ success" : `❌ rejected: \`${t.error ?? "reverted"}\``;
  lines.push(`| ${t.label} | ${result} | ${link(short(t.hash), t.url)} |`);
}

if (dep.mainnetRelay) {
  const m = dep.mainnetRelay;
  lines.push(
    "",
    `Mainnet check: relay \`${m.relay}\` started at Bitcoin block ${m.checkpointHeight}; real mainnet tx \`${m.verifiedTx}\` ${m.verified ? "verified" : "not verified"} at 6 confirmations.`,
  );
}

const readmePath = path.join(ROOT, "README.md");
const readme = readFileSync(readmePath, "utf8");
const start = "<!-- deployments:start -->";
const end = "<!-- deployments:end -->";
const a = readme.indexOf(start);
const b = readme.indexOf(end);
if (a < 0 || b < 0) throw new Error("README markers not found");
writeFileSync(readmePath, `${readme.slice(0, a + start.length)}\n${lines.join("\n")}\n${readme.slice(b)}`);
console.log(`README updated with ${Object.keys(dep.contracts).length} contracts and ${dep.txs.length} transactions`);
