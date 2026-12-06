// Rebuilds TAURUS vault addresses from TAURUS_MNEMONIC and reports which
// key index / CSV delay reproduces the given vault address. Read-only.
//
//   npx tsx src/tools/identify-vault.ts <tb1p vault address>
import { readFileSync } from "node:fs";
import path from "node:path";
import { createVault, importUserWallet } from "@tachibtc/taurus-vault-core";
import { cfg, ROOT } from "../config.js";

const target = process.argv[2];
const env = readFileSync(path.join(ROOT, ".env"), "utf8");
const mnemonic = env.match(/^TAURUS_MNEMONIC="?([^"\n]+)"?$/m)![1].trim();
const { wallet, lock } = await importUserWallet({ mnemonic, network: "signet", rpcConfig: { url: `${cfg.tachiRpc}/` }, autoSync: false });

let found = false;
for (const csvBlocks of [144, 1008, 432]) {
  for (let index = 0; index < 5; index++) {
    const v = await createVault({
      network: "signet",
      userWallet: wallet,
      userKeyIndex: index,
      csvBlocks,
      validators: { endpoint: `${cfg.tachiRpc}/tachi_validators` },
    });
    const address = (v.p2tr as unknown as { address: string }).address;
    const match = address === target;
    if (match) found = true;
    console.log(`${match ? "MATCH" : "     "} index ${index} csv ${csvBlocks} ${address}  user x-only ${Buffer.from(v.userKey.xOnly).toString("hex")}`);
    if (match) break;
  }
  if (found) break;
}
if (!found) console.log("no match: the extension may use a different key index, threshold or quorum");
lock();
