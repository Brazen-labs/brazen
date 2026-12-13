import "dotenv/config";
import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { createApiRouter, SUPPORTED_SOURCE_CHAIN_IDS } from "./api/routes.js";
import { createRateLimiter } from "./api/rate-limit.js";
import { DEST_CHAIN_ID } from "./agent/router.js";
import { validateRelayerConfig } from "./config.js";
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
  const incomingId = req.header("x-request-id")?.trim();
  const requestId =
    incomingId && incomingId.length <= 128 && /^[a-zA-Z0-9._-]+$/.test(incomingId)
      ? incomingId
      : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key, X-Request-Id");
  res.setHeader("Access-Control-Expose-Headers", "X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset");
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

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Route not found" });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  void _next;
  if (err instanceof SyntaxError && "status" in err && (err as { status?: number }).status === 400) {
    res.status(400).json({ error: "Invalid JSON payload" });
    return;
  }
  res.status(500).json({ error: "Internal server error" });
});

const port = Number(process.env.PORT ?? 3001);

async function start() {
  const { errors, warnings } = validateRelayerConfig();
  for (const warning of warnings) {
    console.warn(`[config:warn] ${warning}`);
  }
  if (errors.length > 0) {
    throw new Error(`Invalid relayer configuration:\n- ${errors.join("\n- ")}`);
  }

  if (store.init) {
    await store.init();
  }

  const stopWatchers: Array<() => void> = [];

  const server = app.listen(port, () => {
    console.log(`Brazen Stellar relayer listening on port ${port} (store=${storeBackend})`);

    stopWatchers.push(
      watchStellarTestnetDeposits((event) => {
        console.log(
          `[soroban:testnet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
        );
      }, store),
      watchStellarFuturenetDeposits((event) => {
        console.log(
          `[soroban:futurenet] source_vault event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
        );
      }, store),
      watchStellarDestPoolReleases((event) => {
        console.log(
          `[soroban:dest] dest_pool event contract=${event.contractId} ledger=${event.ledger} tx=${event.txHash}`,
        );
      }, store),
    );
  });

  const shutdown = async () => {
    for (const stop of stopWatchers) {
      stop();
    }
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
