# Changelog

All notable changes to **Brazen** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Typed Soroban Events (`contracts/`):** Migrated all `source_vault` and `dest_pool` events from deprecated `env.events().publish(...)` calls to `#[contractevent]` structs, removed `#![allow(deprecated)]`, and added event-emission tests (#26).
- **Multi-Relayer Governance (`contracts/dest_pool`):** Added owner-governed `add_relayer`, `remove_relayer`, `is_relayer`, `get_relayer_count`, and `release_by_relayer` with persistent TTL renewal and last-relayer protection (#27).
- **PostgreSQL Store & Event Indexer (`relayer/`):** Added `relayer/migrations/001_init.sql`, `PostgresPaymentStore` (activated via `DATABASE_URL`), cursor-resuming Soroban event persistence, `GET /events`, and `storeBackend` in `GET /health` (#28).
- **Relayer & Frontend Hardening:** Added JSON error/404 handlers in the relayer, patched `proxy-addr` and `body-parser` advisories, prevented submitting unviable quotes in `BridgeWidget`, stopped infinite polling with a retry button in `StatusTracker`, and added status filtering + click-to-copy addresses in `/dashboard`.
- **Observability, Readiness & SDK (`relayer/`):** Added `GET /ready`, Prometheus `GET /metrics`, `X-Request-Id` correlation, `offset` pagination on `GET /payments`, Soroban RPC timeouts (`SOROBAN_RPC_TIMEOUT_MS`), multi-stage `relayer/Dockerfile`, root `docker-compose.yml` (PostgreSQL 16 + Relayer), and zero-dependency `BrazenClient` TypeScript SDK (`relayer/src/sdk/client.ts`).
- **Soroban Governance & Preview (`contracts/`):** Added `DestPool::preview_release(amount)` and multi-relayer governance parity (`add_relayer`, `remove_relayer`, `is_relayer`, `get_relayer_count`) in `source_vault`.
- **Frontend Events & XDR Signing (`frontend/`):** Added `Settlements` | `Soroban Events` tab switcher in `/dashboard`, optional Freighter XDR signing panel in `BridgeWidget`, OpenGraph/Twitter metadata, mobile `/dashboard` navigation, and accessibility/resilience polish across `ChainSelector`, `WalletConnectButton`, and `LiveStatsBar`.
- **Relayer Resilience & Webhooks (`relayer/`):** Added exponential backoff retry on transient `429`/`5xx`/network Soroban RPC errors (`SOROBAN_RPC_MAX_RETRIES`), HMAC-SHA256 signed settlement webhook notifications (`SETTLEMENT_WEBHOOK_URL` / `SETTLEMENT_WEBHOOK_SECRET`), and clean SDK barrel exports (`relayer/src/sdk/index.ts`).

## [0.2.0] - 2026-12-10

### Added
- **Relayer Persistent Store (`relayer/src/services/store.ts`):** Pluggable `PaymentStore` interface with atomic `FilePaymentStore` (configured via `PAYMENT_STORE_PATH`) so settlement statuses and `Idempotency-Key` records survive relayer restarts, plus unit tests (12/12 passing).
- **Live Quote Preview (`frontend/app/components/BridgeWidget.tsx`):** Debounced live `POST /quote` integration displaying real-time protocol fee, net payout, estimated finality, and pool viability warnings with automatic offline fallback.
- **Freighter XDR Signing (`frontend/app/providers.tsx`):** Added `signTransaction(xdr, networkPassphrase)` to the Stellar wallet provider.

### Changed
- Upgraded `soroban-sdk` to `30.0.0`, `next` & `eslint-config-next` to `16.5.0` (0 frontend npm audit vulnerabilities), `@anthropic-ai/sdk` to `1.17.0`, and `actions/setup-node` to `v7`.

## [0.1.0] - 2026-12-09

### Added
- **Soroban Smart Contracts (`contracts/`):**
  - `dest_pool`: Replay protection (`DataKey::ProcessedRef`, `Error::AlreadyProcessed`, `is_processed`), persistent and instance TTL extensions, overflow-safe checked arithmetic (`Error::MathOverflow`), `add_liquidity`, `set_fee_bps`, `transfer_ownership`, fee/release accounting, and 6 unit tests.
  - `source_vault`: `initialize_with_owner` (backwards-compatible with `initialize`), persistent `PaymentRecord` storage + `get_payment(nonce)`, `pause`/`unpause`/`is_paused`, `sweep`, `set_relayer`, `transfer_ownership`, `dest_chain_id > 0` validation, and 4 unit tests.
- **Relayer (`relayer/`):**
  - Native Stellar Soroban JSON-RPC client (`src/chains/stellar.ts`) supporting Stellar Testnet (`1001`) and Stellar Futurenet (`1002`), StrKey (`G...`/`C...`) validation, and 7-decimal stroop formatting.
  - HTTP API endpoints: `GET /health`, `GET /networks`, `GET /stats`, `POST /quote`, `POST /pay` (with `Idempotency-Key` replay & `409` conflict protection), `GET /payments`, and `GET /status/:id`.
  - Offline unit test suite (`npm test`, 11 tests) via `node:test` + `tsx`.
- **Frontend (`frontend/`):**
  - Next.js 16 + React 19 + Tailwind CSS v4 dApp with native Stellar Freighter wallet provider and manual `G...` public key fallback.
  - Settlement widget (`BridgeWidget`), live status tracker (`StatusTracker`) with Stellar Expert explorer links, live `LiveStatsBar`, and filterable Stellar settlement dashboard (`/dashboard`).
- **Open-Source Infrastructure & CI/CD:**
  - GitHub Actions CI workflow (`.github/workflows/ci.yml`) running `cargo test`, `cargo clippy --all-targets -- -D warnings`, relayer `build` + `test`, and frontend `lint` + `build`.
  - Comprehensive `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, `LICENSE` (MIT), Dependabot config, `CODEOWNERS`, and `.editorconfig`.

[Unreleased]: https://github.com/Brazen-labs/brazen/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Brazen-labs/brazen/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Brazen-labs/brazen/releases/tag/v0.1.0
