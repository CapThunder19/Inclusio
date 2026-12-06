import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeDeployData,
  encodeFunctionData,
  http,
  keccak256,
  type Abi,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cfg } from "../config.js";
import { artifact, linkedBytecode, type ContractName } from "../lib/artifacts.js";
import { decodeRevertData, revertDataOf } from "../lib/errors.js";
import type { Chain, TxResult, WriteOptions } from "./types.js";

const hardhat = defineChain({
  id: 31337,
  name: "Hardhat",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [cfg.localRpc] } },
});

/** Chain client for a local Hardhat node. */
export class LocalChain implements Chain {
  readonly name = "local";
  readonly address: Address;
  private readonly account;
  private readonly pub = createPublicClient({ chain: hardhat, transport: http(cfg.localRpc) });
  private readonly wallet;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(privateKey: Hex, readonly label: string) {
    this.account = privateKeyToAccount(privateKey);
    this.address = this.account.address;
    this.wallet = createWalletClient({ account: this.account, chain: hardhat, transport: http(cfg.localRpc) });
  }

  async read<T>(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
    return (await this.pub.readContract({ address: to, abi, functionName, args })) as T;
  }

  write(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], opts: WriteOptions = {}) {
    return this.serial(async () => {
      const data = encodeFunctionData({ abi, functionName, args });
      let error: string | undefined;
      let gas = opts.gas;
      try {
        await this.pub.call({ account: this.account, to, data });
        gas ??= ((await this.pub.estimateGas({ account: this.account, to, data })) * 13n) / 10n;
      } catch (err) {
        error = decodeRevertData(revertDataOf(err), (err as Error).message.split("\n")[0]);
        if (!opts.allowRevert) throw new Error(`${this.label}: ${functionName} would revert: ${error}`);
        gas ??= 500_000n;
      }
      return this.sendRaw({ to, data, gas }, error);
    });
  }

  deploy(name: ContractName, args: readonly unknown[] = [], libraries: Record<string, Address> = {}) {
    return this.serial(async () => {
      const { abi } = artifact(name);
      const data = encodeDeployData({ abi, bytecode: linkedBytecode(name, libraries), args });
      const gas = ((await this.pub.estimateGas({ account: this.account, data })) * 12n) / 10n;
      const res = await this.sendRaw({ data, gas });
      if (res.status !== 1 || !res.contractAddress) throw new Error(`deploy ${name} failed: ${res.error}`);
      return res as TxResult & { contractAddress: Address };
    });
  }

  signTypedData(def: TypedDataDefinition): Promise<Hex> {
    return this.account.signTypedData(def);
  }

  async receipt(hash: Hex): Promise<TxResult | undefined> {
    try {
      const r = await this.pub.getTransactionReceipt({ hash });
      return {
        hash,
        status: r.status === "success" ? 1 : 0,
        gasUsed: r.gasUsed,
        logs: r.logs.map((x) => ({ address: x.address, topics: x.topics, data: x.data })),
        contractAddress: r.contractAddress ?? undefined,
      };
    } catch {
      return undefined;
    }
  }

  async chainId() {
    return this.pub.getChainId();
  }

  txUrl(): string | undefined {
    return undefined;
  }

  /**
   * Signs and sends a transaction. A Hardhat node answers a reverting
   * transaction with an RPC error but still mines it, so the receipt is
   * fetched by hash either way (matching Tachi, where it is simply status 0).
   */
  private async sendRaw(tx: { to?: Address; data: Hex; gas: bigint }, error?: string): Promise<TxResult> {
    const request = await this.wallet.prepareTransactionRequest({ ...tx, account: this.account, chain: hardhat });
    const serialized = await this.wallet.signTransaction(request);
    const hash = keccak256(serialized);
    try {
      await this.pub.sendRawTransaction({ serializedTransaction: serialized });
    } catch (err) {
      error ??= decodeRevertData(revertDataOf(err), "reverted");
    }
    const r = await this.pub.waitForTransactionReceipt({ hash });
    return {
      hash,
      status: r.status === "success" ? 1 : 0,
      error: r.status === "success" ? undefined : (error ?? "reverted"),
      gasUsed: r.gasUsed,
      logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })),
      contractAddress: r.contractAddress ?? undefined,
    };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
