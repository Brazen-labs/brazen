import "dotenv/config";
import express from "express";
import { createApiRouter, SUPPORTED_SOURCE_CHAIN_IDS } from "./api/routes.js";
import { createRateLimiter } from "./api/rate-limit.js";
import { DEST_CHAIN_ID } from "./agent/router.js";
import { FilePaymentStore, MemoryPaymentStore } from "./services/store.js";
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

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    network: "stellar",
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    supportedSourceChains: SUPPORTED_SOURCE_CHAIN_IDS,
    destChainId: DEST_CHAIN_ID,
  });
});

const rateLimitMax = Number(process.env.RATE_LIMIT_MAX ?? 120);
const rateLimitWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
app.use(createRateLimiter({ max: rateLimitMax, windowMs: rateLimitWindowMs }));

const store = process.env.PAYMENT_STORE_PATH
  ? new FilePaymentStore(process.env.PAYMENT_STORE_PATH)
  : new MemoryPaymentStore();

app.use(createApiRouter({ store }));

const port = Number(process.env.PORT ?? 3001);

app.listen(port, () => {
  console.log(`Brazen Stellar relayer listening on port ${port}`);

  watchStellarTestnetDeposits((event) => {
    console.log(
      `[soroban:testnet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
    );
  });

  watchStellarFuturenetDeposits((event) => {
    console.log(
      `[soroban:futurenet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
    );
  });

  watchStellarDestPoolReleases((event) => {
    console.log(
      `[soroban:dest] dest_pool event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
    );
  });
});
