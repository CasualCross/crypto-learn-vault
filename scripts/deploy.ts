import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { network } from "hardhat";
import { parseUnits } from "viem";

export interface DeploymentInfo {
  networkName: string;
  chainId: number;
  deployer: string;
  tokenAddress: string;
  vaultAddress: string;
  tokenSymbol: string;
  tokenDecimals: number;
  initialVaultFunding: string;
  deployedAt: string;
}

interface CompiledArtifact {
  abi: unknown[];
  bytecode: `0x${string}`;
}

async function readArtifact(relativePath: string): Promise<CompiledArtifact> {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const raw = await readFile(fullPath, "utf8");
  const parsed = JSON.parse(raw) as CompiledArtifact;
  return { abi: parsed.abi, bytecode: parsed.bytecode };
}

export async function exportFrontendArtifacts(): Promise<void> {
  const [tokenArtifact, vaultArtifact] = await Promise.all([
    readArtifact("artifacts/contracts/token.sol/TestToken.json"),
    readArtifact("artifacts/contracts/VestingVault.sol/VestingVault.json"),
  ]);

  const outDir = path.resolve(process.cwd(), "frontend/public");
  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, "artifacts.json"),
    JSON.stringify({ TestToken: tokenArtifact, VestingVault: vaultArtifact }, null, 2),
    "utf8",
  );
}

export async function deployTokenAndVault(initialFundingTokens = "100000"): Promise<DeploymentInfo> {
  const connection = await network.create();
  const { viem, networkName } = connection;
  const publicClient = await viem.getPublicClient();
  const [deployer] = await viem.getWalletClients();

  const chainId = await publicClient.getChainId();
  console.log(`Deploying on network "${networkName}" (chainId: ${chainId}) as ${deployer.account.address}`);

  const token = await viem.deployContract("TestToken");
  console.log("TestToken deployed at:", token.address);

  const vault = await viem.deployContract("VestingVault", [token.address]);
  console.log("VestingVault deployed at:", vault.address);

  const decimals = Number(await token.read.decimals());
  const symbol = String(await token.read.symbol());
  const fundingWei = parseUnits(initialFundingTokens, decimals);

  const fundTx = await token.write.transfer([vault.address, fundingWei]);
  await publicClient.waitForTransactionReceipt({ hash: fundTx });
  console.log(`Funded VestingVault with ${initialFundingTokens} ${symbol}`);

  const deployment: DeploymentInfo = {
    networkName,
    chainId,
    deployer: deployer.account.address,
    tokenAddress: token.address,
    vaultAddress: vault.address,
    tokenSymbol: symbol,
    tokenDecimals: decimals,
    initialVaultFunding: initialFundingTokens,
    deployedAt: new Date().toISOString(),
  };

  await exportFrontendArtifacts();
  const outDir = path.resolve(process.cwd(), "frontend/public");
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "deployment.json"), JSON.stringify(deployment, null, 2), "utf8");

  return deployment;
}

const isDirectRun = process.argv.some((arg) => arg.endsWith("deploy.ts"));
if (isDirectRun) {
  deployTokenAndVault().catch((error) => {
    console.error("Deployment failed:", error);
    process.exitCode = 1;
  });
}
