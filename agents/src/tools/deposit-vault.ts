// Registers a funded TAURUS vault deposit on the Tachi ledger (DEPOSIT tx),
// signed by the vault's owner key derived from TAURUS_MNEMONIC.
//
//   npx tsx src/tools/deposit-vault.ts <amountSats> [keyIndex]            validate only
//   npx tsx src/tools/deposit-vault.ts <amountSats> [keyIndex] --submit   broadcast
import { readFileSync } from "node:fs";
import path from "node:path";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import {
  broadcastTachiTx,
  getFeeEstimate,
  buildTachiTxDeposit,
  signTachiTx,
  validateTachiTxOnDaemon,
  vtxoIdFromDeposit,
  waitForVtxoCommit,
} from "@tachibtc/taurus-vault-core";
import { mnemonicToAccount } from "viem/accounts";
import { cfg, ROOT } from "../config.js";

const amount = BigInt(process.argv[2] ?? "0");
const index = Number(process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : 0);
const submit = process.argv.includes("--submit");
if (amount <= 0n) throw new Error("usage: deposit-vault <amountSats> [keyIndex] [--submit]");

const env = readFileSync(path.join(ROOT, ".env"), "utf8");
const mnemonic = env.match(/^TAURUS_MNEMONIC="?([^"\n]+)"?$/m)![1].trim();
const p = `m/84'/1'/0'/0/${index}`;
const priv = mnemonicToAccount(mnemonic, { path: p as `m/44'/60'/${string}` }).getHdKey().privateKey!;
const compressed = Buffer.from(secp256k1.getPublicKey(priv, true));
const xOnly = compressed.subarray(1);
const signer = { publicKey: compressed, signSchnorr: (h: Uint8Array) => Buffer.from(schnorr.sign(h, priv)) };

const est = (await getFeeEstimate({ baseUrl: cfg.tachiRpc })) as unknown as Record<string, unknown>;
console.log(`fee estimate: ${JSON.stringify(est)}`);
const feeSats = BigInt(String(process.env.DEPOSIT_FEE ?? est.min_fee_sats ?? est.minFeeSats ?? est.fee_sats ?? est.feeSats ?? 1000));
const tx = buildTachiTxDeposit({ userXOnly: xOnly, amountSats: amount, nonce: 0n, feeSats });
const signed = await signTachiTx(tx, signer as never);
console.log(`fee ${feeSats} sats`);
console.log(`DEPOSIT ${amount} sats to ${xOnly.toString("hex")} (${p})`);

const check = await validateTachiTxOnDaemon(signed, { baseUrl: cfg.tachiRpc });
console.log(`validate: valid=${check.valid} code=${check.code} log=${check.log ?? ""}`);
if (!submit) process.exit(0);
if (!check.valid) throw new Error("not broadcasting: the daemon rejects this deposit");

const res = await broadcastTachiTx(signed, { url: `${cfg.tachiRpc}/tachi_txBroadcastSync` });
console.log(`broadcast: ${JSON.stringify(res)}`);
const vtxoId = vtxoIdFromDeposit(signed);
await waitForVtxoCommit(vtxoId, { baseUrl: cfg.tachiRpc, overallTimeoutMs: 120_000 });
console.log(`committed vtxo ${vtxoId.toString("hex")}`);
