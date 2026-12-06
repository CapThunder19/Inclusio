import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAddress } from "viem";
import { deployMarket, outpoint } from "./helpers/market.js";
import { buildSpend } from "./helpers/regtest.js";

describe("InclusionEscrow", async () => {
  const m = await deployMarket();
  const { escrow, guard, token, relay, viem } = m;
  const { buyer } = m.wallets;

  async function postBounty(label: string, amount = 5_000n, blocksAhead = 10n) {
    const op = outpoint(label);
    const tip = await relay.read.tipHeight();
    const id = await escrow.read.bountyCount();
    await escrow.write.post([op.txid, op.vout, tip + blocksAhead, amount], { account: buyer.account });
    return { id, op, deadline: tip + blocksAhead };
  }

  describe("posting (guarded)", () => {
    it("locks funds for a bounty within the buyer's limits", async () => {
      const before = await token.read.balanceOf([escrow.address]);
      const { id } = await postBounty("post-ok");
      assert.equal(await token.read.balanceOf([escrow.address]), before + 5_000n);
      const b = await escrow.read.getBounty([id]);
      assert.equal(b.buyer, getAddress(buyer.account.address));
      assert.equal(b.status, 1);
    });

    it("rejects a bounty above the per-action limit", async () => {
      await viem.assertions.revertWithCustomError(postBounty("too-big", 10_001n), guard, "OverPerActionLimit");
    });

    it("rejects a deadline further than allowed", async () => {
      await viem.assertions.revertWithCustomError(postBounty("too-far", 1_000n, 21n), guard, "DeadlineTooFar");
    });

    it("rejects a deadline that already passed", async () => {
      const op = outpoint("past");
      const tip = await relay.read.tipHeight();
      await viem.assertions.revertWithCustomError(
        escrow.write.post([op.txid, op.vout, tip, 1_000n], { account: buyer.account }),
        escrow,
        "DeadlineInPast",
      );
    });

    it("rejects spending past the daily budget", async () => {
      // 5,000 already spent above; budget is 25,000.
      await postBounty("budget-1", 10_000n);
      await postBounty("budget-2", 10_000n);
      await viem.assertions.revertWithCustomError(postBounty("budget-3", 1_000n), guard, "OverDailyBudget");
    });
  });

  describe("claiming with Bitcoin proofs", async () => {
    // Fresh market so the daily budget above does not interfere.
    const f = await deployMarket();

    async function post(label: string, blocksAhead = 10n) {
      const op = outpoint(label);
      const tip = await f.relay.read.tipHeight();
      const id = await f.escrow.read.bountyCount();
      await f.escrow.write.post([op.txid, op.vout, tip + blocksAhead, 4_000n], { account: f.wallets.buyer.account });
      return { id, op, deadline: tip + blocksAhead };
    }

    it("pays the tagged miner once the spend has enough confirmations", async () => {
      const { id, op } = await post("happy");
      const spend = buildSpend(op.txid, op.vout);
      const block = await f.mineBlock([spend], f.wallets.miner.account.address);
      const proof = {
        rawTx: spend,
        height: block.height,
        txProof: block.txProofs[0],
        txIndex: 1n,
        rawCoinbase: block.coinbase,
        coinbaseProof: block.coinbaseProof,
      };

      // One confirmation is not enough (minConfirmations = 2).
      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([id, proof], { account: f.wallets.relayer.account }),
        f.verifier,
        "NotConfirmed",
      );

      await f.mineEmpty(1);
      const before = await f.token.read.balanceOf([f.wallets.miner.account.address]);
      await f.viem.assertions.emit(
        f.escrow.write.claim([id, proof], { account: f.wallets.relayer.account }),
        f.escrow,
        "BountyPaid",
      );
      assert.equal(await f.token.read.balanceOf([f.wallets.miner.account.address]), before + 4_000n);
      const minerId = await f.registry.read.agentIdOf([f.wallets.miner.account.address]);
      assert.equal((await f.registry.read.getAgent([minerId])).successes, 1);

      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([id, proof], { account: f.wallets.relayer.account }),
        f.escrowLogic,
        "NotOpen",
      );
    });

    it("rejects a transaction that does not spend the bounty's coins", async () => {
      const { id } = await post("wrong-tx");
      const other = outpoint("someone-else");
      const spend = buildSpend(other.txid, other.vout);
      const block = await f.mineBlock([spend], f.wallets.miner.account.address);
      await f.mineEmpty(1);
      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([
          id,
          { rawTx: spend, height: block.height, txProof: block.txProofs[0], txIndex: 1n, rawCoinbase: block.coinbase, coinbaseProof: block.coinbaseProof },
        ]),
        f.verifier,
        "WrongTransaction",
      );
    });

    it("rejects a miner the buyer's owner did not allow", async () => {
      const { id, op } = await post("rogue");
      const spend = buildSpend(op.txid, op.vout);
      const block = await f.mineBlock([spend], f.wallets.rogueMiner.account.address);
      await f.mineEmpty(1);
      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([
          id,
          { rawTx: spend, height: block.height, txProof: block.txProofs[0], txIndex: 1n, rawCoinbase: block.coinbase, coinbaseProof: block.coinbaseProof },
        ]),
        f.guard,
        "MinerNotAllowed",
      );
    });

    it("rejects a block whose coinbase carries no payout tag", async () => {
      const { id, op } = await post("untagged");
      const spend = buildSpend(op.txid, op.vout, 80_000n);
      const block = await f.mineBlock([spend]);
      await f.mineEmpty(1);
      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([
          id,
          { rawTx: spend, height: block.height, txProof: block.txProofs[0], txIndex: 1n, rawCoinbase: block.coinbase, coinbaseProof: block.coinbaseProof },
        ]),
        f.verifier,
        "UntaggedBlock",
      );
    });

    it("rejects inclusion after the deadline, then refunds the buyer", async () => {
      const { id, op, deadline } = await post("late", 1n);
      await f.mineEmpty(1); // reach the deadline
      const spend = buildSpend(op.txid, op.vout);
      const block = await f.mineBlock([spend], f.wallets.miner.account.address);
      await f.mineEmpty(1);
      assert.ok(block.height > deadline);
      await f.viem.assertions.revertWithCustomError(
        f.escrow.write.claim([
          id,
          { rawTx: spend, height: block.height, txProof: block.txProofs[0], txIndex: 1n, rawCoinbase: block.coinbase, coinbaseProof: block.coinbaseProof },
        ]),
        f.escrowLogic,
        "MinedAfterDeadline",
      );

      // refundable at deadline + minConfirmations + claimWindow
      const refundableAt = deadline + 2n + 1n;
      const tip = await f.relay.read.tipHeight();
      if (tip < refundableAt) {
        await f.viem.assertions.revertWithCustomError(f.escrow.write.refund([id]), f.escrow, "TooEarlyToRefund");
        await f.mineEmpty(Number(refundableAt - tip));
      }
      const before = await f.token.read.balanceOf([f.wallets.buyer.account.address]);
      await f.escrow.write.refund([id]);
      assert.equal(await f.token.read.balanceOf([f.wallets.buyer.account.address]), before + 4_000n);
    });
  });

  it("exposes the Bitcoin proof verifier as its ERC-8183 evaluator", async () => {
    assert.equal(await escrow.read.evaluator(), getAddress(m.verifier.address));
  });
});
