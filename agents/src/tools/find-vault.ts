// Finds TAURUS vaults that belong to the keys derived from TAURUS_MNEMONIC.
//   npx tsx src/tools/find-vault.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { mnemonicToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { cfg, ROOT } from "../config.js";

const env = readFileSync(path.join(ROOT, ".env"), "utf8");
const mnemonic = env.match(/^TAURUS_MNEMONIC="?([^"\n]+)"?$/m)![1].trim();
const client = new TachiClient({ baseUrl: cfg.tachiRpc });
for (const change of [0, 1]) {
  for (let i = 0; i < 5; i++) {
    const p = `m/84'/1'/0'/${change}/${i}`;
    const pk = mnemonicToAccount(mnemonic, { path: p as `m/44'/60'/${string}` }).getHdKey().privateKey!;
    const compressed = Buffer.from(secp256k1.getPublicKey(pk, true)).toString("hex");
    for (const key of [compressed, compressed.slice(2)]) {
      try {
        const r = (await client.listVaults(key)) as unknown as { vaults?: unknown[] };
        if (r.vaults?.length) console.log(p, key.length === 66 ? "compressed" : "x-only", JSON.stringify(r.vaults, null, 2).slice(0, 1500));
      } catch (err) {
        if (i === 0 && change === 0) console.log(p, (err as Error).message.slice(0, 160));
      }
    }
  }
}
console.log("done");
