import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { bytesToHex, merkleProof, parseHeader, sha256d } from "../scripts/lib/btc.js";
import { mainnet } from "./helpers/fixtures.js";
import { deployRegtestRelay } from "./helpers/market.js";
import { concatHeaders, mineChain, mineInvalidHeader } from "./helpers/regtest.js";

const MAINNET = 0;

describe("BtcRelay", async () => {
  const { viem } = await network.create();
  const difficulty = await viem.deployContract("BtcDifficulty");

  describe("mainnet rules with real headers", async () => {
    const [checkpoint, ...rest] = mainnet.chain;

    async function deployMainnetRelay() {
      const h = parseHeader(checkpoint.header);
      const relay = await viem.deployContract("BtcRelay", [
        MAINNET,
        difficulty.address,
        h.hash,
        h.merkleRoot,
        BigInt(checkpoint.height),
        h.time,
        h.bits,
        1n,
        mainnet.chainEpochStart.time,
      ]);
      const verifier = await viem.deployContract("BtcTxVerifier", [relay.address]);
      return { relay, verifier };
    }

    it("accepts real consecutive headers and advances the tip", async () => {
      const { relay } = await deployMainnetRelay();
      await relay.write.submitHeaders([concatHeaders(rest)]);
      assert.equal(await relay.read.tipHeight(), BigInt(rest[rest.length - 1].height));
      assert.equal(await relay.read.tip(), parseHeader(rest[rest.length - 1].header).hash);
    });

    it("skips headers it already knows", async () => {
      const { relay } = await deployMainnetRelay();
      await relay.write.submitHeaders([concatHeaders(rest.slice(0, 2))]);
      await relay.write.submitHeaders([concatHeaders(rest)]);
      assert.equal(await relay.read.tipHeight(), BigInt(rest[rest.length - 1].height));
    });

    it("verifies a transaction only once it has enough confirmations", async () => {
      const { relay, verifier } = await deployMainnetRelay();
      await relay.write.submitHeaders([concatHeaders(rest)]);
      const b = mainnet.legacyBlock; // block 100000 = checkpoint
      const args = [b.tx.txidLE, BigInt(b.height), b.tx.proof, BigInt(b.tx.index)] as const;
      assert.equal(await relay.read.confirmations([BigInt(b.height)]), 6n);
      assert.equal(await verifier.read.verifyTx([...args, 6n]), true);
      assert.equal(await verifier.read.verifyTx([...args, 7n]), false);
    });

    it("rejects a header whose nonce was tampered with", async () => {
      const { relay } = await deployMainnetRelay();
      const tampered = `${rest[0].header.slice(0, -8)}00000000` as `0x${string}`;
      await viem.assertions.revertWithCustomError(relay.write.submitHeaders([tampered]), relay, "InsufficientWork");
    });

    it("rejects a header with an unknown parent", async () => {
      const { relay } = await deployMainnetRelay();
      await viem.assertions.revertWithCustomError(relay.write.submitHeaders([rest[1].header]), relay, "UnknownParent");
    });

    it("reproduces the first difficulty adjustment (height 32256)", async () => {
      const { firstOfEpoch, lastOfEpoch, next } = mainnet.retarget;
      assert.notEqual(lastOfEpoch.bits, next.bits);
      assert.equal(await difficulty.read.retargetBits([lastOfEpoch.bits, firstOfEpoch.time, lastOfEpoch.time]), next.bits);
    });
  });

  describe("regtest chain, forks and reorgs", async () => {
    const genesis = mineChain(bytesToHex(Buffer.alloc(32)), 1, 1_700_000_000)[0];

    async function deploy() {
      const relay = await deployRegtestRelay(viem, genesis.header);
      const verifier = await viem.deployContract("BtcTxVerifier", [relay.address]);
      return { relay, verifier };
    }

    it("follows the branch with the most work", async () => {
      const { relay, verifier } = await deploy();
      const txA = bytesToHex(sha256d(Buffer.from("tx-on-branch-a")));
      const branchA = mineChain(genesis.hash, 3, 1_700_000_600, [[txA]]);
      const branchB = mineChain(genesis.hash, 4, 1_700_000_601);

      await relay.write.submitHeaders([concatHeaders(branchA)]);
      assert.equal(await relay.read.tip(), branchA[2].hash);
      assert.equal(await verifier.read.verifyTx([txA, 1n, merkleProof([txA], 0), 0n, 1n]), true);

      await relay.write.submitHeaders([concatHeaders(branchB)]);
      assert.equal(await relay.read.tip(), branchB[3].hash);
      assert.equal(await relay.read.tipHeight(), 4n);
      assert.equal(await relay.read.mainChain([1n]), branchB[0].hash);
      // The transaction from the abandoned branch no longer verifies.
      assert.equal(await verifier.read.verifyTx([txA, 1n, merkleProof([txA], 0), 0n, 1n]), false);
    });

    it("rejects a header that does not meet the target", async () => {
      const { relay } = await deploy();
      const bad = mineInvalidHeader(genesis.hash, bytesToHex(Buffer.alloc(32, 1)), 1_700_000_600);
      await viem.assertions.revertWithCustomError(relay.write.submitHeaders([bad]), relay, "InsufficientWork");
    });

    it("rejects headers that change difficulty bits", async () => {
      const { relay } = await deploy();
      const other = mineChain(genesis.hash, 1, 1_700_000_600)[0];
      const changedBits = Buffer.from(other.header.slice(2), "hex");
      changedBits.writeUInt32LE(0x207ffffe, 72);
      await assert.rejects(relay.write.submitHeaders([bytesToHex(changedBits)]));
    });

    it("rejects a malformed batch", async () => {
      const { relay } = await deploy();
      await viem.assertions.revertWithCustomError(relay.write.submitHeaders(["0x1234"]), relay, "BadHeaderBatch");
    });
  });
});
