# Tech Stack

Brazen is built end-to-end on **Stellar Soroban**, **TypeScript**, and **Next.js**.

| Layer | Technology | Why |
| --- | --- | --- |
| **Smart Contracts** | Rust + `soroban-sdk` v27 (`#![no_std]` WASM) | Native Stellar SEP-41 token support, ~5s finality, explicit `require_auth`, built-in persistent/instance TTL storage. |
| **Contract Testing & Linting** | `cargo test` + `cargo clippy --all-targets -- -D warnings` | Fast in-memory Soroban host tests with deterministic ledger snapshots and strict lint enforcement. |
| **Relayer Runtime** | Node.js 20+ / TypeScript (ESM) + Express | Lightweight HTTP API (`/health`, `/networks`, `/stats`, `/quote`, `/pay`, `/payments`, `/status/:id`) with `Idempotency-Key` support. |
| **Chain Communication** | Native Soroban JSON-RPC (`fetch`) | Direct `getLatestLedger`, `getEvents`, and `sendTransaction` calls with zero heavy third-party SDK bloat. |
| **Relayer Tests** | Node built-in `node:test` + `tsx` | Zero external test framework dependencies; offline unit tests via `ApiRouterDeps`. |
| **Route Explanations** | Anthropic Claude Haiku *(optional)* | Natural-language settlement summaries with automatic deterministic fallback when `ANTHROPIC_API_KEY` is unset. |
| **Frontend** | Next.js 16 (App Router + Turbopack), React 19, Tailwind CSS v4 | Fast static prerendering, strict TypeScript checking, and minimal client bundle. |
| **Wallet Integration** | Native Stellar Freighter provider + manual `G...` fallback | Works out of the box with Freighter on Stellar Testnet/Futurenet without EVM wallet dependencies. |
| **CI/CD** | GitHub Actions (`.github/workflows/ci.yml`) | Parallel verification of `contracts`, `relayer`, and `frontend` on every push and PR. |
