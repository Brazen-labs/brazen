# Mainnet Launch Checklist (Stellar Soroban)

This checklist gates deploying Brazen's Soroban smart contracts and relayer to **Stellar Mainnet** (`Public Global Stellar Network ; September 2015`) with real Circle USDC. Nothing should be deployed to mainnet until every box below is verified.

## 1. Smart Contracts (`contracts/`)
- [ ] Independent third-party security audit of `source_vault` and `dest_pool` completed and all Critical/High/Medium findings resolved.
- [ ] `cargo test` and `cargo clippy --all-targets -- -D warnings` pass with zero warnings.
- [ ] WASM binaries built and optimized via `stellar contract optimize` with reproducible build hashes recorded.
- [ ] Contract `owner` set to a multi-signature Stellar governance account (never a single hot key).
- [ ] Replay protection (`ProcessedRef`), pause circuit breakers, `sweep`, and `withdraw_fees` verified on Stellar Testnet end-to-end.
- [ ] Persistent and instance storage TTL bump parameters reviewed against expected mainnet ledger rent.

## 2. Relayer (`relayer/`)
- [ ] Relayer signing key stored in a dedicated KMS/HSM (never plaintext `.env` on disk).
- [ ] Rate limiting, persistent idempotency storage (Redis/PostgreSQL), and structured telemetry/alerting enabled.
- [ ] Dedicated high-availability Soroban RPC endpoints configured with automatic failover.
- [ ] Low-liquidity alerts configured for `dest_pool` balance thresholds.

## 3. Frontend & Operations
- [ ] Production environment variables pointed at Mainnet RPC, Mainnet contract IDs, and Stellar Expert Public explorer.
- [ ] Incident response runbook tested (including emergency `pause()` execution by `owner`).
- [ ] Public security policy (`SECURITY.md`) and bug bounty channel active.
