import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Address, Hex } from "viem";
import { cfg, NETWORK } from "../config.js";
import type { ContractName } from "./artifacts.js";

export interface DeployedContract {
  address: Address;
  tx: Hex;
  url?: string;
  gasUsed?: string;
}

export interface Deployment {
  network: string;
  chainId: number;
  deployedAt: string;
  deployer: Address;
  relayCheckpoint: { height: number; hash: string; network: "regtest" | "mainnet" };
  contracts: Partial<Record<ContractName, DeployedContract>>;
  /** setup and demo transactions worth linking in the README */
  txs: { label: string; hash: Hex; url?: string; status: number; error?: string }[];
}

const file = () => path.join(cfg.deploymentsDir, `${NETWORK}.json`);

export function loadDeployment(): Deployment {
  if (!existsSync(file())) throw new Error(`no deployment for ${NETWORK}; run the deploy script first`);
  return JSON.parse(readFileSync(file(), "utf8")) as Deployment;
}

export function saveDeployment(d: Deployment) {
  mkdirSync(cfg.deploymentsDir, { recursive: true });
  writeFileSync(file(), JSON.stringify(d, null, 2) + "\n");
}

export function recordTx(label: string, r: { hash: Hex; url?: string; status: number; error?: string }) {
  const d = loadDeployment();
  d.txs.push({ label, hash: r.hash, url: r.url, status: r.status, error: r.error });
  saveDeployment(d);
}
