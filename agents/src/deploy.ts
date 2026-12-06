// Deploys and wires the Inclusio contracts.
//
//   INCLUSIO_NETWORK=local npx tsx src/deploy.ts   (Hardhat node + Bitcoin regtest)
//   INCLUSIO_NETWORK=tachi npx tsx src/deploy.ts   (Tachi Signet)
//
// The relay starts from the current tip of the Bitcoin regtest node.
import type { Address } from "viem";
import { parseHeader } from "../../contracts/scripts/lib/btc.js";
import { btc } from "./bitcoin/rpc.js";
import { chainForRole } from "./chain/index.js";
import { cfg, NETWORK } from "./config.js";
import { abiOf, type ContractName } from "./lib/artifacts.js";
import { saveDeployment, type Deployment } from "./lib/deployments.js";

const REGTEST = 1;
const TACHI_GAS_LIMIT = 1_000_000n;

const deployer = chainForRole("deployer");
console.log(`network: ${NETWORK}  deployer: ${deployer.address}`);

const tipHash = await btc.bestBlockHash();
const tipHeader = await btc.headerHex(tipHash);
const tipHeight = await btc.blockCount();
console.log(`relay checkpoint: regtest block ${tipHeight} (${tipHash})`);

const contracts = {} as Deployment["contracts"];
async function deploy(name: ContractName, args: readonly unknown[], libraries?: Record<string, Address>) {
  const r = await deployer.deploy(name, args, libraries);
  contracts[name] = { address: r.contractAddress, tx: r.hash, url: r.url, gasUsed: r.gasUsed.toString() };
  const warn = r.gasUsed > (TACHI_GAS_LIMIT * 9n) / 10n ? "  <-- near Tachi's 1M gas limit" : "";
  console.log(`  ${name.padEnd(16)} ${r.contractAddress}  gas ${r.gasUsed}${warn}${r.url ? `  ${r.url}` : ""}`);
  return r.contractAddress;
}

const token = await deploy("TestSats", [deployer.address]);
const difficulty = await deploy("BtcDifficulty", []);
const cp = parseHeader(tipHeader);
const relay = await deploy("BtcRelay", [REGTEST, difficulty, cp.hash, cp.merkleRoot, BigInt(tipHeight), cp.time, cp.bits, 1n, 0]);
const verifier = await deploy("BtcTxVerifier", [relay]);
const guard = await deploy("SpendGuard", [deployer.address]);
const registry = await deploy("AgentRegistry", [deployer.address]);
const marketArgs = [token, verifier, guard, registry, cfg.minConfirmations, cfg.claimWindow] as const;
const escrowLogic = await deploy("EscrowLogic", []);
const escrow = await deploy("InclusionEscrow", marketArgs, { EscrowLogic: escrowLogic });
const coverLogic = await deploy("CoverLogic", []);
const coverSettlement = await deploy("CoverSettlement", []);
const pool = await deploy("CoverPool", marketArgs, { CoverLogic: coverLogic, CoverSettlement: coverSettlement });

const txs: Deployment["txs"] = [];
for (const consumer of [escrow, pool]) {
  const a = await deployer.write(guard, abiOf("SpendGuard"), "setConsumer", [consumer, true]);
  const b = await deployer.write(registry, abiOf("AgentRegistry"), "setReporter", [consumer, true]);
  txs.push({ label: `guard.setConsumer(${consumer})`, hash: a.hash, url: a.url, status: a.status });
  txs.push({ label: `registry.setReporter(${consumer})`, hash: b.hash, url: b.url, status: b.status });
}
console.log("  wired guard consumers and registry reporters");

saveDeployment({
  network: NETWORK,
  chainId: await deployer.chainId(),
  deployedAt: new Date().toISOString(),
  deployer: deployer.address,
  relayCheckpoint: { height: tipHeight, hash: tipHash, network: "regtest" },
  contracts,
  txs,
});
console.log(`saved deployments/${NETWORK}.json`);
