// Derives the TAURUS wallet's keys from TAURUS_MNEMONIC (BIP84, m/84'/1'/0'/c/i
// on signet, the scheme the Taurus SDK uses for vault user keys), shows which
// of them own sats on Tachi, and with --use <path> stores that key as
// DEPLOYER_PRIVATE_KEY in .env. Private keys are never printed.
//
//   npx tsx src/tools/wallet-keys.ts                 list keys and Tachi balances
//   npx tsx src/tools/wallet-keys.ts --use m/84'/1'/0'/0/0
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { mnemonicToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { TachiChain } from "../chain/tachi.js";
import { cfg, ROOT } from "../config.js";

const envPath = path.join(ROOT, ".env");
let env = readFileSync(envPath, "utf8");
const mnemonic = env.match(/^TAURUS_MNEMONIC="?([^"\n]+)"?$/m)?.[1]?.trim();
if (!mnemonic) throw new Error("TAURUS_MNEMONIC is not set in .env (run src/tools/new-seed.ts)");

const client = new TachiClient({ baseUrl: cfg.tachiRpc });
const keyAt = (p: string): Hex => {
  const pk = mnemonicToAccount(mnemonic, { path: p as `m/44'/60'/${string}` }).getHdKey().privateKey;
  if (!pk) throw new Error(`no private key at ${p}`);
  return `0x${Buffer.from(pk).toString("hex")}`;
};

const use = process.argv.includes("--use") ? process.argv[process.argv.indexOf("--use") + 1] : undefined;
if (use) {
  const chain = new TachiChain(keyAt(use), "deployer");
  const line = `DEPLOYER_PRIVATE_KEY=${keyAt(use)}`;
  env = /^DEPLOYER_PRIVATE_KEY=/m.test(env) ? env.replace(/^DEPLOYER_PRIVATE_KEY=.*$/m, line) : `${env.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, env);
  console.log(`deployer is now ${use}: pubkey ${chain.pubKey}, evm ${chain.address} (key written to .env, not printed)`);
  process.exit(0);
}

console.log("path                 x-only pubkey                                                     spendable sats");
for (const change of [0, 1]) {
  for (let i = 0; i < 5; i++) {
    const p = `m/84'/1'/0'/${change}/${i}`;
    const chain = new TachiChain(keyAt(p), p);
    let sats = "?";
    try {
      const res = await client.getAddressVtxos(chain.pubKey);
      const free = res.vtxos.filter((v) => !v.spent && !v.locked).reduce((s, v) => s + v.amount, 0);
      const locked = res.vtxos.filter((v) => !v.spent && v.locked).reduce((s, v) => s + v.amount, 0);
      sats = `${free}${locked ? ` (+${locked} locked)` : ""}`;
    } catch (err) {
      sats = `error: ${(err as Error).message.slice(0, 40)}`;
    }
    console.log(`${p.padEnd(20)} ${chain.pubKey}  ${sats}`);
  }
}
