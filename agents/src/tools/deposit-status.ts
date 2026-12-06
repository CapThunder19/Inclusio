// Asks Tachi whether a signet outpoint has been (or can be) deposited.
//   npx tsx src/tools/deposit-status.ts <txid> <vout>
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { cfg } from "../config.js";

const c = new TachiClient({ baseUrl: cfg.tachiRpc }) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const [txid, vout] = [process.argv[2], Number(process.argv[3] ?? 0)];
for (const [label, fn] of [
  ["deposit status", () => c.getDepositStatus(txid, vout)],
  ["deposit status (outpoint)", () => c.getDepositStatus(`${txid}:${vout}`)],
] as const) {
  try {
    console.log(label, JSON.stringify(await fn(), null, 2));
  } catch (err) {
    console.log(label, "error:", (err as Error).message.slice(0, 200));
  }
}
