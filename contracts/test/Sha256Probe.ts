import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { encodeDeployData } from "viem";
import { GENESIS_HASH_LE, GENESIS_HEADER } from "../scripts/lib/bitcoin-vectors.js";

describe("Sha256Probe", async () => {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const artifact = await import("../artifacts/contracts/probes/Sha256Probe.sol/Sha256Probe.json", {
    with: { type: "json" },
  });

  it("double-hashes the Bitcoin genesis header to the known block hash", async () => {
    const data = encodeDeployData({
      abi: artifact.default.abi,
      bytecode: artifact.default.bytecode as `0x${string}`,
      args: [GENESIS_HEADER, 1n],
    });
    const result = await publicClient.call({ data });
    assert.equal(result.data, GENESIS_HASH_LE);
  });
});
