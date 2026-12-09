# Contributing to Brazen

Thank you for your interest in contributing to **Brazen**!

Brazen is an open-source, cross-chain stablecoin settlement protocol designed for two kinds of payers: **humans** bridging funds through a web dApp and **autonomous AI agents** settling payments programmatically over HTTP. It combines **Stellar Soroban smart contracts** (`contracts/`), a **Node.js / TypeScript relayer & routing API** (`relayer/`), and a **Next.js 16 web dApp** (`frontend/`).

This handbook is the complete reference for setting up your environment, understanding each subsystem's invariants, running tests, avoiding common pitfalls, and submitting pull requests that get merged quickly.

---

## Table of Contents

1. [Code of Conduct](#1-code-of-conduct)
2. [How You Can Contribute](#2-how-you-can-contribute)
3. [Repository Architecture](#3-repository-architecture)
4. [Prerequisites & Toolchain](#4-prerequisites--toolchain)
5. [Local Environment Setup](#5-local-environment-setup)
6. [Environment Variables Reference](#6-environment-variables-reference)
7. [Subsystem Deep Dives](#7-subsystem-deep-dives)
   - [7.1 Soroban Smart Contracts (`contracts/`)](#71-soroban-smart-contracts-contracts)
   - [7.2 Relayer & Routing API (`relayer/`)](#72-relayer--routing-api-relayer)
   - [7.3 Web Frontend (`frontend/`)](#73-web-frontend-frontend)
8. [Running the Full Stack Locally](#8-running-the-full-stack-locally)
9. [Git Workflow, Branching & Commit Style](#9-git-workflow-branching--commit-style)
10. [CI Pipeline & Pre-PR Verification Checklist](#10-ci-pipeline--pre-pr-verification-checklist)
11. [Pull Request Guidelines & Review Process](#11-pull-request-guidelines--review-process)
12. [Troubleshooting & Common Pitfalls](#12-troubleshooting--common-pitfalls)
13. [Security Vulnerability Disclosure](#13-security-vulnerability-disclosure)
14. [Additional Documentation & Community](#14-additional-documentation--community)

---

## 1. Code of Conduct

All contributors, reviewers, and community members are expected to abide by the [Code of Conduct](CODE_OF_CONDUCT.md). Keep discussions constructive, evidence-based, and respectful.

---

## 2. How You Can Contribute

| Contribution Type | Where to Start |
| --- | --- |
| **Good First Issues** | Look for issues labeled `good first issue` or `help wanted` in [GitHub Issues](https://github.com/Brazen-labs/brazen/issues). |
| **Bug Reports** | Open an issue with OS, Rust/Node versions, exact reproduction steps, expected vs. actual behavior, and relevant logs or tx hashes. |
| **Feature Proposals / RFCs** | Before implementing large protocol, contract, or API changes, open an issue outlining the motivation, proposed interface, security impact, and migration path. |
| **Smart Contract Hardening** | Improve Soroban contract invariants, fuzz/unit test coverage, gas/footprint optimization, or storage TTL handling. |
| **Relayer & Agent Rails** | Add chain adapters, improve route evaluation, harden idempotency/retry semantics, or expand offline test coverage. |
| **Frontend UX** | Improve wallet/network flows, accessibility, responsive layout, quote previews, or settlement status tracking. |
| **Documentation** | Fix stale instructions, add worked examples, or clarify architecture diagrams. |

---

## 3. Repository Architecture

```text
brazen/
├── contracts/                      # Stellar Soroban Rust workspace (soroban-sdk v27)
│   ├── Cargo.toml                  # Workspace manifest (source_vault + dest_pool)
│   ├── source_vault/
│   │   ├── src/lib.rs              # Escrow vault: deposits, PaymentRecord storage, pause, sweep, governance
│   │   └── test_snapshots/         # Soroban ledger test snapshots
│   └── dest_pool/
│       ├── src/lib.rs              # Liquidity pool: replay-protected release, fees, LP add/withdraw, pause
│       └── test_snapshots/         # Soroban ledger test snapshots
├── relayer/                        # Node.js / TypeScript settlement daemon & HTTP API
│   ├── package.json                # ESM package ("type": "module"), build + node:test scripts
│   ├── .env.example                # Reference environment configuration
│   └── src/
│       ├── index.ts                # Express server, 64kb JSON limit, CORS, GET /health
│       ├── agent/
│       │   ├── router.ts           # Deterministic route evaluation & fee computation (computeFee, decideRoute)
│       │   └── explain.ts          # Optional human-readable route explanation
│       ├── api/
│       │   ├── routes.ts           # /quote, /pay (Idempotency-Key), /payments, /status/:id + ApiRouterDeps
│       │   └── routes.test.ts      # Offline unit test suite (node:test + tsx)
│       ├── chains/
│       │   └── stellar.ts          # Stellar Soroban JSON-RPC client, StrKey validation & stroop formatting
│       └── services/               # Soroban source_vault deposit, dest_pool release & getEvents watchers
├── frontend/                       # Next.js 16 + React 19 + Tailwind CSS v4 + Stellar Freighter Wallet
│   ├── app/
│   │   ├── page.tsx                # Landing page
│   │   ├── bridge/page.tsx         # Interactive Stellar Soroban settlement flow
│   │   ├── dashboard/page.tsx      # Live Stellar settlement history & filters
│   │   └── components/             # BridgeWidget, ChainSelector, WalletConnectButton, StatusTracker
│   ├── lib/
│   │   └── stellar.ts              # Stellar Testnet/Futurenet config, StrKey validation & stroop helpers
│   └── scripts/
│       └── install-x402-stubs.mjs  # Postinstall stub for unpublished @x402/* transitive deps
├── .github/
│   ├── workflows/ci.yml            # Automated CI (contracts, relayer, frontend)
│   └── PULL_REQUEST_TEMPLATE.md
├── docs/                           # Architecture, Soroban specs, smart contract specs, roadmap
├── CONTRIBUTING.md                 # This contributor handbook
├── CODE_OF_CONDUCT.md
└── SECURITY.md
```

---

## 4. Prerequisites & Toolchain

Install the following before working on the repository:

| Tool | Required Version | Install / Verify Command |
| --- | --- | --- |
| **Rust** | Stable 1.80+ | `rustup update stable && rustc --version` |
| **WASM Target** | `wasm32-unknown-unknown` | `rustup target add wasm32-unknown-unknown` |
| **Clippy & Rustfmt** | Matching toolchain | `rustup component add clippy rustfmt` |
| **Stellar CLI** *(optional)* | Latest | `cargo install --locked stellar-cli --features opt && stellar --version` |
| **Node.js** | v20 LTS or newer | `node -v` |
| **npm** | v10+ | `npm -v` |
| **Docker** *(optional)* | Latest | Only needed for local Soroban standalone sandbox testing |

---

## 5. Local Environment Setup

### 1. Fork, Clone & Configure Remotes

```bash
git clone https://github.com/<your-username>/brazen.git
cd brazen
git remote add upstream https://github.com/Brazen-labs/brazen.git
git fetch upstream
```

### 2. Verify All Three Packages

```bash
# 1. Smart contracts (unit tests + strict clippy)
cd contracts
cargo test
cargo clippy --all-targets -- -D warnings
cd ..

# 2. Relayer (clean install + TypeScript build + offline unit tests)
cd relayer
npm ci
cp .env.example .env
npm run build
npm test
cd ..

# 3. Frontend (clean install + ESLint + production Next.js build)
cd frontend
npm ci
npm run lint
npm run build
cd ..
```

> **Important (`frontend/`):** `npm ci` runs `node scripts/install-x402-stubs.mjs` via `postinstall`. Do **not** pass `--ignore-scripts`, or `@coinbase/cdp-sdk` imports will fail to resolve `@x402/*`.

---

## 6. Environment Variables Reference

Never commit `.env`, `.env.local`, private keys, mnemonic phrases, or API keys.

### Relayer (`relayer/.env`)

Copy `relayer/.env.example` to `relayer/.env` and populate the values:

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `STELLAR_TESTNET_RPC_URL` | Yes | `https://soroban-testnet.stellar.org` | Stellar Testnet Soroban RPC endpoint |
| `STELLAR_TESTNET_PASSPHRASE` | No | `Test SDF Network ; September 2015` | Stellar Testnet network passphrase |
| `STELLAR_FUTURENET_RPC_URL` | No | `https://rpc-futurenet.stellar.org` | Stellar Futurenet Soroban RPC endpoint |
| `STELLAR_FUTURENET_PASSPHRASE` | No | `Test SDF Future Network ; October 2022` | Stellar Futurenet network passphrase |
| `DEST_CHAIN_ID` | No | `1001` | Destination Stellar network (`1001` = Testnet, `1002` = Futurenet) |
| `DEST_FEE_BPS` | No | `50` | Protocol fee in basis points (`50` = 0.50%) |
| `SOURCE_VAULT_CONTRACT_ID` | Yes | `C...` | Deployed Stellar Testnet `source_vault` contract ID |
| `FUTURENET_SOURCE_VAULT_CONTRACT_ID` | No | `C...` | Deployed Stellar Futurenet `source_vault` contract ID |
| `DEST_POOL_CONTRACT_ID` | Yes | `C...` | Deployed Stellar `dest_pool` contract ID |
| `STELLAR_USDC_CONTRACT_ID` | Yes | `C...` | SEP-41 USDC token contract ID |
| `RELAYER_SECRET_KEY` | Yes | `S...` | Relayer Stellar secret key (never commit) |
| `ANTHROPIC_API_KEY` | No | *(empty)* | Optional API key for AI-generated settlement explanations |
| `PORT` | No | `3001` | HTTP listen port for the relayer API |

### Frontend (`frontend/.env.local`)

Copy `frontend/.env.example` to `frontend/.env.local`:

| Variable | Required | Example | Purpose |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_RELAYER_API_URL` | Yes | `http://localhost:3001` | Base URL of the Stellar relayer API |
| `NEXT_PUBLIC_STELLAR_TESTNET_RPC_URL` | No | `https://soroban-testnet.stellar.org` | Stellar Testnet Soroban RPC URL |
| `NEXT_PUBLIC_STELLAR_FUTURENET_RPC_URL` | No | `https://rpc-futurenet.stellar.org` | Stellar Futurenet Soroban RPC URL |
| `NEXT_PUBLIC_DEST_CHAIN_ID` | No | `1001` | Destination Stellar network ID |
| `NEXT_PUBLIC_SOURCE_VAULT_CONTRACT_ID` | No | `C...` | Stellar Testnet `source_vault` contract ID |
| `NEXT_PUBLIC_FUTURENET_SOURCE_VAULT_CONTRACT_ID` | No | `C...` | Stellar Futurenet `source_vault` contract ID |
| `NEXT_PUBLIC_DEST_POOL_CONTRACT_ID` | No | `C...` | Stellar `dest_pool` contract ID |
| `NEXT_PUBLIC_STELLAR_USDC_CONTRACT_ID` | No | `C...` | SEP-41 USDC contract ID |

---

## 7. Subsystem Deep Dives

### 7.1 Soroban Smart Contracts (`contracts/`)

The Rust workspace builds two `#![no_std]` Soroban contracts targeting `soroban-sdk` v27:

#### `dest_pool` (`contracts/dest_pool/src/lib.rs`)
- **Role:** Holds pre-funded destination liquidity and releases payouts minus protocol fees to the payer-specified recipient.
- **Key Entrypoints:** `initialize`, `add_liquidity`, `release`, `is_processed`, `pause`, `unpause`, `set_relayer`, `set_fee_bps`, `transfer_ownership`, `withdraw_fees`, and read-only getters (`get_balance`, `get_fee_bps`, `get_accumulated_fees`, `get_total_released`, `get_release_count`, etc.).
- **Error Codes:** `AlreadyInitialized (1)`, `NotInitialized (2)`, `NotRelayer (3)`, `NotOwner (4)`, `ContractPaused (5)`, `InsufficientLiquidity (6)`, `ZeroAmount (7)`, `FeeTooHigh (8)`, `AlreadyProcessed (9)`, `MathOverflow (10)`.

#### `source_vault` (`contracts/source_vault/src/lib.rs`)
- **Role:** Escrows source-chain SEP-41 deposits, persists `PaymentRecord` entries by monotonic nonce, and emits `pay_req` events for relayer indexing.
- **Key Entrypoints:** `initialize`, `initialize_with_owner`, `deposit`, `get_payment`, `pause`, `unpause`, `is_paused`, `sweep`, `set_relayer`, `transfer_ownership`, and read-only getters (`get_nonce`, `get_owner`, `get_relayer`, `get_balance`, `get_total_deposited`).
- **Error Codes:** `AlreadyInitialized (1)`, `NotInitialized (2)`, `NotRelayer (3)`, `ZeroAmount (4)`, `InvalidRecipient (5)`, `ContractPaused (6)`, `NotOwner (7)`, `InsufficientBalance (8)`, `InvalidChainId (9)`, `PaymentNotFound (10)`, `MathOverflow (11)`.

#### Non-Negotiable Contract Invariants
1. **Checks-Effects-Interactions (CEI) & Replay Protection:** `dest_pool::release` must check `DataKey::ProcessedRef(source_ref)` and persist it **before** invoking `token::Client::transfer`. Never weaken or bypass replay protection.
2. **Strict Authorization:** Every state-changing entrypoint must enforce `require_auth()` on the exact authorized principal (`payer`, `provider`, `relayer`, or `owner`).
3. **Overflow-Safe Math:** Never use unchecked `*`, `+`, or `-` on token amounts or fee calculations; always use `checked_mul`, `checked_add`, and `checked_sub`, returning `Error::MathOverflow`.
4. **TTL Hygiene:** Call `extend_instance(&env)` on instance writes and `extend_ttl(PERSISTENT_LIFETIME_THRESHOLD, PERSISTENT_BUMP_AMOUNT)` on persistent keys (`ProcessedRef`, `Payment(nonce)`) so ledger entries do not expire prematurely.
5. **Event Compatibility:** Keep existing event topic symbols (`pay_req`, `released`, `liq_add`, `swept`, `withdraw`, `relayer`, `fee_set`, `own_set`) backwards-compatible unless coordinated with indexer/relayer changes.
6. **Test Coverage & Snapshots:** Every new entrypoint or error variant must include Soroban unit tests. When adding or updating tests, inspect changes under `contracts/*/test_snapshots/` and commit them alongside the test code.

#### Contract Commands

```bash
cd contracts

# Format check
cargo fmt --check

# Run all unit tests (dest_pool + source_vault)
cargo test

# Strict Clippy (must pass with zero warnings)
cargo clippy --all-targets -- -D warnings

# Compile optimized release WASM binaries
cargo build --target wasm32-unknown-unknown --release

# (Optional) Optimize WASM footprint with Stellar CLI
stellar contract optimize --wasm target/wasm32-unknown-unknown/release/brazen_source_vault.wasm
stellar contract optimize --wasm target/wasm32-unknown-unknown/release/brazen_dest_pool.wasm
```

---

### 7.2 Relayer & Routing API (`relayer/`)

The relayer is an Express + TypeScript (ESM) service communicating with Stellar Soroban JSON-RPC (`src/chains/stellar.ts`) and tested with Node's built-in `node:test` runner + `tsx`.

#### HTTP API Contract

| Method & Path | Purpose | Status Codes |
| --- | --- | --- |
| `GET /health` | Service liveness, `network: "stellar"`, `uptimeSeconds`, `supportedSourceChains` (`[1001, 1002]`), `destChainId` | `200` |
| `POST /quote` | Dry-run route & fee calculation without executing a transfer | `200` (viable), `422` (unviable), `400` (invalid input) |
| `POST /pay` | Submit a Stellar settlement payment (supports `Idempotency-Key` header) | `202` (accepted), `200` (idempotent replay), `409` (key reused with different payload), `422` (unviable), `400` (invalid input) |
| `GET /payments` | List recent payments (filterable by `payer`, `recipient`, `state`, `limit` up to 100) | `200` |
| `GET /status/:id` | Inspect a single payment's current settlement state | `200`, `404` |

#### Example Requests

```bash
# 1. Health check
curl -s http://localhost:3001/health | jq

# 2. Dry-run quote (10 USDC = 100000000 stroops at 7 decimals)
curl -s -X POST http://localhost:3001/quote \
  -H "Content-Type: application/json" \
  -d '{
    "fromChainId": 1001,
    "toChainId": 1001,
    "payer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "recipient": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    "amount": "100000000"
  }' | jq

# 3. Idempotent payment submission (safe to retry with the same Idempotency-Key)
curl -s -X POST http://localhost:3001/pay \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: stellar-pay-001" \
  -d '{
    "fromChainId": 1001,
    "toChainId": 1001,
    "payer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "recipient": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    "amount": "100000000"
  }' | jq

# 4. List recent payments filtered by recipient
curl -s "http://localhost:3001/payments?recipient=GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB&limit=10" | jq
```

#### Relayer Engineering Standards
- **Dependency Injection for Tests:** Keep route handlers testable offline via `ApiRouterDeps` (`decideRoute`, `executePayment`) in `src/api/routes.ts`. Unit tests in `src/api/routes.test.ts` must never make live RPC calls or require real private keys.
- **BigInt Safety:** Wrap responses containing `bigint` values in `toJsonSafe(...)` before calling `res.json(...)`.
- **Bounded Memory:** In-memory stores must remain bounded (`MAX_STORED_PAYMENTS = 1000`) to prevent unbounded heap growth under sustained load.
- **Request Hardening:** Maintain the `64kb` JSON body limit and strict request validation in `validatePayRequest`.

#### Relayer Commands

```bash
cd relayer
npm run dev      # Start dev server with hot reload (tsx watch)
npm run build    # Type-check & emit dist/
npm test         # Run offline unit tests (node --import tsx --test src/**/*.test.ts)
```

---

### 7.3 Web Frontend (`frontend/`)

Built with **Next.js 16 (App Router + Turbopack)**, **React 19**, **Tailwind CSS v4**, and a native **Stellar Freighter Wallet** provider (`app/providers.tsx` + `lib/stellar.ts`).

#### Frontend Engineering Standards
- **Client vs. Server Components:** Keep static marketing/layout components as Server Components and isolate Stellar wallet/form interactivity inside `"use client"` components (e.g., `app/components/BridgeWidget.tsx`).
- **Idempotent Settlement Submissions:** Always send an `Idempotency-Key` header when calling `POST /pay`, and treat both `202` (accepted) and `200` (replayed) as valid submission responses.
- **Stellar Address & Stroop Validation:** Validate `G...` / `C...` StrKey addresses with `isStellarAddress` and parse 7-decimal stroops with `parseStroops` from `lib/stellar.ts`.
- **Zero Lint or Type Errors:** Both `npm run lint` (ESLint) and `npm run build` (TypeScript + Next.js production build) must succeed cleanly.

#### Frontend Commands

```bash
cd frontend
npm run dev      # Local dev server at http://localhost:3000
npm run lint     # Run ESLint
npm run build    # Full TypeScript check + production build
```

---

## 8. Running the Full Stack Locally

To test end-to-end changes across relayer + frontend (and optionally a local Soroban standalone node):

1. **Terminal 1 — Relayer:**
   ```bash
   cd relayer
   npm run dev
   # Listening on http://localhost:3001
   ```
2. **Terminal 2 — Frontend:**
   ```bash
   cd frontend
   # Ensure frontend/.env.local sets NEXT_PUBLIC_RELAYER_API_URL=http://localhost:3001
   npm run dev
   # Open http://localhost:3000/bridge
   ```
3. **Terminal 3 *(Optional)* — Local Soroban Standalone Sandbox:**
   ```bash
   docker run --rm -it -p 8000:8000 --name stellar \
     stellar/quickstart:testing --standalone --enable-soroban-rpc
   ```
   See [`docs/CONTRIBUTING_GUIDE.md`](docs/CONTRIBUTING_GUIDE.md) for Stellar CLI network registration and deployment commands.

---

## 9. Git Workflow, Branching & Commit Style

### Branch Naming

Always branch from an up-to-date `main`:

```bash
git checkout main
git pull upstream main
git checkout -b feat/your-short-topic
```

Use clear prefixes:
- `feat/...` — new capability or endpoint
- `fix/...` — bug fix or security patch
- `refactor/...` — structural improvement with no behavior change
- `test/...` — adding or expanding automated tests
- `docs/...` — documentation-only changes
- `ci/...` — GitHub Actions or tooling updates

### Conventional Commits

Follow [Conventional Commits](https://www.conventionalcommits.org/) with a package scope (`contracts`, `relayer`, `frontend`, `ci`, `docs`):

```text
<type>(<scope>): <short imperative description>
```

Good examples:
- `feat(contracts): add replay protection to dest_pool release`
- `fix(relayer): return 409 when Idempotency-Key payload mismatches`
- `feat(frontend): send Idempotency-Key header on bridge pay requests`
- `test(relayer): add offline unit tests for /quote and /payments`
- `ci: run cargo clippy and relayer tests on pull requests`

Keep commits atomic and logical so reviewers can inspect each change cleanly.

---

## 10. CI Pipeline & Pre-PR Verification Checklist

Every push and pull request targeting `main` runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml) with three parallel jobs:

| Job | Working Directory | Commands Executed |
| --- | --- | --- |
| **Soroban Contracts** | `contracts/` | `cargo test` && `cargo clippy --all-targets -- -D warnings` |
| **Relayer** | `relayer/` | `npm ci` && `npm run build` && `npm test` |
| **Frontend** | `frontend/` | `npm ci` && `npm run lint` && `npm run build` |

Before opening or updating a PR, verify every applicable item:

- [ ] **Contracts:** `cd contracts && cargo fmt --check && cargo test && cargo clippy --all-targets -- -D warnings`
- [ ] **Relayer:** `cd relayer && npm run build && npm test`
- [ ] **Frontend:** `cd frontend && npm run lint && npm run build`
- [ ] **Hygiene:** `git status` and `git diff` contain no `.env` files, private keys, or unrelated edits
- [ ] **Docs & Tests:** Added/updated unit tests and updated `README.md` or `docs/` if public behavior changed

---

## 11. Pull Request Guidelines & Review Process

1. **Keep PRs Focused:** Avoid bundling unrelated features or large formatting sweeps with functional changes.
2. **Fill Out the PR Template:** Use [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) to explain:
   - What changed and why
   - Linked issue(s) (e.g., `Closes #14`)
   - Verification commands run and their results
   - Screenshots or recordings for any frontend UI changes
3. **Review Expectations:**
   - All CI checks (`contracts`, `relayer`, `frontend`) must pass before merge.
   - Smart contract changes undergo extra scrutiny for authorization, replay safety, checked math, and storage TTLs.
   - Address review feedback with clear follow-up commits rather than force-pushing over active review threads unless asked to rebase.

---

## 12. Troubleshooting & Common Pitfalls

| Symptom | Cause | Fix |
| --- | --- | --- |
| `cargo clippy` fails with `use of deprecated method Events::publish` | Soroban SDK v27 deprecates `env.events().publish(...)` in favor of `#[contractevent]` | Existing crates intentionally keep `#![allow(deprecated)]` to preserve indexed event tuple formats; do not remove it unless migrating event schemas and relayer indexers together. |
| `cargo test` modifies files in `contracts/*/test_snapshots/` | Soroban SDK automatically updates ledger snapshots when storage keys or test sequences change | Review the snapshot diff to confirm expected storage/event changes, then stage and commit the updated snapshots. |
| `frontend` build fails with `Cannot find module '@x402/...'` | `postinstall` script was skipped (e.g., `--ignore-scripts`) | Run `cd frontend && node scripts/install-x402-stubs.mjs` or re-run `npm ci`. |
| `npm ci` in `frontend/` logs React 19 peer dependency warnings for `use-sync-external-store` | Transitive dependency (`valtio`) declares `react <= 18` peer range | Expected warning under React 19; safe to ignore as long as `npm run lint` and `npm run build` pass. |
| `relayer` rejects `payer` or `recipient` with `400` | Address is not a 56-character Stellar StrKey (`G...` or `C...`) | Pass valid Stellar public keys or contract IDs (e.g., `G...` / `C...`), not `0x...` EVM addresses. |
| Wallet connection fails in `/bridge` | Freighter extension not installed or `NEXT_PUBLIC_RELAYER_API_URL` is unset | Install Freighter or paste a Stellar Testnet `G...` public key in the Connect Stellar popover, and verify `frontend/.env.local`. |

---

## 13. Security Vulnerability Disclosure

**Never** open a public GitHub issue or pull request for security vulnerabilities (especially anything affecting smart contract funds, replay protection, authorization, or relayer key handling).

Follow the private reporting instructions in [SECURITY.md](SECURITY.md).

---

## 14. Additional Documentation & Community

- **[README.md](README.md)** — High-level overview and quick start
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — System architecture, routing, and trust model
- **[docs/SOROBAN_ARCHITECTURE.md](docs/SOROBAN_ARCHITECTURE.md)** — Soroban contract design and event schemas
- **[docs/SMART_CONTRACTS.md](docs/SMART_CONTRACTS.md)** — Contract interfaces and network config
- **[docs/CONTRIBUTING_GUIDE.md](docs/CONTRIBUTING_GUIDE.md)** — Local Stellar sandbox and CLI deployment workflow
- **[docs/TECH_STACK.md](docs/TECH_STACK.md)** — Stack choices and rationale
- **[docs/ROADMAP.md](docs/ROADMAP.md)** — Protocol milestones
- **[GitHub Issues](https://github.com/Brazen-labs/brazen/issues)** — Bug reports, proposals, and task tracking
