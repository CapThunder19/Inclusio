import type { Address, Hex } from "viem";
import type { Chain, TxResult, WriteOptions } from "../chain/types.js";
import { abiOf } from "./artifacts.js";
import type { Deployment } from "./deployments.js";

export interface Bounty {
  buyer: Address;
  prevVout: number;
  deadlineHeight: bigint;
  status: number; // 0 none, 1 open, 2 paid, 3 refunded
  prevTxid: Hex;
  amount: bigint;
  paidTo: Address;
}

export interface Policy {
  underwriter: Address;
  deadlineHeight: bigint;
  status: number; // 0 none, 1 active, 2 fulfilled, 3 claimed
  buyer: Address;
  prevVout: number;
  prevTxid: Hex;
  payout: bigint;
}

export type Quote = {
  underwriter: Address;
  buyer: Address;
  prevTxid: Hex;
  prevVout: number;
  deadlineHeight: bigint;
  premium: bigint;
  payout: bigint;
  expiresAt: bigint;
  nonce: bigint;
};

export const QUOTE_TYPES = {
  Quote: [
    { name: "underwriter", type: "address" },
    { name: "buyer", type: "address" },
    { name: "prevTxid", type: "bytes32" },
    { name: "prevVout", type: "uint32" },
    { name: "deadlineHeight", type: "uint64" },
    { name: "premium", type: "uint128" },
    { name: "payout", type: "uint128" },
    { name: "expiresAt", type: "uint64" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export interface InclusionProof {
  rawTx: Hex;
  height: bigint;
  txProof: Hex;
  txIndex: bigint;
  rawCoinbase: Hex;
  coinbaseProof: Hex;
}

export interface GuardLimits {
  maxPerAction: bigint;
  dailyBudget: bigint;
  maxDeadlineBlocks: bigint;
  restrictMiners: boolean;
  maxExposure: bigint;
}

/** Typed access to the deployed Inclusio contracts for one agent's chain client. */
export class Market {
  readonly addr: Record<"token" | "relay" | "verifier" | "guard" | "registry" | "escrow" | "pool", Address>;

  constructor(readonly chain: Chain, readonly dep: Deployment) {
    const c = dep.contracts;
    this.addr = {
      token: c.TestSats!.address,
      relay: c.BtcRelay!.address,
      verifier: c.BtcTxVerifier!.address,
      guard: c.SpendGuard!.address,
      registry: c.AgentRegistry!.address,
      escrow: c.InclusionEscrow!.address,
      pool: c.CoverPool!.address,
    };
  }

  get me() {
    return this.chain.address;
  }

  // ---- token
  balance = (who: Address = this.me) => this.chain.read<bigint>(this.addr.token, abiOf("TestSats"), "balanceOf", [who]);
  allowance = (spender: Address) =>
    this.chain.read<bigint>(this.addr.token, abiOf("TestSats"), "allowance", [this.me, spender]);
  faucet = (amount: bigint) => this.chain.write(this.addr.token, abiOf("TestSats"), "faucet", [this.me, amount]);
  approve = (spender: Address, amount: bigint) =>
    this.chain.write(this.addr.token, abiOf("TestSats"), "approve", [spender, amount]);
  transfer = (to: Address, amount: bigint) => this.chain.write(this.addr.token, abiOf("TestSats"), "transfer", [to, amount]);

  // ---- relay
  tipHeight = () => this.chain.read<bigint>(this.addr.relay, abiOf("BtcRelay"), "tipHeight");
  tipHash = () => this.chain.read<Hex>(this.addr.relay, abiOf("BtcRelay"), "tip");
  mainChain = (height: bigint) => this.chain.read<Hex>(this.addr.relay, abiOf("BtcRelay"), "mainChain", [height]);
  confirmations = (height: bigint) =>
    this.chain.read<bigint>(this.addr.relay, abiOf("BtcRelay"), "confirmations", [height]);
  submitHeaders = (headers: Hex, opts?: WriteOptions) =>
    this.chain.write(this.addr.relay, abiOf("BtcRelay"), "submitHeaders", [headers], opts);

  // ---- guard
  bindOwner = (owner: Address) => this.chain.write(this.addr.guard, abiOf("SpendGuard"), "bindOwner", [owner]);
  setLimits = (agent: Address, l: GuardLimits) =>
    this.chain.write(this.addr.guard, abiOf("SpendGuard"), "setLimits", [agent, l]);
  setMinerAllowed = (agent: Address, miner: Address, allowed: boolean) =>
    this.chain.write(this.addr.guard, abiOf("SpendGuard"), "setMinerAllowed", [agent, miner, allowed]);
  guardState = async (agent: Address = this.me) => {
    const [owner, day, spentToday, exposure] = await this.chain.read<[Address, bigint, bigint, bigint]>(
      this.addr.guard,
      abiOf("SpendGuard"),
      "state",
      [agent],
    );
    return { owner, day, spentToday, exposure };
  };
  limits = async (agent: Address = this.me): Promise<GuardLimits> => {
    const [maxPerAction, dailyBudget, maxDeadlineBlocks, restrictMiners, maxExposure] = await this.chain.read<
      [bigint, bigint, bigint, boolean, bigint]
    >(this.addr.guard, abiOf("SpendGuard"), "limits", [agent]);
    return { maxPerAction, dailyBudget, maxDeadlineBlocks, restrictMiners, maxExposure };
  };
  remainingToday = (agent: Address = this.me) =>
    this.chain.read<bigint>(this.addr.guard, abiOf("SpendGuard"), "remainingToday", [agent]);

  // ---- registry
  register = (capability: string, endpoint: string) =>
    this.chain.write(this.addr.registry, abiOf("AgentRegistry"), "register", [capability, endpoint]);
  agentIdOf = (who: Address) => this.chain.read<bigint>(this.addr.registry, abiOf("AgentRegistry"), "agentIdOf", [who]);
  findByCapability = (capability: string) =>
    this.chain.read<bigint[]>(this.addr.registry, abiOf("AgentRegistry"), "findByCapability", [capability]);
  getAgent = (id: bigint) =>
    this.chain.read<{
      wallet: Address;
      registeredAt: bigint;
      successes: number;
      failures: number;
      capability: string;
      endpoint: string;
    }>(this.addr.registry, abiOf("AgentRegistry"), "getAgent", [id]);

  // ---- bounties
  bountyCount = () => this.chain.read<bigint>(this.addr.escrow, abiOf("InclusionEscrow"), "bountyCount");
  bounty = (id: bigint) => this.chain.read<Bounty>(this.addr.escrow, abiOf("InclusionEscrow"), "getBounty", [id]);
  postBounty = (prevTxid: Hex, prevVout: number, deadline: bigint, amount: bigint, opts?: WriteOptions) =>
    this.chain.write(this.addr.escrow, abiOf("InclusionEscrow"), "post", [prevTxid, prevVout, deadline, amount], opts);
  claimBounty = (id: bigint, proof: InclusionProof, opts?: WriteOptions) =>
    this.chain.write(this.addr.escrow, abiOf("InclusionEscrow"), "claim", [id, proof], opts);
  refundBounty = (id: bigint, opts?: WriteOptions) =>
    this.chain.write(this.addr.escrow, abiOf("InclusionEscrow"), "refund", [id], opts);

  async bounties(): Promise<(Bounty & { id: bigint })[]> {
    const n = await this.bountyCount();
    const out = [];
    for (let i = 0n; i < n; i++) out.push({ id: i, ...(await this.bounty(i)) });
    return out;
  }

  // ---- cover
  policyCount = () => this.chain.read<bigint>(this.addr.pool, abiOf("CoverPool"), "policyCount");
  policy = (id: bigint) => this.chain.read<Policy>(this.addr.pool, abiOf("CoverPool"), "getPolicy", [id]);
  domainSeparator = () => this.chain.read<Hex>(this.addr.pool, abiOf("CoverPool"), "domainSeparator");
  buyCover = (q: Quote, signature: Hex, opts?: WriteOptions) =>
    this.chain.write(this.addr.pool, abiOf("CoverPool"), "buy", [q, signature], opts);
  fulfill = (id: bigint, p: Pick<InclusionProof, "rawTx" | "height" | "txProof" | "txIndex">, opts?: WriteOptions) =>
    this.chain.write(this.addr.pool, abiOf("CoverPool"), "fulfill", [id, p.rawTx, p.height, p.txProof, p.txIndex], opts);
  claimCover = (id: bigint, opts?: WriteOptions) =>
    this.chain.write(this.addr.pool, abiOf("CoverPool"), "claim", [id], opts);

  async policies(): Promise<(Policy & { id: bigint })[]> {
    const n = await this.policyCount();
    const out = [];
    for (let i = 0n; i < n; i++) out.push({ id: i, ...(await this.policy(i)) });
    return out;
  }

  async signQuote(q: Quote): Promise<Hex> {
    return this.chain.signTypedData({
      domain: { name: "Inclusio CoverPool", version: "1", chainId: await this.chain.chainId(), verifyingContract: this.addr.pool },
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: q,
    });
  }
}

export const ok = (r: TxResult) => r.status === 1;
