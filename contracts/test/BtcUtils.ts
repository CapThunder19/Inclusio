import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { getAddress } from "viem";
import { hashLE, minerTag, parseHeader, reverseHex, bytesToHex } from "../scripts/lib/btc.js";
import { GENESIS_HASH_LE, GENESIS_HEADER } from "../scripts/lib/bitcoin-vectors.js";
import { mainnet } from "./helpers/fixtures.js";

/** Builds a minimal legacy coinbase tx with `scriptSig`. */
function coinbaseWithScript(scriptSig: Buffer): `0x${string}` {
  const parts = [
    Buffer.from("01000000", "hex"), // version
    Buffer.from([1]), // 1 input
    Buffer.alloc(32), // null prevout txid
    Buffer.from("ffffffff", "hex"), // prevout index
    Buffer.from([scriptSig.length]),
    scriptSig,
    Buffer.from("ffffffff", "hex"), // sequence
    Buffer.from([1]), // 1 output
    Buffer.from("00f2052a01000000", "hex"), // 50 BTC
    Buffer.from([1, 0x51]), // OP_TRUE
    Buffer.from("00000000", "hex"), // locktime
  ];
  return bytesToHex(Buffer.concat(parts));
}

describe("BtcUtils", async () => {
  const { viem } = await network.create();
  const lib = await viem.deployContract("BtcUtilsHarness");

  describe("hashing", () => {
    it("double-hashes the genesis header", async () => {
      assert.equal(await lib.read.sha256d([GENESIS_HEADER]), GENESIS_HASH_LE);
    });

    it("reverses byte order", async () => {
      assert.equal(await lib.read.reverse32([GENESIS_HASH_LE]), reverseHex(GENESIS_HASH_LE));
    });
  });

  describe("headers", () => {
    for (const b of [mainnet.legacyBlock, mainnet.segwitBlock]) {
      it(`parses block ${b.height}`, async () => {
        const h = await lib.read.parseHeader([b.header]);
        const expected = parseHeader(b.header);
        assert.equal(h.hash, expected.hash);
        assert.equal(reverseHex(h.hash), `0x${b.hashDisplay}`);
        assert.equal(h.prevHash, expected.prevHash);
        assert.equal(h.merkleRoot, expected.merkleRoot);
        assert.equal(h.time, b.time);
        assert.equal(h.bits, b.bits);
      });

      it(`block ${b.height} meets its own target`, async () => {
        const target = await lib.read.bitsToTarget([b.bits]);
        assert.equal(await lib.read.meetsTarget([parseHeader(b.header).hash, target]), true);
      });
    }

    it("round-trips compact bits", async () => {
      for (const bits of [0x1d00ffff, 0x1b04864c, 0x207fffff, mainnet.segwitBlock.bits]) {
        const target = await lib.read.bitsToTarget([bits]);
        assert.equal(await lib.read.targetToBits([target]), bits);
      }
    });

    it("rejects a hash above the target", async () => {
      const target = await lib.read.bitsToTarget([0x1d00ffff]);
      // The genesis hash with its leading zero bytes changed is far above the target.
      const bad = reverseHex(`0xff${reverseHex(GENESIS_HASH_LE).slice(4)}`);
      assert.equal(await lib.read.meetsTarget([bad, target]), false);
    });
  });

  describe("transactions", () => {
    it("computes the txid of a legacy transaction", async () => {
      const b = mainnet.legacyBlock;
      assert.equal(await lib.read.txid([b.tx.legacy]), b.tx.txidLE);
    });

    it("computes the txid of a segwit transaction after stripping witness data", async () => {
      const b = mainnet.segwitBlock;
      assert.equal(b.tx.hasWitness, true);
      assert.equal(await lib.read.txid([b.tx.legacy]), b.tx.txidLE);
      assert.equal(hashLE(b.tx.legacy), b.tx.txidLE);
    });

    it("refuses witness serialization", async () => {
      await viem.assertions.revertWithCustomError(
        lib.read.spendsOutpoint([mainnet.segwitBlock.tx.raw, mainnet.segwitBlock.tx.firstInput.prevTxid, 0]),
        lib,
        "WitnessSerialization",
      );
    });

    it("detects the outpoint a transaction spends", async () => {
      for (const b of [mainnet.legacyBlock, mainnet.segwitBlock]) {
        const { prevTxid, prevVout } = b.tx.firstInput;
        assert.equal(await lib.read.spendsOutpoint([b.tx.legacy, prevTxid, prevVout]), true);
        assert.equal(await lib.read.spendsOutpoint([b.tx.legacy, prevTxid, prevVout + 1]), false);
        assert.equal(await lib.read.spendsOutpoint([b.tx.legacy, GENESIS_HASH_LE, prevVout]), false);
      }
    });

    it("rejects truncated transactions", async () => {
      const truncated = mainnet.legacyBlock.tx.legacy.slice(0, -10) as `0x${string}`;
      await assert.rejects(lib.read.spendsOutpoint([truncated, GENESIS_HASH_LE, 0]));
    });
  });

  describe("coinbase miner tag", () => {
    const miner = "0x1111111111111111111111111111111111111111";

    it("reads a tagged payout address", async () => {
      const script = Buffer.concat([Buffer.from("03a08601", "hex"), minerTag(miner), Buffer.from("extra")]);
      assert.equal(await lib.read.coinbaseMinerTag([coinbaseWithScript(script)]), getAddress(miner));
    });

    it("returns zero when the coinbase has no tag", async () => {
      const b = mainnet.legacyBlock;
      assert.equal(await lib.read.coinbaseMinerTag([b.coinbase.legacy]), "0x0000000000000000000000000000000000000000");
    });

    it("rejects a non-coinbase transaction", async () => {
      await viem.assertions.revertWithCustomError(
        lib.read.coinbaseMinerTag([mainnet.legacyBlock.tx.legacy]),
        lib,
        "NotCoinbase",
      );
    });
  });

  describe("merkle proofs", () => {
    for (const b of [mainnet.legacyBlock, mainnet.segwitBlock]) {
      const root = parseHeader(b.header).merkleRoot;

      it(`verifies tx #${b.tx.index} in block ${b.height} (${b.txCount} txs)`, async () => {
        assert.equal(await lib.read.verifyMerkle([b.tx.txidLE, root, b.tx.proof, BigInt(b.tx.index)]), true);
      });

      it(`verifies the coinbase in block ${b.height}`, async () => {
        assert.equal(await lib.read.verifyMerkle([b.coinbase.txidLE, root, b.coinbase.proof, 0n]), true);
      });

      it(`rejects a wrong index in block ${b.height}`, async () => {
        assert.equal(await lib.read.verifyMerkle([b.tx.txidLE, root, b.tx.proof, BigInt(b.tx.index + 1)]), false);
      });
    }
  });
});
