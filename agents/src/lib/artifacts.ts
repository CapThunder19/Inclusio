import { readFileSync } from "node:fs";
import path from "node:path";
import type { Abi, Address, Hex } from "viem";
import { cfg } from "../config.js";

export type ContractName =
  | "TestSats"
  | "BtcDifficulty"
  | "BtcRelay"
  | "BtcTxVerifier"
  | "SpendGuard"
  | "AgentRegistry"
  | "EscrowLogic"
  | "InclusionEscrow"
  | "CoverLogic"
  | "CoverSettlement"
  | "CoverPool";

const SOURCES: Record<ContractName, string> = {
  TestSats: "TestSats.sol",
  BtcDifficulty: "bitcoin/BtcDifficulty.sol",
  BtcRelay: "bitcoin/BtcRelay.sol",
  BtcTxVerifier: "bitcoin/BtcTxVerifier.sol",
  SpendGuard: "SpendGuard.sol",
  AgentRegistry: "AgentRegistry.sol",
  EscrowLogic: "EscrowLogic.sol",
  InclusionEscrow: "InclusionEscrow.sol",
  CoverLogic: "CoverLogic.sol",
  CoverSettlement: "CoverSettlement.sol",
  CoverPool: "CoverPool.sol",
};

type LinkReferences = Record<string, Record<string, { start: number; length: number }[]>>;

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
  linkReferences: LinkReferences;
}

const cache = new Map<ContractName, Artifact>();

/** Reads a compiled contract from the Hardhat artifacts (run `npm run compile` in contracts/ first). */
export function artifact(name: ContractName): Artifact {
  const hit = cache.get(name);
  if (hit) return hit;
  const file = path.join(cfg.artifactsDir, SOURCES[name], `${name}.json`);
  const json = JSON.parse(readFileSync(file, "utf8")) as Artifact;
  const a = { abi: json.abi, bytecode: json.bytecode, linkReferences: json.linkReferences ?? {} };
  cache.set(name, a);
  return a;
}

export const abiOf = (name: ContractName) => artifact(name).abi;

/** Libraries a contract must be linked against before it can be deployed. */
export function librariesOf(name: ContractName): string[] {
  return Object.values(artifact(name).linkReferences).flatMap((libs) => Object.keys(libs));
}

/** Replaces library placeholders in the creation bytecode with deployed addresses. */
export function linkedBytecode(name: ContractName, libraries: Record<string, Address>): Hex {
  const a = artifact(name);
  let code = a.bytecode.slice(2);
  for (const libs of Object.values(a.linkReferences)) {
    for (const [lib, refs] of Object.entries(libs)) {
      const address = libraries[lib];
      if (!address) throw new Error(`${name} needs library ${lib}`);
      const hex = address.slice(2).toLowerCase();
      for (const { start, length } of refs) {
        code = code.slice(0, start * 2) + hex + code.slice((start + length) * 2);
      }
    }
  }
  if (code.includes("__$")) throw new Error(`${name}: unlinked library placeholder left`);
  return `0x${code}`;
}
