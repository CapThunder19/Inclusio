// Spendable Tachi sats for each agent key.
//   INCLUSIO_NETWORK=tachi npx tsx src/tools/balances.ts
import { TachiChain } from "../chain/tachi.js";
import { keyFor, type Role } from "../config.js";

for (const role of ["deployer", "owner", "buyer", "underwriter", "miner", "relayer"] as Role[]) {
  const c = new TachiChain(keyFor(role), role);
  console.log(`${role.padEnd(12)} ${String(await c.balanceSats()).padStart(7)} sats  ${c.pubKey}`);
}
