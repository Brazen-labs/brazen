# Roadmap

## Phase 1 — Stellar Soroban Testnet Foundation (Complete)
- SEP-41 USDC escrow in `source_vault` with explicit `recipient` separate from `payer` (agent-to-agent ready from day one).
- Replay-protected (`ProcessedRef`) fast release from pre-funded `dest_pool` on Stellar Testnet with checked math, pause circuit breaker, fee accounting, and TTL extensions.
- Deterministic relayer API (`/health`, `/networks`, `/stats`, `/quote`, `/pay` with `Idempotency-Key`, `/payments`, `/status/:id`) with offline unit tests.
- Next.js 16 dApp with Freighter wallet support, live settlement tracker, and Stellar Expert links.
- Automated GitHub Actions CI across `contracts`, `relayer`, and `frontend`.

## Phase 2 — Production Hardening (In Progress)
- [x] Typed Soroban `#[contractevent]` migration across `source_vault` and `dest_pool` (`soroban-sdk` v30).
- [x] Multi-relayer authorization governance (`add_relayer`, `remove_relayer`, `release_by_relayer`) in `dest_pool`.
- [x] Persistent PostgreSQL payment store & Soroban event indexer (`DATABASE_URL` + SQL migrations, with zero-config memory/file defaults).
- [x] Configurable per-IP rate limiting, `X-Request-Id` correlation, RPC timeouts, and OpenAPI 3.1 specification.
- [ ] Full Freighter XDR transaction building & signing directly in `BridgeWidget`.
- [ ] Automated Soroban testnet integration tests in CI.

## Phase 3 — Stellar Mainnet & Multi-Corridor Expansion
- External smart contract security audit and mainnet launch checklist completion (`docs/MAINNET_CHECKLIST.md`).
- Stellar Mainnet Circle USDC SAC liquidity pools and LP yield accounting.
- Additional agent payment corridors and programmatic SDK packages.
