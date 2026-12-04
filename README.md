# Crypto Learn Vault

Hardhat 3 + TypeScript + Viem workspace with a local interactive frontend for testing `VestingVault` and `TestToken` via MetaMask.

## Quick Start (2 Terminals)

### Terminal 1 — Start the local blockchain
```powershell
npm run node
```
Starts Hardhat JSON-RPC at `http://127.0.0.1:8545` (Chain ID `31337`) with 20 pre-funded ETH accounts.

### Terminal 2 — Compile, auto-deploy, and launch the frontend
```powershell
npm run ui
```
This single command automatically:
1. Compiles `contracts/token.sol` (`TestToken`) and `contracts/VestingVault.sol` (`VestingVault`).
2. Bundles the frontend (`frontend/src/main.ts`).
3. Deploys `TestToken`, deploys `VestingVault(tokenAddress)`, and funds the vault with `100,000 TST`.
4. Starts the web UI at `http://127.0.0.1:3000`.

Open `http://127.0.0.1:3000` in your browser, click **Connect MetaMask**, and test creating schedules, time-traveling (`+30s`, `+5m`, `+1h`, `+1d`, `+30d`), releasing, revoking, and withdrawing unallocated tokens.

---

## Other Useful Commands
* `npm run build` — compile Solidity contracts only
* `npm run deploy:local` — re-deploy `TestToken` + `VestingVault` to the running local node
* `npm test` — run Hardhat tests

## Security Notes
- Default accounts from `npx hardhat node` use publicly known test keys — **never** send real funds to them or use them on Mainnet.
- Never commit `.env` files or personal private keys to GitHub.
