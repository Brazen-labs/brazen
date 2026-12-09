# Project Structure

Brazen is a monorepo organized into three self-contained packages: **Stellar Soroban smart contracts**, a **Node.js / TypeScript relayer**, and a **Next.js 16 frontend**.

```text
brazen/
├── contracts/                     # Stellar Soroban Rust workspace (soroban-sdk v27)
│   ├── Cargo.toml                 # Workspace manifest
│   ├── source_vault/
│   │   ├── Cargo.toml
│   │   ├── src/lib.rs             # SEP-41 escrow, PaymentRecord storage, pause, sweep, unit tests
│   │   └── test_snapshots/        # Soroban ledger snapshots
│   └── dest_pool/
│       ├── Cargo.toml
│       ├── src/lib.rs             # Replay-protected release, fees, LP management, pause, unit tests
│       └── test_snapshots/        # Soroban ledger snapshots
├── relayer/                       # Node.js / TypeScript settlement API & Soroban RPC client
│   ├── package.json
│   ├── .env.example
│   ├── scripts/
│   │   ├── test-round-trip.ts     # End-to-end Stellar Testnet round-trip check
│   │   └── agent-to-agent-demo.ts # Programmatic Agent A -> Agent B settlement demo
│   └── src/
│       ├── index.ts               # Express server, CORS, 64kb body limit, GET /health
│       ├── chains/
│       │   └── stellar.ts         # Soroban JSON-RPC client, StrKey validation, stroop helpers
│       ├── agent/
│       │   ├── router.ts          # Deterministic route evaluation & fee calculation
│       │   └── explain.ts         # Optional human-readable settlement summary
│       ├── services/
│       │   ├── liquidity.ts       # Destination pool liquidity verification
│       │   ├── relay.ts           # source_vault::deposit & dest_pool::release submission
│       │   └── events.ts          # Soroban getEvents polling watchers
│       └── api/
│           ├── routes.ts          # /networks, /stats, /quote, /pay (Idempotency-Key), /payments, /status/:id
│           └── routes.test.ts     # Offline unit test suite (node:test + tsx)
├── frontend/                      # Next.js 16 + React 19 + Tailwind CSS v4 dApp
│   ├── package.json
│   ├── .env.example
│   ├── lib/
│   │   └── stellar.ts             # Stellar Testnet/Futurenet config, StrKey & stroop helpers
│   └── app/
│       ├── layout.tsx
│       ├── providers.tsx          # Freighter + manual G... Stellar wallet provider
│       ├── page.tsx               # Landing page
│       ├── bridge/page.tsx        # Settlement UI
│       ├── dashboard/page.tsx     # Live Stellar settlement history & filters
│       └── components/            # Nav, Footer, BridgeWidget, ChainSelector, StatusTracker, LiveStatsBar
├── .github/
│   └── workflows/ci.yml           # Automated CI for contracts, relayer, and frontend
├── docs/                          # Architecture, deployment, roadmap & specs
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md
└── LICENSE
```

## Design Principles

- **`contracts/`** is pure Rust (`#![no_std]`) so `cargo test` and `cargo clippy` run cleanly without Node.js.
- **`relayer/`** uses zero-bloat Soroban JSON-RPC over `fetch` and dependency injection (`ApiRouterDeps`) so `npm test` runs offline in under a second.
- **`frontend/`** connects natively to Stellar Freighter (with a manual `G...` Testnet public-key fallback) without heavy EVM wallet stacks.
