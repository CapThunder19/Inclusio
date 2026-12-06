import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deployMarket, outpoint } from "./helpers/market.js";
import { buildSpend } from "./helpers/regtest.js";

const QUOTE_TYPES = {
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

describe("CoverPool", async () => {
  const m = await deployMarket();
  const { pool, token, guard, registry, relay, viem } = m;
  const { buyer, underwriter, relayer } = m.wallets;
  const publicClient = await viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  let nonce = 0n;

  async function quote(label: string, overrides: Partial<Record<string, bigint | number | `0x${string}`>> = {}) {
    const op = outpoint(label);
    const tip = await relay.read.tipHeight();
    const block = await publicClient.getBlock();
    const q = {
      underwriter: underwriter.account.address,
      buyer: buyer.account.address,
      prevTxid: op.txid,
      prevVout: op.vout,
      deadlineHeight: tip + 5n,
      premium: 1_000n,
      payout: 50_000n,
      expiresAt: block.timestamp + 600n,
      nonce: nonce++,
      ...overrides,
    } as const;
    const signature = await underwriter.signTypedData({
      domain: { name: "Inclusio CoverPool", version: "1", chainId, verifyingContract: pool.address },
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: q,
    });
    return { q, signature, op };
  }

  it("matches the contract's EIP-712 digest", async () => {
    const { q } = await quote("digest");
    const { hashTypedData } = await import("viem");
    const local = hashTypedData({
      domain: { name: "Inclusio CoverPool", version: "1", chainId, verifyingContract: pool.address },
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: q,
    });
    assert.equal(await pool.read.hashQuote([q]), local);
  });

  it("sells cover: premium to the underwriter, payout collateral locked", async () => {
    const { q, signature } = await quote("buy-ok");
    const uwBefore = await token.read.balanceOf([underwriter.account.address]);
    await viem.assertions.emit(pool.write.buy([q, signature], { account: buyer.account }), pool, "PolicyBought");
    assert.equal(await token.read.balanceOf([underwriter.account.address]), uwBefore + q.premium - q.payout);
    assert.equal(await token.read.balanceOf([pool.address]), q.payout);
    assert.equal((await guard.read.state([underwriter.account.address]))[3], q.payout);
  });

  it("rejects a quote signed by someone else", async () => {
    const { q } = await quote("forged");
    const forged = await buyer.signTypedData({
      domain: { name: "Inclusio CoverPool", version: "1", chainId, verifyingContract: pool.address },
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: q,
    });
    await viem.assertions.revertWithCustomError(pool.write.buy([q, forged], { account: buyer.account }), m.coverLogic, "BadSignature");
  });

  it("rejects a reused quote nonce", async () => {
    const { q, signature } = await quote("reuse");
    await pool.write.buy([q, signature], { account: buyer.account });
    await viem.assertions.revertWithCustomError(pool.write.buy([q, signature], { account: buyer.account }), m.coverLogic, "NonceUsed");
  });

  it("rejects an expired quote", async () => {
    const { q, signature } = await quote("expired", { expiresAt: 1n });
    await viem.assertions.revertWithCustomError(pool.write.buy([q, signature], { account: buyer.account }), m.coverLogic, "QuoteExpired");
  });

  it("rejects a buyer that is not named in the quote", async () => {
    const { q, signature } = await quote("not-buyer");
    await viem.assertions.revertWithCustomError(pool.write.buy([q, signature], { account: relayer.account }), m.coverLogic, "NotBuyer");
  });

  it("rejects cover beyond the underwriter's exposure cap", async () => {
    // cap is 200,000; 100,000 is already locked by the two policies above
    const { q, signature } = await quote("over-exposure", { payout: 150_000n, premium: 2_000n });
    await viem.assertions.revertWithCustomError(pool.write.buy([q, signature], { account: buyer.account }), guard, "OverExposure");
  });

  describe("settlement by Bitcoin proof", async () => {
    const f = await deployMarket();
    const fPublic = await f.viem.getPublicClient();
    const fChain = await fPublic.getChainId();
    let n = 0n;

    async function buyCover(label: string, blocksAhead = 4n) {
      const op = outpoint(label);
      const tip = await f.relay.read.tipHeight();
      const block = await fPublic.getBlock();
      const q = {
        underwriter: f.wallets.underwriter.account.address,
        buyer: f.wallets.buyer.account.address,
        prevTxid: op.txid,
        prevVout: op.vout,
        deadlineHeight: tip + blocksAhead,
        premium: 1_000n,
        payout: 40_000n,
        expiresAt: block.timestamp + 600n,
        nonce: n++,
      } as const;
      const sig = await f.wallets.underwriter.signTypedData({
        domain: { name: "Inclusio CoverPool", version: "1", chainId: fChain, verifyingContract: f.pool.address },
        types: QUOTE_TYPES,
        primaryType: "Quote",
        message: q,
      });
      const id = await f.pool.read.policyCount();
      await f.pool.write.buy([q, sig], { account: f.wallets.buyer.account });
      return { id, op, q };
    }

    it("is fulfilled when any confirmed transaction spends the covered coins", async () => {
      const { id, op, q } = await buyCover("fulfil");
      // A replacement transaction (different outputs) still counts: the coins moved.
      const replacement = buildSpend(op.txid, op.vout, 70_000n, 7);
      const block = await f.mineBlock([replacement]);
      await f.mineEmpty(1);

      const uwBefore = await f.token.read.balanceOf([f.wallets.underwriter.account.address]);
      await f.viem.assertions.emit(
        f.pool.write.fulfill([id, replacement, block.height, block.txProofs[0], 1n], { account: f.wallets.relayer.account }),
        f.pool,
        "PolicyFulfilled",
      );
      assert.equal(await f.token.read.balanceOf([f.wallets.underwriter.account.address]), uwBefore + q.payout);
      const uwId = await f.registry.read.agentIdOf([f.wallets.underwriter.account.address]);
      assert.equal((await f.registry.read.getAgent([uwId])).successes, 1);

      await f.viem.assertions.revertWithCustomError(f.pool.write.claim([id]), f.coverSettlement, "NotActive");
    });

    it("pays the buyer when the coins did not move in time", async () => {
      const { id, q } = await buyCover("claim");
      await f.viem.assertions.revertWithCustomError(f.pool.write.claim([id]), f.coverSettlement, "TooEarlyToClaim");

      // deadline + minConfirmations (2) + claimWindow (1)
      const tip = await f.relay.read.tipHeight();
      await f.mineEmpty(Number(q.deadlineHeight + 3n - tip));

      const before = await f.token.read.balanceOf([f.wallets.buyer.account.address]);
      await f.viem.assertions.emit(f.pool.write.claim([id]), f.pool, "PolicyClaimed");
      assert.equal(await f.token.read.balanceOf([f.wallets.buyer.account.address]), before + q.payout);
      const uwId = await f.registry.read.agentIdOf([f.wallets.underwriter.account.address]);
      assert.equal((await f.registry.read.getAgent([uwId])).failures, 1);
      assert.equal((await f.guard.read.state([f.wallets.underwriter.account.address]))[3], 0n);
    });

    it("rejects a spend proof for different coins", async () => {
      const { id } = await buyCover("other-coins");
      const other = outpoint("not-covered");
      const spend = buildSpend(other.txid, other.vout);
      const block = await f.mineBlock([spend]);
      await f.mineEmpty(1);
      await f.viem.assertions.revertWithCustomError(
        f.pool.write.fulfill([id, spend, block.height, block.txProofs[0], 1n]),
        f.verifier,
        "WrongTransaction",
      );
    });
  });

  it("keeps registry reporters limited to market contracts", async () => {
    await viem.assertions.revertWithCustomError(
      registry.write.recordOutcome([underwriter.account.address, true], { account: relayer.account }),
      registry,
      "NotReporter",
    );
  });
});
