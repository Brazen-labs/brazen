import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RouteDecision } from "../agent/router.js";
import type { PaymentStatus } from "../api/routes.js";

export interface IdempotencyRecord {
  id: string;
  fingerprint: string;
  decision: RouteDecision;
}

export interface PaymentStore {
  getPayment(id: string): PaymentStatus | undefined;
  setPayment(status: PaymentStatus): void;
  listPayments(): PaymentStatus[];
  getIdempotency(key: string): IdempotencyRecord | undefined;
  setIdempotency(key: string, record: IdempotencyRecord): void;
  size(): number;
}

const DEFAULT_MAX_PAYMENTS = 1000;

export class MemoryPaymentStore implements PaymentStore {
  protected readonly payments = new Map<string, PaymentStatus>();
  protected readonly idempotency = new Map<string, IdempotencyRecord>();
  private readonly maxPayments: number;

  constructor(maxPayments = DEFAULT_MAX_PAYMENTS) {
    this.maxPayments = maxPayments;
  }

  getPayment(id: string): PaymentStatus | undefined {
    return this.payments.get(id);
  }

  setPayment(status: PaymentStatus): void {
    if (this.payments.size >= this.maxPayments && !this.payments.has(status.id)) {
      const oldestKey = this.payments.keys().next().value;
      if (oldestKey) this.payments.delete(oldestKey);
    }
    this.payments.set(status.id, status);
  }

  listPayments(): PaymentStatus[] {
    return Array.from(this.payments.values());
  }

  getIdempotency(key: string): IdempotencyRecord | undefined {
    return this.idempotency.get(key);
  }

  setIdempotency(key: string, record: IdempotencyRecord): void {
    if (this.idempotency.size >= this.maxPayments && !this.idempotency.has(key)) {
      const oldestKey = this.idempotency.keys().next().value;
      if (oldestKey) this.idempotency.delete(oldestKey);
    }
    this.idempotency.set(key, record);
  }

  size(): number {
    return this.payments.size;
  }
}

interface SerializedSnapshot {
  payments: Array<[string, PaymentStatus]>;
  idempotency: Array<[string, IdempotencyRecord]>;
}

const BIGINT_FIELDS = new Set(["feeAmount", "payoutAmount", "destPoolBalance"]);

function serializeSnapshot(snapshot: SerializedSnapshot): string {
  return JSON.stringify(
    snapshot,
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
}

function reviveSnapshot(raw: string): SerializedSnapshot {
  return JSON.parse(raw, (key, value) => {
    if (BIGINT_FIELDS.has(key) && typeof value === "string" && /^-?\d+$/.test(value)) {
      return BigInt(value);
    }
    return value;
  }) as SerializedSnapshot;
}

/**
 * File-backed payment and idempotency store that reloads state on startup
 * and atomically persists updates to disk (write temp + rename).
 */
export class FilePaymentStore extends MemoryPaymentStore {
  private readonly filePath: string;

  constructor(filePath: string, maxPayments = DEFAULT_MAX_PAYMENTS) {
    super(maxPayments);
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      const raw = readFileSync(this.filePath, "utf8");
      const parsed = reviveSnapshot(raw);
      for (const [id, status] of parsed.payments ?? []) {
        this.payments.set(id, status);
      }
      for (const [key, record] of parsed.idempotency ?? []) {
        this.idempotency.set(key, record);
      }
    } catch {
      // File does not exist yet or is empty; start with a fresh store.
    }
  }

  private flushToDisk(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    const data = serializeSnapshot({
      payments: Array.from(this.payments.entries()),
      idempotency: Array.from(this.idempotency.entries()),
    });
    writeFileSync(tmpPath, data, "utf8");
    renameSync(tmpPath, this.filePath);
  }

  override setPayment(status: PaymentStatus): void {
    super.setPayment(status);
    this.flushToDisk();
  }

  override setIdempotency(key: string, record: IdempotencyRecord): void {
    super.setIdempotency(key, record);
    this.flushToDisk();
  }
}
