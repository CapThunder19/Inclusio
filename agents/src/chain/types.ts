import type { Abi, Address, Hex, Log, TypedDataDefinition } from "viem";
import type { ContractName } from "../lib/artifacts.js";

export type RawLog = Pick<Log, "address" | "topics" | "data">;

export interface TxResult {
  hash: Hex;
  /** 1 = success, 0 = reverted (still recorded on chain) */
  status: 0 | 1;
  /** revert reason, when status is 0 */
  error?: string;
  gasUsed: bigint;
  logs: RawLog[];
  contractAddress?: Address;
  /** explorer link, when the network has one */
  url?: string;
}

export interface WriteOptions {
  /** Send even if simulation reverts, so the rejection is recorded on chain. */
  allowRevert?: boolean;
  /** Gas limit override. */
  gas?: bigint;
}

/**
 * What the agents need from a chain. Implemented for a local Hardhat node
 * (standard JSON-RPC) and for Tachi (its own transaction format). Market
 * state is read through contract views, so no log indexing is required.
 */
export interface Chain {
  readonly name: string;
  readonly label: string;
  readonly address: Address;
  read<T = unknown>(to: Address, abi: Abi, functionName: string, args?: readonly unknown[]): Promise<T>;
  write(to: Address, abi: Abi, functionName: string, args?: readonly unknown[], opts?: WriteOptions): Promise<TxResult>;
  deploy(
    name: ContractName,
    args?: readonly unknown[],
    libraries?: Record<string, Address>,
  ): Promise<TxResult & { contractAddress: Address }>;
  signTypedData(def: TypedDataDefinition): Promise<Hex>;
  /** Receipt of an applied transaction, or undefined if unknown / not yet mined. */
  receipt(hash: Hex): Promise<TxResult | undefined>;
  chainId(): Promise<number>;
  txUrl(hash: Hex): string | undefined;
}
