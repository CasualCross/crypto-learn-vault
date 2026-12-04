import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { parseUnits } from "viem";

describe("VestingVault", async function () {
  const { viem, networkHelpers } = await network.create();
  const [owner, beneficiary, stranger] = await viem.getWalletClients();

  async function deployFixture(fundVaultTokens = "10000") {
    const token = await viem.deployContract("TestToken");
    const vault = await viem.deployContract("VestingVault", [token.address]);

    if (fundVaultTokens !== "0") {
      await token.write.transfer([vault.address, parseUnits(fundVaultTokens, 18)]);
    }

    return { token, vault };
  }

  it("1. vestedAmount matches formula before start, in cliff, at cliff, mid, end, and after end", async function () {
    const { vault } = await deployFixture();
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 100n;
    const cliff = 200n;
    const duration = 1000n;
    const total = parseUnits("1000", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      cliff,
      duration,
      true,
    ]);

    // Before start
    assert.equal(await vault.read.vestedAmount([1n]), 0n);

    // Inside cliff (start + 199)
    await networkHelpers.time.increaseTo(start + 199n);
    assert.equal(await vault.read.vestedAmount([1n]), 0n);

    // Exact cliff boundary (start + 200 -> 20% of 1000 = 200)
    await networkHelpers.time.increaseTo(start + 200n);
    assert.equal(await vault.read.vestedAmount([1n]), parseUnits("200", 18));

    // Middle (start + 500 -> 50% of 1000 = 500)
    await networkHelpers.time.increaseTo(start + 500n);
    assert.equal(await vault.read.vestedAmount([1n]), parseUnits("500", 18));

    // Exact end (start + 1000 -> 1000)
    await networkHelpers.time.increaseTo(start + duration);
    assert.equal(await vault.read.vestedAmount([1n]), total);

    // Well after end (start + 5000 -> capped at total)
    await networkHelpers.time.increaseTo(start + 5000n);
    assert.equal(await vault.read.vestedAmount([1n]), total);
  });

  it("2. multiple sequential release() calls pay out exact total and clear totalAllocated", async function () {
    const { token, vault } = await deployFixture();
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 10n;
    const total = parseUnits("1000", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      0n,
      1000n,
      true,
    ]);

    // Release 1 at 25%
    await networkHelpers.time.setNextBlockTimestamp(start + 250n);
    await vault.write.release([1n], { account: beneficiary.account });
    assert.equal(await token.read.balanceOf([beneficiary.account.address]), parseUnits("250", 18));

    // Release 2 at 75%
    await networkHelpers.time.setNextBlockTimestamp(start + 750n);
    await vault.write.release([1n], { account: beneficiary.account });
    assert.equal(await token.read.balanceOf([beneficiary.account.address]), parseUnits("750", 18));

    // Release 3 after 100%
    await networkHelpers.time.increaseTo(start + 1200n);
    await vault.write.release([1n], { account: beneficiary.account });

    assert.equal(await token.read.balanceOf([beneficiary.account.address]), total);
    assert.equal(await vault.read.releasable([1n]), 0n);
    assert.equal(await vault.read.totalAllocated(), 0n);
  });

  it("3. anyone can call release(), and tokens always go to beneficiary (never caller)", async function () {
    const { token, vault } = await deployFixture();
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 10n;
    const total = parseUnits("400", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      0n,
      100n,
      false,
    ]);

    await networkHelpers.time.increaseTo(start + 100n);

    // Stranger triggers release, beneficiary receives all tokens
    await vault.write.release([1n], { account: stranger.account });

    assert.equal(await token.read.balanceOf([stranger.account.address]), 0n);
    assert.equal(await token.read.balanceOf([beneficiary.account.address]), total);
  });

  it("4. revoke() before cliff returns 100% to owner and keeps beneficiary vested at 0", async function () {
    const { token, vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 10n;
    const total = parseUnits("1000", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      200n,
      1000n,
      true,
    ]);

    const ownerBefore = await token.read.balanceOf([owner.account.address]);

    await networkHelpers.time.increaseTo(start + 100n); // still in cliff
    await viem.assertions.emitWithArgs(
      vault.write.revoke([1n]),
      vault,
      "Revoked",
      [1n, total],
    );

    assert.equal(await token.read.balanceOf([owner.account.address]), ownerBefore + total);
    assert.equal(await vault.read.totalAllocated(), 0n);

    // Advance far past original duration: still frozen at 0
    await networkHelpers.time.increaseTo(start + 5000n);
    assert.equal(await vault.read.vestedAmount([1n]), 0n);
    await viem.assertions.revertWithCustomError(
      vault.write.release([1n], { account: beneficiary.account }),
      vault,
      "NothingToRelease",
    );
  });

  it("5. revoke() mid-vesting returns unvested to owner and lets beneficiary claim only vested part", async function () {
    const { token, vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 10n;
    const total = parseUnits("1000", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      100n,
      1000n,
      true,
    ]);

    const ownerBefore = await token.read.balanceOf([owner.account.address]);

    // Revoke at exactly 40% (start + 400): 400 vested, 600 returned to owner
    await networkHelpers.time.setNextBlockTimestamp(start + 400n);
    await vault.write.revoke([1n]);

    assert.equal(
      await token.read.balanceOf([owner.account.address]),
      ownerBefore + parseUnits("600", 18),
    );

    // Even years later, beneficiary can claim ONLY the 400 vested at revocation
    await networkHelpers.time.increaseTo(start + 10000n);
    assert.equal(await vault.read.vestedAmount([1n]), parseUnits("400", 18));

    await vault.write.release([1n], { account: beneficiary.account });
    assert.equal(await token.read.balanceOf([beneficiary.account.address]), parseUnits("400", 18));

    await viem.assertions.revertWithCustomError(
      vault.write.release([1n], { account: beneficiary.account }),
      vault,
      "NothingToRelease",
    );
  });

  it("6. revoke() after full duration returns 0 and leaves full amount claimable", async function () {
    const { token, vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());
    const start = now + 10n;
    const total = parseUnits("1000", 18);

    await vault.write.createSchedule([
      beneficiary.account.address,
      total,
      start,
      0n,
      500n,
      true,
    ]);

    await networkHelpers.time.increaseTo(start + 600n);
    await viem.assertions.emitWithArgs(
      vault.write.revoke([1n]),
      vault,
      "Revoked",
      [1n, 0n],
    );

    await vault.write.release([1n], { account: beneficiary.account });
    assert.equal(await token.read.balanceOf([beneficiary.account.address]), total);
  });

  it("7. rejects revoking non-revocable or already-revoked schedules", async function () {
    const { vault } = await deployFixture();
    const now = BigInt(await networkHelpers.time.latest());

    await vault.write.createSchedule([
      beneficiary.account.address,
      parseUnits("100", 18),
      now,
      0n,
      100n,
      false,
    ]);
    await vault.write.createSchedule([
      beneficiary.account.address,
      parseUnits("100", 18),
      now,
      0n,
      100n,
      true,
    ]);

    await viem.assertions.revertWithCustomError(
      vault.write.revoke([1n]),
      vault,
      "ScheduleNotRevocable",
    );

    await vault.write.revoke([2n]);
    await viem.assertions.revertWithCustomError(
      vault.write.revoke([2n]),
      vault,
      "ScheduleAlreadyRevoked",
    );
  });

  it("8. cannot promise more tokens than unallocated vault balance", async function () {
    const { vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());

    // Allocate 700 out of 1000
    await vault.write.createSchedule([
      beneficiary.account.address,
      parseUnits("700", 18),
      now,
      0n,
      100n,
      true,
    ]);

    // Trying to allocate 301 (only 300 unallocated left) must revert
    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule([
        stranger.account.address,
        parseUnits("301", 18),
        now,
        0n,
        100n,
        true,
      ]),
      vault,
      "InsufficientUnallocatedBalance",
    );
  });

  it("9. access control: non-owner cannot createSchedule, revoke, or withdrawUnallocated", async function () {
    const { vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());

    await vault.write.createSchedule([
      beneficiary.account.address,
      parseUnits("500", 18),
      now,
      0n,
      100n,
      true,
    ]);

    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule(
        [stranger.account.address, parseUnits("100", 18), now, 0n, 100n, true],
        { account: stranger.account },
      ),
      vault,
      "OwnableUnauthorizedAccount",
    );

    await viem.assertions.revertWithCustomError(
      vault.write.revoke([1n], { account: stranger.account }),
      vault,
      "OwnableUnauthorizedAccount",
    );

    await viem.assertions.revertWithCustomError(
      vault.write.withdrawUnallocated([stranger.account.address], {
        account: stranger.account,
      }),
      vault,
      "OwnableUnauthorizedAccount",
    );
  });

  it("10. withdrawUnallocated rescues surplus without touching allocated tokens", async function () {
    const { token, vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());

    await vault.write.createSchedule([
      beneficiary.account.address,
      parseUnits("600", 18),
      now,
      0n,
      100n,
      true,
    ]);

    const ownerBefore = await token.read.balanceOf([owner.account.address]);
    await vault.write.withdrawUnallocated([owner.account.address]);

    assert.equal(
      await token.read.balanceOf([owner.account.address]),
      ownerBefore + parseUnits("400", 18),
    );
    assert.equal(await token.read.balanceOf([vault.address]), parseUnits("600", 18));

    // Withdrawing again with 0 surplus reverts
    await viem.assertions.revertWithCustomError(
      vault.write.withdrawUnallocated([owner.account.address]),
      vault,
      "NothingToWithdraw",
    );
  });

  it("11. validates parameters, unknown schedule IDs, and schedulesOf index", async function () {
    const { vault } = await deployFixture("1000");
    const now = BigInt(await networkHelpers.time.latest());

    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule([
        "0x0000000000000000000000000000000000000000",
        100n,
        now,
        0n,
        100n,
        true,
      ]),
      vault,
      "ZeroAddress",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule([beneficiary.account.address, 0n, now, 0n, 100n, true]),
      vault,
      "ZeroAmount",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule([beneficiary.account.address, 100n, now, 0n, 0n, true]),
      vault,
      "ZeroDuration",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.createSchedule([beneficiary.account.address, 100n, now, 101n, 100n, true]),
      vault,
      "CliffExceedsDuration",
    );
    await viem.assertions.revertWithCustomError(
      vault.read.vestedAmount([999n]),
      vault,
      "ScheduleNotFound",
    );

    await vault.write.createSchedule([beneficiary.account.address, 100n, now, 0n, 100n, true]);
    await vault.write.createSchedule([beneficiary.account.address, 200n, now, 0n, 100n, false]);
    const ids = await vault.read.schedulesOf([beneficiary.account.address]);
    assert.deepEqual(ids, [1n, 2n]);
  });

  it("12. fuzz: vestedAmount never exceeds total and never decreases over time", async function () {
    const { vault } = await deployFixture("1000000");

    // Deterministic pseudo-random generator for reproducible fuzz runs
    let seed = 42n;
    const nextRand = (max: bigint) => {
      seed = (seed * 1664525n + 1013904223n) % 4294967296n;
      return (seed % max) + 1n;
    };

    for (let run = 1n; run <= 20n; run++) {
      const now = BigInt(await networkHelpers.time.latest());
      const start = now + nextRand(50n);
      const duration = nextRand(2000n) + 100n;
      const cliff = nextRand(duration);
      const total = nextRand(10_000n) * 10n ** 12n + 7n;

      await vault.write.createSchedule([
        beneficiary.account.address,
        total,
        start,
        cliff,
        duration,
        true,
      ]);

      let previousVested = 0n;
      for (let step = 0n; step < 5n; step++) {
        const current = BigInt(await networkHelpers.time.latest());
        const targetTime = current + nextRand(duration / 2n + 50n);
        await networkHelpers.time.increaseTo(targetTime);

        const vested = await vault.read.vestedAmount([run]);
        assert.ok(vested <= total, `vested (${vested}) exceeded total (${total})`);
        assert.ok(
          vested >= previousVested,
          `vested decreased from ${previousVested} to ${vested}`,
        );
        previousVested = vested;
      }
    }
  });
});
