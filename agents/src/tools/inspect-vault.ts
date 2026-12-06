// Looks up a TAURUS vault address on Tachi: vault record, bound VTXOs and owners.
//   npx tsx src/tools/inspect-vault.ts <tb1p vault address>
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { cfg } from "../config.js";

const vault = process.argv[2];
const c = new TachiClient({ baseUrl: cfg.tachiRpc }) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const show = async (label: string, fn: () => Promise<unknown>) => {
  try {
    console.log(`--- ${label}\n${JSON.stringify(await fn(), null, 2).slice(0, 2500)}`);
  } catch (err) {
    console.log(`--- ${label}: ${(err as Error).message.slice(0, 200)}`);
  }
};
await show("locked vtxos", () => c.getLockedVtxos(vault));
await show("search", () => c.search(vault));
await show("address", () => c.getAddress(vault));
