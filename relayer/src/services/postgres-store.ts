import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import type { RouteDecision } from "../agent/router.js";
import type { PaymentStatus } from "../api/routes.js";
import type { IdempotencyRecord, IndexedEventRecord, PaymentStore } from "./store.js";

export interface SqlQueryResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<SqlQueryResult<T>>;
  end?(): Promise<void>;
}

interface PaymentRow {
  id: string;
  state: PaymentStatus["state"];
  payer: string;
  recipient: string;
  amount: string;
  from_chain_id: number;
  to_chain_id: number;
  created_at: string | number;
  source_tx_hash: string | null;
  dest_tx_hash: string | null;
  explanation: string | null;
  error: string | null;
}

interface IdempotencyRow {
  payment_id: string;
  fingerprint: string;
  decision_json: string | Record<string, unknown>;
}

interface IndexedEventRow {
  event_id: string;
  chain_id: number;
  contract_id: string;
  ledger: number;
  tx_hash: string;
  topic: string[] | string;
  value: string;
}

const BIGINT_DECISION_FIELDS = new Set(["feeAmount", "payoutAmount", "destPoolBalance"]);

function serializeDecision(decision: RouteDecision): string {
  return JSON.stringify(decision, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

function reviveDecision(raw: string | Record<string, unknown>): RouteDecision {
  const json = typeof raw === "string" ? raw : JSON.stringify(raw);
  return JSON.parse(json, (key, value) => {
    if (BIGINT_DECISION_FIELDS.has(key) && typeof value === "string" && /^-?\d+$/.test(value)) {
      return BigInt(value);
    }
    return value;
  }) as RouteDecision;
}

function rowToPayment(row: PaymentRow): PaymentStatus {
  const base = {
    id: row.id,
    payer: row.payer,
    recipient: row.recipient,
    amount: row.amount,
    fromChainId: Number(row.from_chain_id),
    toChainId: Number(row.to_chain_id),
    createdAt: Number(row.created_at),
  };

  if (row.state === "deposit_confirmed") {
    return { ...base, state: "deposit_confirmed", sourceTxHash: row.source_tx_hash ?? "" };
  }
  if (row.state === "released") {
    return {
      ...base,
      state: "released",
      sourceTxHash: row.source_tx_hash ?? "",
      destTxHash: row.dest_tx_hash ?? "",
      explanation: row.explanation ?? "",
    };
  }
  if (row.state === "failed") {
    return { ...base, state: "failed", error: row.error ?? "Unknown error" };
  }
  return { ...base, state: "pending_deposit" };
}

export function loadInitialMigrationSql(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "../../migrations/001_init.sql"),
    join(currentDir, "../../../migrations/001_init.sql"),
  ];
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, "utf8");
    } catch {
      // Try next relative path (src vs dist)
    }
  }
  throw new Error("Could not locate relayer/migrations/001_init.sql");
}

/**
 * Durable PostgreSQL-backed PaymentStore and Soroban event indexer store.
 * Supports injecting a custom SqlExecutor for offline unit tests.
 */
export class PostgresPaymentStore implements PaymentStore {
  private readonly executor: SqlExecutor;

  constructor(connectionStringOrExecutor: string | SqlExecutor) {
    if (typeof connectionStringOrExecutor === "string") {
      this.executor = new Pool({ connectionString: connectionStringOrExecutor });
    } else {
      this.executor = connectionStringOrExecutor;
    }
  }

  async init(): Promise<void> {
    const sql = loadInitialMigrationSql();
    await this.executor.query(sql);
  }

  async close(): Promise<void> {
    if (this.executor.end) {
      await this.executor.end();
    }
  }

  async getPayment(id: string): Promise<PaymentStatus | undefined> {
    const { rows } = await this.executor.query<PaymentRow>(
      `SELECT id, state, payer, recipient, amount, from_chain_id, to_chain_id,
              created_at, source_tx_hash, dest_tx_hash, explanation, error
         FROM payments
        WHERE id = $1`,
      [id],
    );
    return rows[0] ? rowToPayment(rows[0]) : undefined;
  }

  async setPayment(status: PaymentStatus): Promise<void> {
    const sourceTxHash = "sourceTxHash" in status ? status.sourceTxHash : null;
    const destTxHash = "destTxHash" in status ? status.destTxHash : null;
    const explanation = "explanation" in status ? status.explanation : null;
    const error = "error" in status ? status.error : null;

    await this.executor.query(
      `INSERT INTO payments (
         id, state, payer, recipient, amount, from_chain_id, to_chain_id,
         created_at, source_tx_hash, dest_tx_hash, explanation, error, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
       ON CONFLICT (id) DO UPDATE SET
         state = EXCLUDED.state,
         source_tx_hash = EXCLUDED.source_tx_hash,
         dest_tx_hash = EXCLUDED.dest_tx_hash,
         explanation = EXCLUDED.explanation,
         error = EXCLUDED.error,
         updated_at = NOW()`,
      [
        status.id,
        status.state,
        status.payer,
        status.recipient,
        status.amount,
        status.fromChainId,
        status.toChainId,
        status.createdAt,
        sourceTxHash,
        destTxHash,
        explanation,
        error,
      ],
    );
  }

  async listPayments(): Promise<PaymentStatus[]> {
    const { rows } = await this.executor.query<PaymentRow>(
      `SELECT id, state, payer, recipient, amount, from_chain_id, to_chain_id,
              created_at, source_tx_hash, dest_tx_hash, explanation, error
         FROM payments
        ORDER BY created_at DESC`,
    );
    return rows.map(rowToPayment);
  }

  async getIdempotency(key: string): Promise<IdempotencyRecord | undefined> {
    const { rows } = await this.executor.query<IdempotencyRow>(
      `SELECT payment_id, fingerprint, decision_json
         FROM idempotency_keys
        WHERE key = $1`,
      [key],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.payment_id,
      fingerprint: row.fingerprint,
      decision: reviveDecision(row.decision_json),
    };
  }

  async setIdempotency(key: string, record: IdempotencyRecord): Promise<void> {
    await this.executor.query(
      `INSERT INTO idempotency_keys (key, payment_id, fingerprint, decision_json)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [key, record.id, record.fingerprint, serializeDecision(record.decision)],
    );
  }

  async size(): Promise<number> {
    const { rows } = await this.executor.query<{ count: string | number }>(
      `SELECT COUNT(*)::int AS count FROM payments`,
    );
    return Number(rows[0]?.count ?? 0);
  }

  async recordEvent(event: IndexedEventRecord): Promise<void> {
    await this.executor.query(
      `INSERT INTO indexed_events (event_id, chain_id, contract_id, ledger, tx_hash, topic, value)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        event.id,
        event.chainId,
        event.contractId,
        event.ledger,
        event.txHash,
        JSON.stringify(event.topic),
        event.value,
      ],
    );
  }

  async listEvents(limit = 50): Promise<IndexedEventRecord[]> {
    const { rows } = await this.executor.query<IndexedEventRow>(
      `SELECT event_id, chain_id, contract_id, ledger, tx_hash, topic, value
         FROM indexed_events
        ORDER BY ledger DESC, event_id DESC
        LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.event_id,
      chainId: Number(row.chain_id),
      contractId: row.contract_id,
      ledger: Number(row.ledger),
      txHash: row.tx_hash,
      topic: Array.isArray(row.topic) ? row.topic : (JSON.parse(row.topic) as string[]),
      value: row.value,
    }));
  }

  async getCursor(chainId: number, contractId: string): Promise<number | null> {
    const { rows } = await this.executor.query<{ last_ledger: number }>(
      `SELECT last_ledger
         FROM indexer_cursors
        WHERE chain_id = $1 AND contract_id = $2`,
      [chainId, contractId],
    );
    return rows[0] ? Number(rows[0].last_ledger) : null;
  }

  async setCursor(chainId: number, contractId: string, ledger: number): Promise<void> {
    await this.executor.query(
      `INSERT INTO indexer_cursors (chain_id, contract_id, last_ledger, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (chain_id, contract_id) DO UPDATE SET
         last_ledger = GREATEST(indexer_cursors.last_ledger, EXCLUDED.last_ledger),
         updated_at = NOW()`,
      [chainId, contractId, ledger],
    );
  }
}
