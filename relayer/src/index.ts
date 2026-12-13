import "dotenv/config";
import express from "express";
import { createApiRouter, SUPPORTED_SOURCE_CHAIN_IDS } from "./api/routes.js";
import { createRateLimiter } from "./api/rate-limit.js";
import { DEST_CHAIN_ID } from "./agent/router.js";
import { FilePaymentStore, MemoryPaymentStore, type PaymentStore } from "./services/store.js";
import { PostgresPaymentStore } from "./services/postgres-store.js";
import {
  watchStellarDestPoolReleases,
  watchStellarFuturenetDeposits,
  watchStellarTestnetDeposits,
} from "./services/events.js";

const startedAt = Date.now();
const app = express();
app.use(express.json({ limit: "64kb" }));

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

const storeBackend: "postgres" | "file" | "memory" = process.env.DATABASE_URL
  ? "postgres"
  : process.env.PAYMENT_STORE_PATH
    ? "file"
    : "memory";

const store: PaymentStore = process.env.DATABASE_URL
  ? new PostgresPaymentStore(process.env.DATABASE_URL)
  : process.env.PAYMENT_STORE_PATH
    ? new FilePaymentStore(process.env.PAYMENT_STORE_PATH)
    : new MemoryPaymentStore();

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    network: "stellar",
    storeBackend,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    supportedSourceChains: SUPPORTED_SOURCE_CHAIN_IDS,
    destChainId: DEST_CHAIN_ID,
  });
});

const rateLimitMax = Number(process.env.RATE_LIMIT_MAX ?? 120);
const rateLimitWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
app.use(createRateLimiter({ max: rateLimitMax, windowMs: rateLimitWindowMs }));

app.use(createApiRouter({ store }));

const port = Number(process.env.PORT ?? 3001);

async function start() {
  if (store.init) {
    await store.init();
  }

  const server = app.listen(port, () => {
    console.log(`Brazen Stellar relayer listening on port ${port} (store=${storeBackend})`);

    watchStellarTestnetDeposits((event) => {
      console.log(
        `[soroban:testnet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
      );
    }, store);

    watchStellarFuturenetDeposits((event) => {
      console.log(
        `[soroban:futurenet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
      );
    }, store);

    watchStellarDestPoolReleases((event) => {
      console.log(
        `[soroban:dest] dest_pool event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
      );
    }, store);
  });

  const shutdown = async () => {
    server.close();
    if (store.close) {
      await store.close();
    }
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

void start().catch((error) => {
  console.error("Failed to start Brazen Stellar relayer:", error);
  process.exit(1);
});
