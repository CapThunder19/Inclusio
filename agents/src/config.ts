import { config as loadEnv } from "dotenv";
import { setDefaultResultOrder } from "node:dns";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Some networks need longer than Node's default 250ms per address attempt.
setDefaultAutoSelectFamilyAttemptTimeout(3000);
// Prefer IPv4: on networks with broken IPv6 routes, outbound HTTPS otherwise hangs.
setDefaultResultOrder("ipv4first");

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });

export type NetworkName = "local" | "tachi";

const env = (name: string, fallback?: string) => {
  const v = process.env[name];
  if (v !== undefined && v !== "") return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing env var ${name}`);
};

export const NETWORK = env("INCLUSIO_NETWORK", "local") as NetworkName;

// Hardhat's well-known development keys (accounts 0-4). Local only, never funded on real networks.
const LOCAL_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
] as const;

/** owner = the human who sets spending limits for the buyer and underwriter agents */
export type Role = "deployer" | "buyer" | "owner" | "underwriter" | "miner" | "relayer";
const ROLE_INDEX: Record<Role, number> = { deployer: 0, buyer: 1, owner: 2, underwriter: 3, miner: 4, relayer: 5 };

export function keyFor(role: Role): `0x${string}` {
  const name = `${role.toUpperCase()}_PRIVATE_KEY`;
  if (NETWORK === "local") return LOCAL_KEYS[ROLE_INDEX[role]];
  const k = env(name, role === "owner" ? process.env.DEPLOYER_PRIVATE_KEY : undefined);
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
}

export const cfg = {
  network: NETWORK,
  localRpc: env("LOCAL_RPC_URL", "http://127.0.0.1:8545"),
  tachiRpc: env("TACHI_RPC_URL", "https://rpc-signet.tachibtc.com"),
  tachiExplorer: env("TACHI_EXPLORER_URL", "https://signet.tachibtcscan.com"),
  btcRpc: env("BTC_RPC_URL", "http://127.0.0.1:18443"),
  btcRpcUser: env("BTC_RPC_USER", "inclusio"),
  btcRpcPass: env("BTC_RPC_PASS", "inclusio"),
  esplora: env("ESPLORA_API_URL", "https://blockstream.info/api"),
  minConfirmations: BigInt(env("MIN_CONFIRMATIONS", "2")),
  claimWindow: BigInt(env("CLAIM_WINDOW", "1")),
  ports: {
    underwriter: Number(env("UNDERWRITER_PORT", "4101")),
    miner: Number(env("MINER_PORT", "4102")),
    dashboard: Number(env("DASHBOARD_PORT", "4100")),
  },
  deploymentsDir: path.join(ROOT, "deployments"),
  runsDir: path.join(ROOT, "runs"),
  artifactsDir: path.join(ROOT, "contracts", "artifacts", "contracts"),
};
