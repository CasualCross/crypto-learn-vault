import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  formatEther,
  formatUnits,
  getAddress,
  http,
  parseUnits,
  type Abi,
  type Address,
  type EIP1193Provider,
} from "viem";

interface DeploymentInfo {
  networkName: string;
  chainId: number;
  deployer: Address;
  tokenAddress: Address;
  vaultAddress: Address;
  tokenSymbol: string;
  tokenDecimals: number;
  initialVaultFunding: string;
  deployedAt: string;
}

interface ContractArtifact {
  abi: Abi;
  bytecode: `0x${string}`;
}

interface ArtifactsBundle {
  TestToken: ContractArtifact;
  VestingVault: ContractArtifact;
}

interface EthereumWindow extends Window {
  ethereum?: EIP1193Provider & {
    on?: (event: string, handler: (...args: unknown[]) => void) => void;
  };
}

const HARDHAT_CHAIN_ID = 31337;
const hardhatChain = defineChain({
  id: HARDHAT_CHAIN_ID,
  name: "Hardhat Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["http://127.0.0.1:8545"] },
  },
});

const publicClient = createPublicClient({
  chain: hardhatChain,
  transport: http("/rpc"),
});

let artifacts: ArtifactsBundle | null = null;
let deployment: DeploymentInfo | null = null;
let connectedAccount: Address | null = null;
let walletChainId: number | null = null;
let lastBlockTimestamp = 0n;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function fmtToken(amount: bigint, decimals = 18): string {
  const raw = formatUnits(amount, decimals);
  const num = Number(raw);
  if (Number.isFinite(num)) {
    return `${num.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${deployment?.tokenSymbol ?? "TST"}`;
  }
  return `${raw} ${deployment?.tokenSymbol ?? "TST"}`;
}

function log(message: string, kind: "info" | "ok" | "err" = "info"): void {
  const box = el<HTMLDivElement>("activity-log");
  const entry = document.createElement("div");
  entry.className = `log-entry log-${kind}`;
  const time = new Date().toLocaleTimeString();
  entry.textContent = `[${time}] ${message}`;
  box.prepend(entry);
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof BaseError) {
    const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError) {
      const name = revertErr.data?.errorName ?? "ContractRevert";
      const args = revertErr.data?.args ? `(${revertErr.data.args.join(", ")})` : "";
      return `${name}${args}`;
    }
    return err.shortMessage || err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

async function rpcCall<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch("/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(json.error.message);
  return json.result as T;
}

function getWalletClient() {
  const eth = (window as EthereumWindow).ethereum;
  if (!eth) {
    throw new Error("MetaMask is not detected in this browser.");
  }
  return createWalletClient({
    chain: hardhatChain,
    transport: custom(eth),
  });
}

async function loadMetadata(): Promise<void> {
  const [artRes, depRes] = await Promise.all([
    fetch("/artifacts.json", { cache: "no-store" }),
    fetch("/deployment.json", { cache: "no-store" }),
  ]);

  if (!artRes.ok) throw new Error("Failed to load /artifacts.json");
  artifacts = (await artRes.json()) as ArtifactsBundle;

  if (depRes.ok) {
    deployment = (await depRes.json()) as DeploymentInfo;
  }
}

async function ensureConnectedAndCorrectChain(): Promise<Address> {
  const eth = (window as EthereumWindow).ethereum;
  if (!eth) throw new Error("MetaMask is not installed.");

  if (!connectedAccount) {
    await connectMetaMask();
  }
  if (!connectedAccount) throw new Error("Wallet connection cancelled.");

  if (walletChainId !== HARDHAT_CHAIN_ID) {
    await switchToHardhatNetwork();
  }
  return connectedAccount;
}

async function switchToHardhatNetwork(): Promise<void> {
  const eth = (window as EthereumWindow).ethereum;
  if (!eth) throw new Error("MetaMask not found.");

  try {
    await eth.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0x7a69" }],
    });
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 4902) {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0x7a69",
            chainName: "Hardhat Localhost (31337)",
            rpcUrls: ["http://127.0.0.1:8545"],
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          },
        ],
      });
    } else {
      throw err;
    }
  }
  const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
  walletChainId = parseInt(chainHex, 16);
  await refreshAll();
}

async function connectMetaMask(): Promise<void> {
  const eth = (window as EthereumWindow).ethereum;
  if (!eth) {
    log("MetaMask not detected in browser. Read-only mode active.", "err");
    return;
  }

  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  connectedAccount = accounts[0] ? getAddress(accounts[0]) : null;
  const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
  walletChainId = parseInt(chainHex, 16);

  if (connectedAccount) {
    log(`Connected MetaMask: ${connectedAccount}`, "ok");
  }
  await refreshAll();
}

async function redeployWithMetaMask(): Promise<void> {
  if (!artifacts) throw new Error("Contract artifacts not loaded.");
  const account = await ensureConnectedAndCorrectChain();
  const walletClient = getWalletClient();

  log("Step 1/3: Deploying TestToken via MetaMask...", "info");
  const tokenHash = await walletClient.deployContract({
    account,
    abi: artifacts.TestToken.abi,
    bytecode: artifacts.TestToken.bytecode,
  });
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash });
  if (!tokenReceipt.contractAddress) throw new Error("TestToken deploy did not return address.");
  const tokenAddress = getAddress(tokenReceipt.contractAddress);
  log(`TestToken deployed at ${tokenAddress}`, "ok");

  log("Step 2/3: Deploying VestingVault(tokenAddress) via MetaMask...", "info");
  const vaultHash = await walletClient.deployContract({
    account,
    abi: artifacts.VestingVault.abi,
    bytecode: artifacts.VestingVault.bytecode,
    args: [tokenAddress],
  });
  const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultHash });
  if (!vaultReceipt.contractAddress) throw new Error("VestingVault deploy did not return address.");
  const vaultAddress = getAddress(vaultReceipt.contractAddress);
  log(`VestingVault deployed at ${vaultAddress}`, "ok");

  log("Step 3/3: Funding VestingVault with 100,000 TST...", "info");
  const fundHash = await walletClient.writeContract({
    account,
    address: tokenAddress,
    abi: artifacts.TestToken.abi,
    functionName: "transfer",
    args: [vaultAddress, parseUnits("100000", 18)],
  });
  await publicClient.waitForTransactionReceipt({ hash: fundHash });

  deployment = {
    networkName: "localhost",
    chainId: HARDHAT_CHAIN_ID,
    deployer: account,
    tokenAddress,
    vaultAddress,
    tokenSymbol: "TST",
    tokenDecimals: 18,
    initialVaultFunding: "100000",
    deployedAt: new Date().toISOString(),
  };

  await fetch("/api/deployment", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(deployment),
  });

  log("Fresh Token + VestingVault deployed, linked, and funded!", "ok");
  await refreshAll();
}

async function refreshAll(): Promise<void> {
  const netBadge = el<HTMLSpanElement>("network-badge");
  const switchBtn = el<HTMLButtonElement>("btn-switch-network");

  try {
    const block = await publicClient.getBlock();
    lastBlockTimestamp = block.timestamp;
    el("chain-time-human").textContent = new Date(Number(block.timestamp) * 1000).toLocaleString();
    el("chain-time-unix").textContent = `Unix: ${block.timestamp.toString()}`;
    netBadge.textContent = "Hardhat Node Online (31337)";
    netBadge.className = "badge badge-ok";
  } catch {
    netBadge.textContent = "Hardhat Node Offline";
    netBadge.className = "badge badge-danger";
    return;
  }

  if (connectedAccount && walletChainId !== null && walletChainId !== HARDHAT_CHAIN_ID) {
    switchBtn.classList.remove("hidden");
    netBadge.textContent = `MetaMask on wrong chain (${walletChainId})`;
    netBadge.className = "badge badge-warn";
  } else {
    switchBtn.classList.add("hidden");
  }

  if (!deployment || !artifacts) {
    el("token-address").textContent = "Not deployed";
    el("vault-address").textContent = "Not deployed";
    return;
  }

  el("token-address").textContent = shortAddr(deployment.tokenAddress);
  el("token-address").title = deployment.tokenAddress;
  el("vault-address").textContent = shortAddr(deployment.vaultAddress);
  el("vault-address").title = deployment.vaultAddress;

  const decimals = deployment.tokenDecimals;
  const [vaultOwner, vaultBalance, totalAllocated, scheduleCount] = await Promise.all([
    publicClient.readContract({
      address: deployment.vaultAddress,
      abi: artifacts.VestingVault.abi,
      functionName: "owner",
    }) as Promise<Address>,
    publicClient.readContract({
      address: deployment.tokenAddress,
      abi: artifacts.TestToken.abi,
      functionName: "balanceOf",
      args: [deployment.vaultAddress],
    }) as Promise<bigint>,
    publicClient.readContract({
      address: deployment.vaultAddress,
      abi: artifacts.VestingVault.abi,
      functionName: "totalAllocated",
    }) as Promise<bigint>,
    publicClient.readContract({
      address: deployment.vaultAddress,
      abi: artifacts.VestingVault.abi,
      functionName: "scheduleCount",
    }) as Promise<bigint>,
  ]);

  const unallocated = vaultBalance > totalAllocated ? vaultBalance - totalAllocated : 0n;
  el("vault-owner").textContent = shortAddr(vaultOwner);
  el("vault-owner").title = vaultOwner;
  el("vault-balance").textContent = fmtToken(vaultBalance, decimals);
  el("vault-allocated").textContent = fmtToken(totalAllocated, decimals);
  el("vault-unallocated").textContent = fmtToken(unallocated, decimals);
  el("schedule-count").textContent = `Schedules: ${scheduleCount.toString()}`;

  if (connectedAccount) {
    el("wallet-address").textContent = shortAddr(connectedAccount);
    el("wallet-address").title = connectedAccount;
    const isOwner = connectedAccount.toLowerCase() === vaultOwner.toLowerCase();
    const roleEl = el("wallet-role");
    roleEl.textContent = isOwner ? "Vault Owner" : "Beneficiary / User";
    roleEl.className = isOwner ? "badge badge-owner" : "badge badge-info";

    const [ethBal, tstBal] = await Promise.all([
      publicClient.getBalance({ address: connectedAccount }),
      publicClient.readContract({
        address: deployment.tokenAddress,
        abi: artifacts.TestToken.abi,
        functionName: "balanceOf",
        args: [connectedAccount],
      }) as Promise<bigint>,
    ]);
    el("wallet-eth").textContent = `${Number(formatEther(ethBal)).toFixed(4)} ETH`;
    el("wallet-tst").textContent = fmtToken(tstBal, decimals);
    el<HTMLButtonElement>("btn-connect").textContent = `Connected: ${shortAddr(connectedAccount)}`;
  }

  await renderSchedules(scheduleCount, vaultOwner, decimals);
}

async function renderSchedules(
  scheduleCount: bigint,
  vaultOwner: Address,
  decimals: number,
): Promise<void> {
  const tbody = el<HTMLTableSectionElement>("schedules-body");
  if (!deployment || !artifacts || scheduleCount === 0n) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty">No schedules created yet.</td></tr>';
    return;
  }

  const ids: bigint[] = [];
  for (let i = 1n; i <= scheduleCount; i++) {
    ids.push(i);
  }

  const rows = await Promise.all(
    ids.map(async (id) => {
      const [rawSchedule, vested, releasable] = await Promise.all([
        publicClient.readContract({
          address: deployment!.vaultAddress,
          abi: artifacts!.VestingVault.abi,
          functionName: "schedules",
          args: [id],
        }) as Promise<[Address, bigint, bigint, bigint, bigint, bigint, bigint, boolean, boolean]>,
        publicClient.readContract({
          address: deployment!.vaultAddress,
          abi: artifacts!.VestingVault.abi,
          functionName: "vestedAmount",
          args: [id],
        }) as Promise<bigint>,
        publicClient.readContract({
          address: deployment!.vaultAddress,
          abi: artifacts!.VestingVault.abi,
          functionName: "releasable",
          args: [id],
        }) as Promise<bigint>,
      ]);

      const [beneficiary, total, released, start, cliff, duration, revokedAt, revocable, revoked] =
        rawSchedule;

      return {
        id,
        beneficiary,
        total,
        released,
        start,
        cliff,
        duration,
        revokedAt,
        revocable,
        revoked,
        vested,
        releasable,
      };
    }),
  );

  tbody.innerHTML = "";
  const isOwner =
    connectedAccount !== null && connectedAccount.toLowerCase() === vaultOwner.toLowerCase();

  for (const row of rows) {
    const tr = document.createElement("tr");
    const isSelf =
      connectedAccount !== null && connectedAccount.toLowerCase() === row.beneficiary.toLowerCase();

    let statusText = "Vesting";
    let statusClass = "badge-info";
    if (row.revoked) {
      statusText = "Revoked";
      statusClass = "badge-danger";
    } else if (row.released >= row.total) {
      statusText = "Claimed";
      statusClass = "badge-ok";
    } else if (lastBlockTimestamp < row.start + row.cliff) {
      statusText = "In Cliff";
      statusClass = "badge-warn";
    } else if (lastBlockTimestamp >= row.start + row.duration) {
      statusText = "Fully Vested";
      statusClass = "badge-ok";
    }

    const vestedPct = row.total > 0n ? Number((row.vested * 100n) / row.total) : 0;
    const releasedPct = row.total > 0n ? Number((row.released * 100n) / row.total) : 0;

    tr.innerHTML = `
      <td>#${row.id.toString()}</td>
      <td class="mono" title="${row.beneficiary}">
        ${shortAddr(row.beneficiary)}
        ${isSelf ? '<span class="badge badge-ok">You</span>' : ""}
      </td>
      <td><span class="badge ${statusClass}">${statusText}</span></td>
      <td>
        <div class="progress-track" title="Vested ${vestedPct}% / Released ${releasedPct}%">
          <div class="progress-vested" style="width:${vestedPct}%"></div>
          <div class="progress-released" style="width:${releasedPct}%"></div>
        </div>
        <span class="muted">${vestedPct}% vested</span>
      </td>
      <td>${fmtToken(row.total, decimals)}</td>
      <td>${fmtToken(row.vested, decimals)}</td>
      <td>${fmtToken(row.released, decimals)}</td>
      <td><strong>${fmtToken(row.releasable, decimals)}</strong></td>
      <td class="muted">
        cliff ${row.cliff.toString()}s / dur ${row.duration.toString()}s
        ${row.revoked ? `<br/>revokedAt ${row.revokedAt.toString()}` : ""}
      </td>
      <td class="actions-cell"></td>
    `;

    const actionsCell = tr.querySelector(".actions-cell") as HTMLTableCellElement;

    const releaseBtn = document.createElement("button");
    releaseBtn.type = "button";
    releaseBtn.className = "btn btn-xs btn-primary";
    releaseBtn.textContent = "Release";
    releaseBtn.disabled = row.releasable === 0n;
    releaseBtn.addEventListener("click", () => handleRelease(row.id));
    actionsCell.appendChild(releaseBtn);

    if (row.revocable && !row.revoked) {
      const revokeBtn = document.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.className = "btn btn-xs btn-danger";
      revokeBtn.textContent = "Revoke";
      revokeBtn.title = isOwner ? "Revoke unvested tokens" : "Owner only";
      revokeBtn.addEventListener("click", () => handleRevoke(row.id));
      actionsCell.appendChild(revokeBtn);
    }

    tbody.appendChild(tr);
  }
}

async function handleRelease(id: bigint): Promise<void> {
  if (!deployment || !artifacts) return;
  try {
    const account = await ensureConnectedAndCorrectChain();
    const walletClient = getWalletClient();
    log(`Calling release(${id.toString()})...`, "info");
    const hash = await walletClient.writeContract({
      account,
      address: deployment.vaultAddress,
      abi: artifacts.VestingVault.abi,
      functionName: "release",
      args: [id],
    });
    await publicClient.waitForTransactionReceipt({ hash });
    log(`Released schedule #${id.toString()} (tx: ${shortAddr(hash)})`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Release #${id.toString()} failed: ${extractErrorMessage(err)}`, "err");
  }
}

async function handleRevoke(id: bigint): Promise<void> {
  if (!deployment || !artifacts) return;
  try {
    const account = await ensureConnectedAndCorrectChain();
    const walletClient = getWalletClient();
    log(`Calling revoke(${id.toString()})...`, "info");
    const hash = await walletClient.writeContract({
      account,
      address: deployment.vaultAddress,
      abi: artifacts.VestingVault.abi,
      functionName: "revoke",
      args: [id],
    });
    await publicClient.waitForTransactionReceipt({ hash });
    log(`Revoked schedule #${id.toString()} (tx: ${shortAddr(hash)})`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Revoke #${id.toString()} failed: ${extractErrorMessage(err)}`, "err");
  }
}

async function jumpTime(seconds: number): Promise<void> {
  try {
    await rpcCall("evm_increaseTime", [seconds]);
    await rpcCall("evm_mine", []);
    log(`Advanced local chain time by +${seconds}s`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Time jump failed: ${extractErrorMessage(err)}`, "err");
  }
}

function wireEvents(): void {
  el("btn-connect").addEventListener("click", () => {
    connectMetaMask().catch((err) => log(extractErrorMessage(err), "err"));
  });

  el("btn-switch-network").addEventListener("click", () => {
    switchToHardhatNetwork().catch((err) => log(extractErrorMessage(err), "err"));
  });

  el("btn-redeploy").addEventListener("click", () => {
    redeployWithMetaMask().catch((err) => log(extractErrorMessage(err), "err"));
  });

  el("btn-refresh").addEventListener("click", () => {
    refreshAll().catch((err) => log(extractErrorMessage(err), "err"));
  });

  el("btn-clear-log").addEventListener("click", () => {
    el("activity-log").innerHTML = "";
  });

  document.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const secs = Number(btn.dataset.jump ?? 0);
      if (secs > 0) jumpTime(secs);
    });
  });

  el("btn-custom-jump").addEventListener("click", () => {
    const secs = Number(el<HTMLInputElement>("custom-jump").value);
    if (secs > 0) jumpTime(secs);
  });

  document.querySelectorAll<HTMLButtonElement>("[data-addr]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el<HTMLInputElement>("input-beneficiary").value = btn.dataset.addr ?? "";
    });
  });

  el("chip-self").addEventListener("click", () => {
    if (connectedAccount) {
      el<HTMLInputElement>("input-beneficiary").value = connectedAccount;
    } else {
      log("Connect MetaMask first to fill your address.", "err");
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-cliff]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el<HTMLInputElement>("input-cliff").value = btn.dataset.cliff ?? "0";
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-duration]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el<HTMLInputElement>("input-duration").value = btn.dataset.duration ?? "120";
    });
  });

  el<HTMLSelectElement>("input-start-mode").addEventListener("change", (ev) => {
    const val = (ev.target as HTMLSelectElement).value;
    const wrap = el("custom-start-wrap");
    if (val === "custom") {
      wrap.classList.remove("hidden");
      el<HTMLInputElement>("input-custom-start").value = lastBlockTimestamp.toString();
    } else {
      wrap.classList.add("hidden");
    }
  });

  el<HTMLFormElement>("create-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!deployment || !artifacts) return;
    try {
      const account = await ensureConnectedAndCorrectChain();
      const walletClient = getWalletClient();

      const beneficiary = getAddress(el<HTMLInputElement>("input-beneficiary").value.trim());
      const amount = parseUnits(
        el<HTMLInputElement>("input-amount").value.trim(),
        deployment.tokenDecimals,
      );

      const block = await publicClient.getBlock();
      const startMode = el<HTMLSelectElement>("input-start-mode").value;
      let start: bigint;
      if (startMode === "now") {
        start = block.timestamp;
      } else if (startMode === "custom") {
        start = BigInt(el<HTMLInputElement>("input-custom-start").value);
      } else {
        start = block.timestamp + BigInt(startMode);
      }

      const cliff = BigInt(el<HTMLInputElement>("input-cliff").value);
      const duration = BigInt(el<HTMLInputElement>("input-duration").value);
      const revocable = el<HTMLInputElement>("input-revocable").checked;

      log(`Creating schedule for ${shortAddr(beneficiary)}...`, "info");
      const hash = await walletClient.writeContract({
        account,
        address: deployment.vaultAddress,
        abi: artifacts.VestingVault.abi,
        functionName: "createSchedule",
        args: [beneficiary, amount, start, cliff, duration, revocable],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      log(`Schedule created (tx: ${shortAddr(hash)})`, "ok");
      await refreshAll();
    } catch (err) {
      log(`Create schedule failed: ${extractErrorMessage(err)}`, "err");
    }
  });

  el<HTMLFormElement>("fund-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!deployment || !artifacts) return;
    try {
      const account = await ensureConnectedAndCorrectChain();
      const walletClient = getWalletClient();
      const rawAmount = el<HTMLInputElement>("input-fund-amount").value.trim();
      const amount = parseUnits(rawAmount, deployment.tokenDecimals);

      log(`Sending ${rawAmount} TST to vault...`, "info");
      const hash = await walletClient.writeContract({
        account,
        address: deployment.tokenAddress,
        abi: artifacts.TestToken.abi,
        functionName: "transfer",
        args: [deployment.vaultAddress, amount],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      log(`Vault funded with ${rawAmount} TST`, "ok");
      await refreshAll();
    } catch (err) {
      log(`Funding failed: ${extractErrorMessage(err)}`, "err");
    }
  });

  el<HTMLFormElement>("transfer-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!deployment || !artifacts) return;
    try {
      const account = await ensureConnectedAndCorrectChain();
      const walletClient = getWalletClient();
      const to = getAddress(el<HTMLInputElement>("input-transfer-to").value.trim());
      const rawAmount = el<HTMLInputElement>("input-transfer-amount").value.trim();
      const amount = parseUnits(rawAmount, deployment.tokenDecimals);

      log(`Transferring ${rawAmount} TST to ${shortAddr(to)}...`, "info");
      const hash = await walletClient.writeContract({
        account,
        address: deployment.tokenAddress,
        abi: artifacts.TestToken.abi,
        functionName: "transfer",
        args: [to, amount],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      log(`Transferred ${rawAmount} TST to ${shortAddr(to)}`, "ok");
      await refreshAll();
    } catch (err) {
      log(`Transfer failed: ${extractErrorMessage(err)}`, "err");
    }
  });

  el<HTMLFormElement>("withdraw-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!deployment || !artifacts) return;
    try {
      const account = await ensureConnectedAndCorrectChain();
      const walletClient = getWalletClient();
      const inputTo = el<HTMLInputElement>("input-withdraw-to").value.trim();
      const to = inputTo ? getAddress(inputTo) : account;

      log(`Withdrawing unallocated tokens to ${shortAddr(to)}...`, "info");
      const hash = await walletClient.writeContract({
        account,
        address: deployment.vaultAddress,
        abi: artifacts.VestingVault.abi,
        functionName: "withdrawUnallocated",
        args: [to],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      log(`Withdrew unallocated tokens to ${shortAddr(to)}`, "ok");
      await refreshAll();
    } catch (err) {
      log(`Withdraw failed: ${extractErrorMessage(err)}`, "err");
    }
  });

  const eth = (window as EthereumWindow).ethereum;
  if (eth?.on) {
    eth.on("accountsChanged", (accounts) => {
      const list = accounts as string[];
      connectedAccount = list[0] ? getAddress(list[0]) : null;
      log(
        connectedAccount
          ? `Switched MetaMask account: ${shortAddr(connectedAccount)}`
          : "MetaMask disconnected",
        "info",
      );
      refreshAll().catch((err) => log(extractErrorMessage(err), "err"));
    });

    eth.on("chainChanged", (chainHex) => {
      walletChainId = parseInt(chainHex as string, 16);
      refreshAll().catch((err) => log(extractErrorMessage(err), "err"));
    });
  }
}

async function init(): Promise<void> {
  wireEvents();
  try {
    await loadMetadata();
    const eth = (window as EthereumWindow).ethereum;
    if (eth) {
      const accounts = (await eth.request({ method: "eth_accounts" })) as string[];
      if (accounts[0]) {
        connectedAccount = getAddress(accounts[0]);
      }
      const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
      walletChainId = parseInt(chainHex, 16);
    }
    await refreshAll();
    log("Workbench ready. Loaded contracts from deployment.json.", "ok");
  } catch (err) {
    log(`Initialization error: ${extractErrorMessage(err)}`, "err");
  }
}

init();
