import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import {
  EVM_CHAIN_ID,
  MAX_GAS_PER_EVM_CALL,
  TachiClient,
  buildCallTx,
  buildDeployTx,
  evmAddressFromPubKey,
  evmTxHash,
  maxGasFeeSats,
  signEVMTx,
  type EVMReceipt,
  type EVMTx,
} from "@tachibtc/tachi-sdk-ts";
import {
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  type Abi,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cfg } from "../config.js";
import { artifact, linkedBytecode, type ContractName } from "../lib/artifacts.js";
import { decodeRevertData } from "../lib/errors.js";
import type { Chain, TxResult, WriteOptions } from "./types.js";

const N = secp256k1.Point.CURVE().n;

/**
 * Tachi signs transactions with BIP-340 Schnorr over an x-only key, which
 * implies the even-Y public key. EIP-712 quotes are signed with ECDSA, so the
 * private key is normalised to its even-Y form: then both schemes resolve to
 * the same EVM address (msg.sender).
 */
export function normaliseKey(privateKey: Hex): { priv: Uint8Array; privHex: Hex; xOnly: Uint8Array } {
  let d = BigInt(privateKey);
  const compressed = secp256k1.getPublicKey(hexBytes(privateKey), true);
  if (compressed[0] === 0x03) d = N - d;
  const privHex = `0x${d.toString(16).padStart(64, "0")}` as Hex;
  const priv = hexBytes(privHex);
  return { priv, privHex, xOnly: schnorr.getPublicKey(priv) };
}

function hexBytes(h: string): Uint8Array {
  return Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));
}

const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Chain client for Tachi (Bitcoin Signet), using the Tachi SDK transaction format. */
export class TachiChain implements Chain {
  readonly name = "tachi";
  readonly address: Address;
  private readonly client = new TachiClient({ baseUrl: cfg.tachiRpc });
  private readonly priv: Uint8Array;
  private readonly pubHex: string;
  private readonly account;
  private readonly pending = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(privateKey: Hex, readonly label: string) {
    const k = normaliseKey(privateKey);
    this.priv = k.priv;
    this.pubHex = toHex(k.xOnly);
    this.account = privateKeyToAccount(k.privHex);
    this.address = getAddress(evmAddressFromPubKey(k.xOnly));
    if (this.account.address !== this.address) throw new Error(`${label}: key normalisation mismatch`);
  }

  /** x-only public key (hex) that owns this agent's VTXOs. */
  get pubKey(): string {
    return this.pubHex;
  }

  async read<T>(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
    const data = encodeFunctionData({ abi, functionName, args });
    const r = await this.client.evmCall({ from: this.address, to, data });
    if (r.status !== 1) throw new Error(`${functionName}: ${decodeRevertData(r.return_data, r.error)}`);
    return decodeFunctionResult({ abi, functionName, data: (r.return_data ?? "0x") as Hex }) as T;
  }

  write(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], opts: WriteOptions = {}) {
    return this.serial(async () => {
      const data = encodeFunctionData({ abi, functionName, args });
      const sim = await this.client.evmCall({ from: this.address, to, data });
      let error: string | undefined;
      let gas = opts.gas;
      if (sim.status !== 1) {
        error = decodeRevertData(sim.return_data, sim.error);
        if (!opts.allowRevert) throw new Error(`${this.label}: ${functionName} would revert: ${error}`);
        gas ??= 300_000n;
      }
      gas ??= this.gasFor(sim.gas_used);
      return this.send((inputs, outputs, nonce) =>
        buildCallTx({ inputs, outputs, pubKey: this.pubHex, nonce, gasLimit: gas!, gasPrice: 1n, to, data }),
      gas, error);
    });
  }

  deploy(name: ContractName, args: readonly unknown[] = [], libraries: Record<string, Address> = {}) {
    return this.serial(async () => {
      const { abi } = artifact(name);
      const initCode = encodeDeployData({ abi, bytecode: linkedBytecode(name, libraries), args });
      const sim = await this.client.evmCall({ from: this.address, data: initCode });
      if (sim.status !== 1) throw new Error(`deploy ${name} would fail: ${decodeRevertData(sim.return_data, sim.error)}`);
      const gas = this.gasFor(sim.gas_used);
      const res = await this.send((inputs, outputs, nonce) =>
        buildDeployTx({ inputs, outputs, pubKey: this.pubHex, nonce, gasLimit: gas, gasPrice: 1n, initCode }),
      gas);
      if (res.status !== 1 || !res.contractAddress) throw new Error(`deploy ${name} failed: ${res.error}`);
      return res as TxResult & { contractAddress: Address };
    });
  }

  signTypedData(def: TypedDataDefinition): Promise<Hex> {
    return this.account.signTypedData(def);
  }

  async receipt(hash: Hex): Promise<TxResult | undefined> {
    try {
      const r = await this.client.getEvmReceipt(hash.replace(/^0x/, ""));
      return {
        hash,
        status: r.status,
        error: r.status === 1 ? undefined : decodeRevertData(r.return_data, r.error),
        gasUsed: BigInt(r.gas_used),
        logs: r.logs.map((l) => ({ address: getAddress(l.address), topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex })),
        contractAddress: r.contract_address ? getAddress(r.contract_address) : undefined,
        url: this.txUrl(hash),
      };
    } catch {
      return undefined;
    }
  }

  async chainId() {
    return Number(EVM_CHAIN_ID);
  }

  txUrl(hash: Hex) {
    return `${cfg.tachiExplorer}/tx/${hash.replace(/^0x/, "")}`;
  }

  /** Spendable sats this agent holds (for gas). */
  async balanceSats(): Promise<bigint> {
    return (await this.spendable()).reduce((s, v) => s + BigInt(v.amount), 0n);
  }

  /**
   * Sends sats (VTXOs) to other Tachi keys. Tachi moves value through the
   * outputs of any transaction, so this piggybacks on a cheap read-only call.
   */
  pay(recipients: { pubKey: string; amount: bigint }[], to: Address, data: Hex) {
    return this.serial(async () => {
      const sim = await this.client.evmCall({ from: this.address, to, data });
      if (sim.status !== 1) throw new Error(`pay: carrier call fails: ${decodeRevertData(sim.return_data, sim.error)}`);
      const gas = this.gasFor(sim.gas_used);
      const extra = recipients.map((r) => ({ owner: r.pubKey, amount: r.amount }));
      return this.send(
        (inputs, outputs, nonce) => buildCallTx({ inputs, outputs, pubKey: this.pubHex, nonce, gasLimit: gas, gasPrice: 1n, to, data }),
        gas,
        undefined,
        extra,
      );
    });
  }

  // -------------------------------------------------------------------

  private gasFor(simulated: number): bigint {
    const g = BigInt(Math.ceil(simulated * 1.25)) + 10_000n;
    return g > MAX_GAS_PER_EVM_CALL ? MAX_GAS_PER_EVM_CALL : g;
  }

  private async spendable() {
    const res = await this.client.getAddressVtxos(this.pubHex);
    return res.vtxos.filter((v) => !v.spent && !v.locked && !this.pending.has(v.id));
  }

  private async send(
    build: (inputs: string[], outputs: { owner: string; amount: bigint }[], nonce: bigint) => EVMTx,
    gasLimit: bigint,
    simError?: string,
    extraOutputs: { owner: string; amount: bigint }[] = [],
  ): Promise<TxResult> {
    const extra = extraOutputs.reduce((s, o) => s + o.amount, 0n);
    const fee = maxGasFeeSats({ gasLimit, gasPrice: 1n }) + extra;
    const coins = (await this.spendable()).sort((a, b) => b.amount - a.amount);
    const inputs: string[] = [];
    let total = 0n;
    for (const c of coins) {
      if (total >= fee) break;
      inputs.push(c.id);
      total += BigInt(c.amount);
    }
    if (total < fee) {
      throw new Error(`${this.label}: needs ${fee} sats for gas, has ${total}. Fund ${this.pubHex} on Tachi Signet.`);
    }
    const outputs = [...extraOutputs, ...(total > fee ? [{ owner: this.pubHex, amount: total - fee }] : [])];
    const nonce = await this.client.getEvmNonce(this.pubHex);
    const signed = await signEVMTx(build(inputs, outputs, nonce), (h) => schnorr.sign(h, this.priv));
    const rawHash = await evmTxHash(signed);

    inputs.forEach((i) => this.pending.add(i));
    try {
      const sent = (await this.client.sendEvmTx(signed)) as { result?: { code?: number; log?: string } };
      if (sent.result?.code !== 0) throw new Error(`${this.label}: broadcast rejected: ${sent.result?.log}`);
      const receipt = await this.waitReceipt(rawHash);
      return {
        hash: `0x${rawHash.replace(/^0x/, "")}` as Hex,
        status: receipt.status,
        error: receipt.status === 1 ? undefined : decodeRevertData(receipt.return_data, simError ?? receipt.error),
        gasUsed: BigInt(receipt.gas_used),
        logs: receipt.logs.map((l) => ({ address: l.address as Address, topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex })),
        contractAddress: receipt.contract_address ? getAddress(receipt.contract_address) : undefined,
        url: this.txUrl(rawHash as Hex),
      };
    } finally {
      inputs.forEach((i) => this.pending.delete(i));
    }
  }

  private async waitReceipt(hash: string, timeoutMs = 180_000): Promise<EVMReceipt> {
    const start = Date.now();
    for (;;) {
      try {
        return await this.client.getEvmReceipt(hash);
      } catch (err) {
        if (!String(err).includes("no evm receipt")) throw err;
        if (Date.now() - start > timeoutMs) throw new Error(`${this.label}: no receipt for ${hash}`);
        await sleep(1500);
      }
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
