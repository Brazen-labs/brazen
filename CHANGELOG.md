# Changelog

All notable changes to **Brazen** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/Brazen-labs/brazen/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Brazen-labs/brazen/releases/tag/v0.1.0
