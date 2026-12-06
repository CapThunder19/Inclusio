// Lists the TAURUS vaults Tachi has registered for the wallet in TAURUS_MNEMONIC,
// and the wallet's off-chain (Tachi ledger) balance. Prints public data only.
//
//   npx tsx src/tools/discover-vaults.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { discoverVaults, getAddressVtxos, importUserWallet, userInternalKeyFromWallet } from "@tachibtc/taurus-vault-core";
import { cfg, ROOT } from "../config.js";

const env = readFileSync(path.join(ROOT, ".env"), "utf8");
const mnemonic = env.match(/^TAURUS_MNEMONIC="?([^"\n]+)"?$/m)![1].trim();

const imported = await importUserWallet({ mnemonic, network: "signet", rpcConfig: { url: `${cfg.tachiRpc}/` }, autoSync: false });
console.log(`wallet receive address: ${imported.receiveAddress}`);
// on-chain wallet balance is skipped (scantxoutset on the shared node is slow)
for (let i = 0; i < 3; i++) {
  const k = userInternalKeyFromWallet(imported.wallet, { index: i });
  const x = Buffer.from(k.xOnly).toString("hex");
  const v = await getAddressVtxos(x, { baseUrl: cfg.tachiRpc }).catch((e: Error) => ({ error: e.message }));
  console.log(`user key #${i} ${k.derivationPath ?? ""} x-only ${x}  vtxos ${JSON.stringify(v).slice(0, 200)}`);
}

const vaults = await discoverVaults({
  network: "signet",
  userWallet: imported.wallet,
  validators: { endpoint: `${cfg.tachiRpc}/tachi_validators` },
  query: { baseUrl: cfg.tachiRpc },
});
console.log(`registered vaults: ${vaults.length}`);
for (const v of vaults) {
  console.log(JSON.stringify({ address: v.vault.p2tr?.address, keyIndex: v.userKeyIndex, verified: v.verified, summary: v.summary }, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2));
}
imported.lock();
