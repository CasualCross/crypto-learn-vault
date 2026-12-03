import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";

describe("Counter", async function () {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();

  it("Should start at 0", async function () {
    const counter = await viem.deployContract("Counter");
    assert.equal(await counter.read.x(), 0n);
  });

  it("Should emit Increment when calling inc()", async function () {
    const [wallet] = await viem.getWalletClients();
    const counter = await viem.deployContract("Counter");

    const hash = await counter.write.inc();
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    assert.equal(await counter.read.x(), 1n);

    const events = await publicClient.getContractEvents({
      address: counter.address,
      abi: counter.abi,
      eventName: "Increment",
      fromBlock: receipt.blockNumber,
      toBlock: receipt.blockNumber,
      strict: true,
    });

    assert.equal(events.length, 1);
    assert.equal(
      events[0].args.caller.toLowerCase(),
      wallet.account.address.toLowerCase(),
    );
    assert.equal(events[0].args.by, 1n);
    assert.equal(events[0].args.newValue, 1n);
  });

  it("Should accumulate incBy() calls and reject zero", async function () {
    const counter = await viem.deployContract("Counter");

    await counter.write.incBy([5n]);
    await counter.write.incBy([3n]);
    assert.equal(await counter.read.x(), 8n);

    await assert.rejects(counter.write.incBy([0n]));
  });
});
