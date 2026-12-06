import { network } from "hardhat";
import { bytesToHex, hashLE, merkleProof, parseHeader, sha256d, type Hex } from "../../scripts/lib/btc.js";
import { buildCoinbase, concatHeaders, mineChain, mineHeader, type MinedHeader } from "./regtest.js";

export const MIN_CONF = 2n;
export const CLAIM_WINDOW = 1n;
export const REGTEST = 1;

export const BUYER_LIMITS = {
  maxPerAction: 10_000n,
  dailyBudget: 25_000n,
  maxDeadlineBlocks: 20n,
  restrictMiners: true,
  maxExposure: 0n,
} as const;

export const UNDERWRITER_LIMITS = {
  maxPerAction: 50_000n,
  dailyBudget: 100_000n,
  maxDeadlineBlocks: 50n,
  restrictMiners: false,
  maxExposure: 200_000n,
} as const;

/** A fresh market: token, regtest relay, guard, registry, escrow and cover pool, wired together. */
export async function deployMarket() {
  const conn = await network.create();
  const { viem } = conn;
  const [admin, buyer, buyerOwner, miner, rogueMiner, underwriter, underwriterOwner, relayer] =
    await viem.getWalletClients();

  const genesis = mineChain(bytesToHex(Buffer.alloc(32)), 1, 1_700_000_000)[0];

  const token = await viem.deployContract("TestSats", [admin.account.address]);
  const relay = await deployRegtestRelay(viem, genesis.header);
  const verifier = await viem.deployContract("BtcTxVerifier", [relay.address]);
  const guard = await viem.deployContract("SpendGuard", [admin.account.address]);
  const registry = await viem.deployContract("AgentRegistry", [admin.account.address]);
  const common = [token.address, verifier.address, guard.address, registry.address, MIN_CONF, CLAIM_WINDOW] as const;
  const escrowLogic = await viem.deployContract("EscrowLogic");
  const coverLogic = await viem.deployContract("CoverLogic");
  const coverSettlement = await viem.deployContract("CoverSettlement");
  const escrow = await viem.deployContract("InclusionEscrow", [...common], {
    libraries: { EscrowLogic: escrowLogic.address },
  });
  const pool = await viem.deployContract("CoverPool", [...common], {
    libraries: { CoverLogic: coverLogic.address, CoverSettlement: coverSettlement.address },
  });

  for (const c of [escrow.address, pool.address]) {
    await guard.write.setConsumer([c, true]);
    await registry.write.setReporter([c, true]);
  }

  // Buyer: guarded agent controlled by buyerOwner, may only pay `miner`.
  await guard.write.bindOwner([buyerOwner.account.address], { account: buyer.account });
  await guard.write.setLimits([buyer.account.address, BUYER_LIMITS], { account: buyerOwner.account });
  await guard.write.setMinerAllowed([buyer.account.address, miner.account.address, true], {
    account: buyerOwner.account,
  });

  // Underwriter: guarded agent with an exposure cap.
  await guard.write.bindOwner([underwriterOwner.account.address], { account: underwriter.account });
  await guard.write.setLimits([underwriter.account.address, UNDERWRITER_LIMITS], {
    account: underwriterOwner.account,
  });

  for (const w of [buyer, underwriter]) {
    await token.write.faucet([w.account.address, 1_000_000n]);
    await token.write.approve([escrow.address, 2n ** 255n], { account: w.account });
    await token.write.approve([pool.address, 2n ** 255n], { account: w.account });
  }

  await registry.write.register(["btc-inclusion", "http://miner.local"], { account: miner.account });
  await registry.write.register(["confirmation-cover", "http://underwriter.local"], {
    account: underwriter.account,
  });

  // Bitcoin side: a chain we extend block by block.
  const chain: MinedHeader[] = [genesis];
  let time = 1_700_000_600;

  /** Mines one block containing `txs` (after a coinbase tagged for `tag`), submits it, returns proof data. */
  async function mineBlock(txs: Hex[] = [], tag?: `0x${string}`) {
    const height = chain.length;
    const coinbase = buildCoinbase(height, tag);
    const txids = [hashLE(coinbase), ...txs.map((t) => hashLE(t))];
    const header = mineHeader(chain[chain.length - 1].hash, merkleRootOf(txids), time);
    time += 600;
    chain.push(header);
    await relay.write.submitHeaders([header.header], { account: relayer.account });
    return {
      height: BigInt(height),
      coinbase,
      coinbaseProof: merkleProof(txids, 0),
      txProofs: txs.map((_, i) => merkleProof(txids, i + 1)),
    };
  }

  /** Mines `n` empty blocks (confirmations). */
  async function mineEmpty(n: number) {
    const headers = [];
    for (let i = 0; i < n; i++) {
      const height = chain.length;
      const coinbase = buildCoinbase(height);
      const header = mineHeader(chain[chain.length - 1].hash, hashLE(coinbase), time);
      time += 600;
      chain.push(header);
      headers.push(header);
    }
    if (headers.length) await relay.write.submitHeaders([concatHeaders(headers)], { account: relayer.account });
  }

  return {
    viem,
    conn,
    wallets: { admin, buyer, buyerOwner, miner, rogueMiner, underwriter, underwriterOwner, relayer },
    token,
    relay,
    verifier,
    escrowLogic,
    coverLogic,
    coverSettlement,
    guard,
    registry,
    escrow,
    pool,
    mineBlock,
    mineEmpty,
  };
}

/** Regtest relay whose checkpoint is `header` at height 0. */
export async function deployRegtestRelay(viem: Awaited<ReturnType<typeof network.create>>["viem"], header: Hex) {
  const difficulty = await viem.deployContract("BtcDifficulty");
  const h = parseHeader(header);
  return viem.deployContract("BtcRelay", [REGTEST, difficulty.address, h.hash, h.merkleRoot, 0n, h.time, h.bits, 1n, 0]);
}

function merkleRootOf(txids: Hex[]): Hex {
  let level = txids.map((t) => Buffer.from(t.slice(2), "hex"));
  while (level.length > 1) {
    if (level.length % 2) level.push(level[level.length - 1]);
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256d(Buffer.concat([level[i], level[i + 1]])));
    level = next;
  }
  return bytesToHex(level[0]);
}

/** A fake outpoint the buyer "owns" on Bitcoin. */
export const outpoint = (label: string) => ({
  txid: bytesToHex(sha256d(Buffer.from(`utxo-${label}`))),
  vout: 0,
});
