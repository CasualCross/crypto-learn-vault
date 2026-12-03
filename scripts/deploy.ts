import { network } from "hardhat";

async function main() {
  const { viem } = await network.create();
  const [deployer] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  console.log("Deploying Counter with account:", deployer.account.address);

  const counter = await viem.deployContract("Counter");
  console.log("Counter deployed to:", counter.address);

  const initialValue = await counter.read.x();
  console.log("Initial x:", initialValue.toString());

  const hash = await counter.write.incBy([2n]);
  await publicClient.waitForTransactionReceipt({ hash });

  const updatedValue = await counter.read.x();
  console.log("Updated x after incBy(2):", updatedValue.toString());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
