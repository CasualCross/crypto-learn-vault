# Crypto Learn Vault

Hardhat 3 + TypeScript + Viem workspace for learning Solidity smart contracts with a local blockchain and MetaMask.

## Quick Start

### 1. Compile contracts
```powershell
npm run build
```

### 2. Run tests
```powershell
npm test
```

### 3. Run local blockchain (for MetaMask) and deploy
Terminal 1 — start the local Hardhat node (`http://127.0.0.1:8545`, Chain ID `31337`):
```powershell
npm run node
```

Terminal 2 — deploy `Counter` to your running local node:
```powershell
npm run deploy:local
```

Or deploy using Hardhat Ignition:
```powershell
npx hardhat ignition deploy --network localhost ignition/modules/Counter.ts
```

## Security Notes
- Default accounts from `npx hardhat node` use publicly known test keys — **never** send real funds to them or use them on Mainnet.
- Never commit `.env` files or personal private keys to GitHub.
