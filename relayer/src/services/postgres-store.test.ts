import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";
import type { RouteDecision } from "../agent/router.js";
import { createApiRouter, type PayRequestBody } from "../api/routes.js";
import {
  loadInitialMigrationSql,
  PostgresPaymentStore,
  type SqlExecutor,
  type SqlQueryResult,
} from "./postgres-store.js";

const VALID_PAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_RECIPIENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function createMockPgExecutor(): {
  executor: SqlExecutor;
  migrationsExecuted: string[];
  closed: () => boolean;
} {
  const payments = new Map<string, Record<string, unknown>>();
  const idempotency = new Map<string, Record<string, unknown>>();
  const events = new Map<string, Record<string, unknown>>();
  const cursors = new Map<string, number>();
  const migrationsExecuted: string[] = [];
  let isClosed = false;

  const executor: SqlExecutor = {
    async query<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<SqlQueryResult<T>> {
      const normalized = sql.trim();

      if (normalized.includes("CREATE TABLE IF NOT EXISTS")) {
        migrationsExecuted.push(normalized);
        return { rows: [] };
      }

      if (normalized.startsWith("INSERT INTO payments")) {
        const [
          id,
          state,
          payer,
          recipient,
          amount,
          from_chain_id,
          to_chain_id,
          created_at,
          source_tx_hash,
          dest_tx_hash,
          explanation,
          error,
        ] = params;
        payments.set(String(id), {
          id,
          state,
          payer,
          recipient,
          amount,
          from_chain_id,
          to_chain_id,
          created_at,
          source_tx_hash,
          dest_tx_hash,
          explanation,
          error,
        });
        return { rows: [] };
      }

      if (normalized.includes("FROM payments") && normalized.includes("WHERE id = $1")) {
        const row = payments.get(String(params[0]));
        return { rows: row ? ([row] as T[]) : [] };
      }

      if (normalized.includes("FROM payments") && normalized.includes("ORDER BY created_at DESC")) {
        const rows = Array.from(payments.values()).sort(
          (a, b) => Number(b.created_at) - Number(a.created_at),
        );
        return { rows: rows as T[] };
      }

      if (normalized.includes("COUNT(*)::int AS count FROM payments")) {
        return { rows: [{ count: payments.size } as unknown as T] };
      }

      if (normalized.startsWith("INSERT INTO idempotency_keys")) {
        const [key, payment_id, fingerprint, decision_json] = params;
        if (!idempotency.has(String(key))) {
          idempotency.set(String(key), { payment_id, fingerprint, decision_json });
        }
        return { rows: [] };
      }

      if (normalized.includes("FROM idempotency_keys")) {
        const row = idempotency.get(String(params[0]));
        return { rows: row ? ([row] as T[]) : [] };
      }

      if (normalized.startsWith("INSERT INTO indexed_events")) {
        const [event_id, chain_id, contract_id, ledger, tx_hash, topic, value] = params;
        if (!events.has(String(event_id))) {
          events.set(String(event_id), {
            event_id,
            chain_id,
            contract_id,
            ledger,
            tx_hash,
            topic: JSON.parse(String(topic)),
            value,
          });
        }
        return { rows: [] };
      }

      if (normalized.includes("FROM indexed_events")) {
        const limit = Number(params[0] ?? 50);
        const rows = Array.from(events.values())
          .sort((a, b) => Number(b.ledger) - Number(a.ledger))
          .slice(0, limit);
        return { rows: rows as T[] };
      }

      if (normalized.startsWith("INSERT INTO indexer_cursors")) {
        const [chainId, contractId, ledger] = params;
        const key = `${chainId}:${contractId}`;
        const prev = cursors.get(key) ?? 0;
        cursors.set(key, Math.max(prev, Number(ledger)));
        return { rows: [] };
      }

      if (normalized.includes("FROM indexer_cursors")) {
        const key = `${params[0]}:${params[1]}`;
        const last = cursors.get(key);
        return { rows: last !== undefined ? ([{ last_ledger: last }] as unknown as T[]) : [] };
      }

      throw new Error(`Unhandled SQL in mock executor: ${normalized}`);
    },
    async end() {
      isClosed = true;
    },
  };

  return { executor, migrationsExecuted, closed: () => isClosed };
}

function mockDecision(): RouteDecision {
  return {
    viable: true,
    feeBps: 50,
    feeAmount: 500_000n,
    payoutAmount: 99_500_000n,
    sourceLedgerSequence: 120_000,
    destLedgerSequence: 120_001,
    destPoolBalance: 5_000_000_000n,
    destPoolPaused: false,
    estimatedSeconds: 5,
  };
}

describe("PostgresPaymentStore", () => {
  it("loads and runs initial SQL migration cleanly", async () => {
    const sql = loadInitialMigrationSql();
    assert.match(sql, /CREATE TABLE IF NOT EXISTS payments/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS idempotency_keys/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS indexed_events/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS indexer_cursors/);

    const mock = createMockPgExecutor();
    const store = new PostgresPaymentStore(mock.executor);
    await store.init();
    assert.equal(mock.migrationsExecuted.length, 1);
    await store.close();
    assert.equal(mock.closed(), true);
  });

  it("persists payments, revives bigint idempotency decisions, and tracks events/cursors", async () => {
    const mock = createMockPgExecutor();
    const store = new PostgresPaymentStore(mock.executor);
    await store.init();

    await store.setPayment({
      id: "pay-1",
      state: "pending_deposit",
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: "100000000",
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: STELLAR_TESTNET_CHAIN_ID,
      createdAt: 1700000000000,
    });

    await store.setPayment({
      id: "pay-1",
      state: "released",
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: "100000000",
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: STELLAR_TESTNET_CHAIN_ID,
      createdAt: 1700000000000,
      sourceTxHash: "src_hash_1",
      destTxHash: "dest_hash_1",
      explanation: "Settled cleanly",
    });

    const loaded = await store.getPayment("pay-1");
    assert.equal(loaded?.state, "released");
    assert.equal(await store.size(), 1);

    await store.setIdempotency("idem-pg-1", {
      id: "pay-1",
      fingerprint: "fp-1",
      decision: mockDecision(),
    });
    const idem = await store.getIdempotency("idem-pg-1");
    assert.equal(idem?.id, "pay-1");
    assert.equal(idem?.decision.feeAmount, 500_000n);
    assert.equal(idem?.decision.payoutAmount, 99_500_000n);
    assert.equal(idem?.decision.destPoolBalance, 5_000_000_000n);

    await store.recordEvent({
      id: "evt-1",
      chainId: STELLAR_TESTNET_CHAIN_ID,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ledger: 500_001,
      txHash: "tx-abc",
      topic: ["pay_req"],
      value: "xdr-payload",
    });
    const events = await store.listEvents(10);
    assert.equal(events.length, 1);
    assert.equal(events[0].id, "evt-1");
    assert.deepEqual(events[0].topic, ["pay_req"]);

    assert.equal(await store.getCursor(STELLAR_TESTNET_CHAIN_ID, "CAAA"), null);
    await store.setCursor(STELLAR_TESTNET_CHAIN_ID, "CAAA", 500_010);
    await store.setCursor(STELLAR_TESTNET_CHAIN_ID, "CAAA", 500_005); // monotonic: should not regress
    assert.equal(await store.getCursor(STELLAR_TESTNET_CHAIN_ID, "CAAA"), 500_010);
  });

  it("works end-to-end with Express API routes including GET /events", async () => {
    const mock = createMockPgExecutor();
    const store = new PostgresPaymentStore(mock.executor);
    await store.init();

    await store.recordEvent({
      id: "evt-route-1",
      chainId: STELLAR_TESTNET_CHAIN_ID,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ledger: 600_000,
      txHash: "tx-route-1",
      topic: ["released"],
      value: "xdr-val",
    });

    const app = express();
    app.use(express.json());
    app.use(
      "/",
      createApiRouter({
        store,
        decideRoute: async () => mockDecision(),
        executePayment: async () => {},
      }),
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const payload: PayRequestBody = {
        fromChainId: STELLAR_TESTNET_CHAIN_ID,
        toChainId: STELLAR_TESTNET_CHAIN_ID,
        payer: VALID_PAYER,
        recipient: VALID_RECIPIENT,
        amount: "100000000",
      };

      const payRes = await fetch(`${baseUrl}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "pg-http-1" },
        body: JSON.stringify(payload),
      });
      assert.equal(payRes.status, 202);
      const { id } = (await payRes.json()) as { id: string };

      const replayRes = await fetch(`${baseUrl}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "pg-http-1" },
        body: JSON.stringify(payload),
      });
      assert.equal(replayRes.status, 200);
      const replay = (await replayRes.json()) as { id: string; replayed: boolean };
      assert.equal(replay.id, id);
      assert.equal(replay.replayed, true);

      const eventsRes = await fetch(`${baseUrl}/events?limit=10`);
      assert.equal(eventsRes.status, 200);
      const eventsBody = (await eventsRes.json()) as { data: Array<{ id: string }>; total: number };
      assert.equal(eventsBody.total, 1);
      assert.equal(eventsBody.data[0].id, "evt-route-1");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      await store.close();
    }
  });
});
