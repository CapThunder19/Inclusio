// Checks a signet address's unspent coins through the Tachi RPC's Bitcoin proxy.
//   npx tsx src/tools/check-address.ts <tb1...>
import { cfg } from "../config.js";

const address = process.argv[2];
if (!address) throw new Error("usage: check-address <signet address>");
const call = async (method: string, params: unknown[]) => {
  const res = await fetch(`${cfg.tachiRpc}/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "1.0", id: 1, method, params }),
  });
  return res.json() as Promise<{ result?: any; error?: any }>;
};
const tip = await call("getblockcount", []);
console.log("signet tip:", tip.result ?? tip.error);
const scan = await call("scantxoutset", ["start", [`addr(${address})`]]);
if (scan.error) console.log("scantxoutset error:", JSON.stringify(scan.error));
else {
  const s = scan.result;
  console.log(`confirmed unspent: ${Math.round((s.total_amount ?? 0) * 1e8)} sats in ${s.unspents?.length ?? 0} output(s)`);
  for (const u of s.unspents ?? []) console.log(`  ${u.txid}:${u.vout}  ${Math.round(u.amount * 1e8)} sats  height ${u.height}`);
}
