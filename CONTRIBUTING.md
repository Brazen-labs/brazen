# Contributing to Brazen

Thank you for your interest in contributing to **Brazen**! Brazen is an open-source, cross-chain stablecoin settlement protocol built for both human users and autonomous AI agents—combining Stellar Soroban smart contracts, a deterministic Node.js/TypeScript relayer, and a Next.js web dApp.

This guide covers everything you need to set up your environment, understand the codebase, follow our engineering standards, and get your pull request merged smoothly.

---

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Ways to Contribute](#ways-to-contribute)
- [Monorepo Layout](#monorepo-layout)
- [Prerequisites](#prerequisites)
- [Quick Setup](#quick-setup)
- [Environment Variables](#environment-variables)
- [Working in Each Package](#working-in-each-package)
  - [1. Soroban Smart Contracts (`contracts/`)](#1-soroban-smart-contracts-contracts)
  - [2. Relayer (`relayer/`)](#2-relayer-relayer)
  - [3. Frontend (`frontend/`)](#3-frontend-frontend)
- [Git Workflow & Commit Conventions](#git-workflow--commit-conventions)
- [CI Checks & Pre-PR Checklist](#ci-checks--pre-pr-checklist)
- [Submitting a Pull Request](#submitting-a-pull-request)
- [Review Process](#review-process)
- [Reporting Security Issues](#reporting-security-issues)
- [Resources & Community](#resources--community)

---

## Code of Conduct

All contributors and maintainers are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md). Keep feedback constructive, technical, and respectful.

---

## Ways to Contribute

- **Bug Reports:** Open a [GitHub Issue](https://github.com/Brazen-labs/brazen/issues) with reproduction steps, environment details (OS, Node/Rust versions), expected vs. actual behavior, and logs.
- **Feature Proposals:** Before building large changes, open an issue describing the problem, proposed API/contract design, and trade-offs so maintainers can align early.
- **Code & Tests:** Fix bugs, harden smart contracts, expand relayer or frontend test coverage, or improve UI/UX.
- **Documentation:** Clarify architecture docs, endpoint examples, or onboarding guides.

---

## Monorepo Layout

```text
brazen/
├── contracts/                  # Stellar Soroban smart contracts (Rust workspace, SDK v27)
│   ├── source_vault/           # Source escrow contract (SEP-41 deposits, pause, sweep, payment records)
│   └── dest_pool/              # Destination liquidity pool (replay-protected releases, fee & LP controls)
├── relayer/                    # Node.js / TypeScript settlement API & routing engine
│   └── src/
│       ├── agent/              # Deterministic route evaluation & explanation helpers
│       ├── api/                # Express routes (/health, /quote, /pay, /payments, /status/:id) & unit tests
│       ├── chains/             # Viem chain clients & contract bindings
│       └── services/           # On-chain deposit & release execution
├── frontend/                   # Next.js 16 + React 19 + Tailwind CSS v4 + Wagmi / RainbowKit dApp
│   ├── app/                    # App Router pages (/, /bridge, /dashboard) & UI components
│   ├── lib/                    # Chain definitions & client helpers
│   └── scripts/                # Postinstall scripts (e.g., @x402 stubs)
├── .github/
│   ├── workflows/ci.yml        # Automated CI for contracts, relayer, and frontend
│   └── PULL_REQUEST_TEMPLATE.md
├── docs/                       # Architecture, Soroban specs, roadmap & tech stack docs
├── CONTRIBUTING.md             # This guide
├── CODE_OF_CONDUCT.md
└── SECURITY.md
```

---

## Prerequisites

Make sure the following tools are installed locally:

| Tool | Minimum Version | Notes |
| --- | --- | --- |
| **Rust** | Stable (1.80+) | `rustup update stable` |
| **WASM Target** | `wasm32-unknown-unknown` | `rustup target add wasm32-unknown-unknown` |
| **Clippy & Rustfmt** | Matching Rust toolchain | `rustup component add clippy rustfmt` |
| **Stellar CLI** *(optional)* | Latest | Required for WASM optimization & local Soroban deployment (`cargo install --locked stellar-cli --features opt`) |
| **Node.js** | v20 LTS+ | Required for `relayer/` and `frontend/` |
| **npm** | v10+ | Ships with Node.js 20+ |

---

## Quick Setup

1. **Fork and clone** the repository:
   ```bash
   git clone https://github.com/<your-username>/brazen.git
   cd brazen
   git remote add upstream https://github.com/Brazen-labs/brazen.git
   ```

2. **Verify Soroban smart contracts:**
   ```bash
   cd contracts
   cargo test
   cargo clippy --all-targets -- -D warnings
   cd ..
   ```

3. **Install and test the relayer:**
   ```bash
   cd relayer
   npm ci
   cp .env.example .env
   npm run build
   npm test
   cd ..
   ```

4. **Install, lint, and build the frontend:**
   ```bash
   cd frontend
   npm ci
   npm run lint
   npm run build
   cd ..
   ```

> **Note (`frontend/`):** `npm ci` runs `scripts/install-x402-stubs.mjs` automatically via `postinstall` to stub unpublished `@x402/*` transitive dependencies required by `@coinbase/cdp-sdk`. Do not bypass `postinstall` scripts.

---

## Environment Variables

Never commit `.env`, `.env.local`, private keys, or API tokens.

### Relayer (`relayer/.env`)

Copy `relayer/.env.example` to `relayer/.env`. Key variables:

| Variable | Description |
| --- | --- |
| `PRIVATE_KEY` | Relayer signer private key (`0x...`) |
| `SEPOLIA_RPC_URL` | Ethereum Sepolia RPC endpoint |
| `BASE_SEPOLIA_RPC_URL` | Base Sepolia RPC endpoint |
| `HSK_RPC_URL` | HSK Chain Testnet RPC endpoint |
| `SOURCE_VAULT_ADDRESS` | Sepolia `SourceVault` contract address |
| `BASE_SEPOLIA_SOURCE_VAULT_ADDRESS` | Base Sepolia `SourceVault` contract address |
| `DEST_POOL_ADDRESS` | HSK Testnet `DestPool` contract address |
| `SEPOLIA_USDC_ADDRESS` | Sepolia USDC token address |
| `BASE_SEPOLIA_USDC_ADDRESS` | Base Sepolia USDC token address |
| `HSK_TOKEN_ADDRESS` | HSK Testnet USDC token address |
| `ANTHROPIC_API_KEY` | *(Optional)* Used for natural-language route explanations |
| `PORT` | HTTP server port (default: `3001`) |

### Frontend (`frontend/.env.local`)

| Variable | Description |
| --- | --- |
| `NEXT_PUBLIC_RELAYER_API_URL` | Base URL of the running relayer (e.g., `http://localhost:3001`) |
| `NEXT_PUBLIC_SOURCE_VAULT_ADDRESS` | Sepolia `SourceVault` address |
| `NEXT_PUBLIC_SEPOLIA_USDC_ADDRESS` | Sepolia USDC address |
| `NEXT_PUBLIC_BASE_SEPOLIA_SOURCE_VAULT_ADDRESS` | Base Sepolia `SourceVault` address |
| `NEXT_PUBLIC_BASE_SEPOLIA_USDC_ADDRESS` | Base Sepolia USDC address |
| `NEXT_PUBLIC_HSK_TOKEN_ADDRESS` | HSK Testnet USDC address |

---

## Working in Each Package

### 1. Soroban Smart Contracts (`contracts/`)

#### Common Commands

```bash
cd contracts

# Run all unit tests (source_vault + dest_pool)
cargo test

# Lint strictly (warnings fail CI)
cargo clippy --all-targets -- -D warnings

# Check formatting
cargo fmt --check

# Build release WASM binaries
cargo build --target wasm32-unknown-unknown --release
```

#### Contract Engineering & Security Standards

When modifying `source_vault` or `dest_pool`, uphold these invariants:

- **Authorization:** Every privileged or fund-moving entrypoint must call `require_auth()` on the appropriate actor (`payer`, `relayer`, or `owner`).
- **Replay Protection:** `dest_pool::release` marks each `source_ref` (`BytesN<32>`) in persistent storage (`DataKey::ProcessedRef`) **before** transferring funds (Checks-Effects-Interactions). Never allow duplicate `source_ref` settlement.
- **Checked Arithmetic:** Always use `checked_mul`, `checked_add`, and `checked_sub` and return `Error::MathOverflow` on overflow.
- **Storage TTL Management:** Extend instance and persistent storage TTLs (`extend_ttl`) on state writes so live records and replay guards do not expire prematurely.
- **Backwards-Compatible Events & Snapshots:** Preserve existing event topic names (`pay_req`, `released`, etc.) unless coordinated with relayer indexing. If Soroban test snapshots under `test_snapshots/` change due to new tests or storage layouts, verify the diff and include updated snapshots in your commit.
- **Tests Required:** Every new entrypoint, error path, and governance rule must have unit tests covering both success and failure cases.

---

### 2. Relayer (`relayer/`)

#### Common Commands

```bash
cd relayer

# Start development server with hot reload
npm run dev

# Type-check & compile to dist/
npm run build

# Run offline unit tests (Node built-in test runner + tsx)
npm test
```

#### API & Testing Conventions

- **Endpoints:**
  - `GET /health` — liveness, uptime, and supported chain IDs
  - `POST /quote` — dry-run route evaluation (returns `200` if viable, `422` if not)
  - `POST /pay` — submit a cross-chain payment (`202` accepted, `200` on idempotent replay, `409` on `Idempotency-Key` payload conflict, `400` on validation error, `422` if non-viable)
  - `GET /payments` — list recent payments (supports `payer`, `recipient`, `state`, `limit` query params)
  - `GET /status/:id` — fetch single payment status (`200` or `404`)
- **Offline Testability:** Keep route handlers decoupled from live RPC calls via `ApiRouterDeps` in `src/api/routes.ts` so `npm test` runs fast and deterministically in CI without network access or real secrets.
- **BigInt Serialization:** Always serialize `bigint` fields safely (e.g., `toJsonSafe`) before calling `res.json(...)`.

---

### 3. Frontend (`frontend/`)

#### Common Commands

```bash
cd frontend

# Start Next.js dev server at http://localhost:3000
npm run dev

# Run ESLint
npm run lint

# Verify TypeScript + production Next.js build
npm run build
```

#### Frontend Conventions

- Mark interactive wallet/form components with `"use client"` and keep static sections as Server Components.
- Send an `Idempotency-Key` header (such as the EIP-3009 `nonce`) when posting to `/pay`, and handle both `202` (accepted) and `200` (idempotent replay) responses gracefully.
- Validate environment variables and wallet network state before prompting users to sign typed data.
- Avoid introducing hydration mismatches or unhandled promise rejections in wallet interactions.

---

## Git Workflow & Commit Conventions

### Branching

- `main` is always kept releasable and protected by CI.
- Branch off the latest `main` using a descriptive prefix:
  - `feat/<short-description>` — new functionality
  - `fix/<short-description>` — bug fix
  - `refactor/<short-description>` — code restructuring without behavior change
  - `test/<short-description>` — test additions or improvements
  - `docs/<short-description>` — documentation updates
  - `ci/<short-description>` — CI/CD workflow changes

### Conventional Commits

Use [Conventional Commits](https://www.conventionalcommits.org/) with a package scope when applicable:

```text
<type>(<scope>): <imperative summary>
```

Examples:
- `feat(contracts): add replay protection to dest_pool release`
- `fix(relayer): reject mismatched payloads on reused Idempotency-Key`
- `feat(frontend): surface live quote breakdown in BridgeWidget`
- `ci: add GitHub Actions workflow for contracts, relayer, and frontend`
- `docs: expand CONTRIBUTING.md with per-package setup and security rules`

Keep commits small, logical, and focused on a single concern.

---

## CI Checks & Pre-PR Checklist

Every pull request targeting `main` automatically runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml) across three jobs:

1. **`contracts`**: `cargo test` and `cargo clippy --all-targets -- -D warnings`
2. **`relayer`**: `npm ci`, `npm run build`, and `npm test`
3. **`frontend`**: `npm ci`, `npm run lint`, and `npm run build`

Before pushing, run the checks for every package you touched:

- [ ] `cd contracts && cargo fmt --check && cargo test && cargo clippy --all-targets -- -D warnings`
- [ ] `cd relayer && npm run build && npm test`
- [ ] `cd frontend && npm run lint && npm run build`
- [ ] No secrets, `.env` files, or debug artifacts staged in `git status`
- [ ] Docs and tests updated to match any API, contract, or UI changes

---

## Submitting a Pull Request

1. Rebase or merge the latest `upstream/main` into your branch so there are no conflicts.
2. Push your branch to your fork (or the repo if you have write access).
3. Open a Pull Request against `main` and fill out the [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md):
   - Summarize **what** changed and **why**.
   - Link related issues (e.g., `Closes #42`).
   - Include local test/build output and screenshots for UI changes.
4. Keep PRs focused—split unrelated refactors or multi-package features into separate PRs when practical.

---

## Review Process

- Maintainers review PRs for correctness, security, test coverage, and adherence to repo conventions.
- All CI checks must be green before merge.
- Respond to review comments with follow-up commits (or explain trade-offs clearly) and re-request review when ready.

---

## Reporting Security Issues

**Do not** report security vulnerabilities in public GitHub issues or pull requests. Please follow the private disclosure process in [SECURITY.md](SECURITY.md).

---

## Resources & Community

- [README.md](README.md) — Project overview and quick start
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Protocol architecture and trust model
- [docs/SOROBAN_ARCHITECTURE.md](docs/SOROBAN_ARCHITECTURE.md) — Soroban contract specifications and events
- [docs/SMART_CONTRACTS.md](docs/SMART_CONTRACTS.md) — Contract interfaces and network details
- [docs/CONTRIBUTING_GUIDE.md](docs/CONTRIBUTING_GUIDE.md) — Local Stellar sandbox and CLI deployment notes
- [GitHub Issues](https://github.com/Brazen-labs/brazen/issues) — Bug tracker and feature discussions
