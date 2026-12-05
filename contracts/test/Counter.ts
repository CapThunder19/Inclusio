import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

describe("Counter", async () => {
  const { viem } = await network.create();

  it("starts at zero", async () => {
    const counter = await viem.deployContract("Counter");
    assert.equal(await counter.read.count(), 0n);
  });

  it("increments and emits an event", async () => {
    const counter = await viem.deployContract("Counter");
    await viem.assertions.emit(counter.write.increment(), counter, "Incremented");
    assert.equal(await counter.read.count(), 1n);
  });
});
