# Deployment Guide (Stellar Soroban)

This guide covers deploying Brazen's Soroban contracts, relayer, and frontend on **Stellar Testnet**.

## Prerequisites

- [ ] Rust stable (`1.80+`) with `wasm32-unknown-unknown` target
- [ ] Stellar CLI (`cargo install --locked stellar-cli --features opt`)
- [ ] Node.js `v20+`
- [ ] Funded Stellar Testnet accounts (owner + relayer) via Friendbot (`https://friendbot.stellar.org`)
- [ ] Stellar Testnet Soroban RPC: `https://soroban-testnet.stellar.org`

---

## 1. Build & Optimize Soroban Contracts

```bash
cd contracts
cargo test
cargo build --target wasm32-unknown-unknown --release

stellar contract optimize --wasm target/wasm32-unknown-unknown/release/brazen_source_vault.wasm
stellar contract optimize --wasm target/wasm32-unknown-unknown/release/brazen_dest_pool.wasm
```

## 2. Deploy Contracts to Stellar Testnet

```bash
# Deploy source_vault
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/brazen_source_vault.optimized.wasm \
  --source <OWNER_IDENTITY> \
  --network testnet

# Deploy dest_pool
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/brazen_dest_pool.optimized.wasm \
  --source <OWNER_IDENTITY> \
  --network testnet
```

Initialize both contracts with the SEP-41 USDC contract ID, relayer public key, owner public key, and fee (`50` = 0.50%), then fund `dest_pool` via `add_liquidity`.

## 3. Run the Relayer

```bash
cd relayer
npm ci
cp .env.example .env
# Fill in SOURCE_VAULT_CONTRACT_ID, DEST_POOL_CONTRACT_ID, STELLAR_USDC_CONTRACT_ID, RELAYER_SECRET_KEY
npm run build
npm test
npm start
```

## 4. Deploy the Frontend

```bash
cd frontend
npm ci
cp .env.example .env.local
# Fill in NEXT_PUBLIC_RELAYER_API_URL and contract IDs
npm run lint
npm run build
npm start
```

For Vercel deployments, set the root directory to `frontend` and configure the `NEXT_PUBLIC_*` variables from `frontend/.env.example`.
