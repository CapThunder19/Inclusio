// Splits the deployer's Tachi Signet sats across the agent keys in a single
// transaction, so only the deployer has to be funded from outside.
//
//   INCLUSIO_NETWORK=tachi npx tsx src/tools/fund-agents.ts [satsPerAgent]
import { encodeFunctionData, parseAbi, type Address } from "viem";
import { TachiChain } from "../chain/tachi.js";
import { keyFor, NETWORK, type Role } from "../config.js";
import { emit } from "../lib/events.js";

if (NETWORK !== "tachi") throw new Error("fund-agents only applies to INCLUSIO_NETWORK=tachi");

const perAgent = BigInt(process.argv[2] ?? "4000");
const deployer = new TachiChain(keyFor("deployer"), "deployer");
const roles: Role[] = ["owner", "buyer", "underwriter", "miner", "relayer"];
const recipients = roles
  .map((r) => new TachiChain(keyFor(r), r))
  .filter((c) => c.pubKey !== deployer.pubKey)
  .map((c) => ({ role: c.label, pubKey: c.pubKey, amount: perAgent }));

const have = await deployer.balanceSats();
const need = perAgent * BigInt(recipients.length) + 1_000n;
console.log(`deployer ${deployer.pubKey} holds ${have} sats; sending ${perAgent} to each of ${recipients.length} agents`);
if (have < need) throw new Error(`deployer needs at least ${need} sats`);

// A cheap read-only call carries the outputs (any contract works).
const carrier = "0x44569176fb95c275d3f7334327f12c9c795fe850" as Address;
const data = encodeFunctionData({ abi: parseAbi(["function count() view returns (uint256)"]), functionName: "count" });
const r = await deployer.pay(recipients, carrier, data);
emit("system", "fund", `funded ${recipients.map((x) => x.role).join(", ")} with ${perAgent} sats each`, { result: r });
