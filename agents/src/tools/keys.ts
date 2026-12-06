// Creates Tachi keys for the agents and writes them into the repo's .env.
// Existing keys are kept. Only public keys and addresses are printed:
// private keys go straight to .env (which is gitignored) and never to the screen.
//
//   npx tsx src/tools/keys.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey } from "viem/accounts";
import type { Hex } from "viem";
import { TachiChain } from "../chain/tachi.js";
import { ROOT } from "../config.js";

const ROLES = ["DEPLOYER", "OWNER", "BUYER", "UNDERWRITER", "MINER", "RELAYER"] as const;

const envPath = path.join(ROOT, ".env");
let env = existsSync(envPath) ? readFileSync(envPath, "utf8") : readFileSync(path.join(ROOT, ".env.example"), "utf8");

const current = (name: string) => env.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim() ?? "";

console.log("Agent keys for Tachi Signet (fund the deployer, then run fund-agents):\n");
for (const role of ROLES) {
  const name = `${role}_PRIVATE_KEY`;
  let key = current(name);
  let created = false;
  if (!key) {
    key = generatePrivateKey();
    created = true;
    env = new RegExp(`^${name}=`, "m").test(env) ? env.replace(new RegExp(`^${name}=.*$`, "m"), `${name}=${key}`) : `${env.trimEnd()}\n${name}=${key}\n`;
  }
  const chain = new TachiChain((key.startsWith("0x") ? key : `0x${key}`) as Hex, role.toLowerCase());
  console.log(`${role.padEnd(12)} ${created ? "new " : "kept"}  pubkey ${chain.pubKey}  evm ${chain.address}`);
}
writeFileSync(envPath, env);
console.log(`\nwrote ${envPath} (private keys are not printed)`);
