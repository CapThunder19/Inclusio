// Creates a fresh 12-word seed phrase for the TAURUS wallet and stores it in
// .env as TAURUS_MNEMONIC (kept if already set). The phrase is never printed:
// open .env yourself and type it into the TAURUS extension ("Import a wallet").
//
//   npx tsx src/tools/new-seed.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { english, generateMnemonic } from "viem/accounts";
import { ROOT } from "../config.js";

const envPath = path.join(ROOT, ".env");
let env = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const current = env.match(/^TAURUS_MNEMONIC=(.*)$/m)?.[1]?.trim();

if (current) {
  console.log("TAURUS_MNEMONIC already set in .env (kept).");
} else {
  const phrase = generateMnemonic(english);
  const line = `TAURUS_MNEMONIC="${phrase}"`;
  env = /^TAURUS_MNEMONIC=/m.test(env) ? env.replace(/^TAURUS_MNEMONIC=.*$/m, line) : `${env.trimEnd()}\n\n# Test-only TAURUS wallet seed (signet). Never use it for real funds.\n${line}\n`;
  writeFileSync(envPath, env);
  console.log(`wrote a new 12-word TAURUS_MNEMONIC to ${envPath} (not printed)`);
}
