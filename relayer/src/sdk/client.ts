import { randomUUID } from "node:crypto";
import type { PayRequestBody, PaymentStatus } from "../api/routes.js";
import type { IndexedEventRecord } from "../services/store.js";

export interface BrazenClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface JsonRouteDecision {
  viable: boolean;
  reason?: string;
  feeBps: number;
  feeAmount: string;
  payoutAmount: string;
  sourceLedgerSequence: number;
  destLedgerSequence: number;
  destPoolBalance: string;
  destPoolPaused: boolean;
  estimatedSeconds: number;
}

export interface PayResult {
  id: string;
  decision: JsonRouteDecision;
  replayed?: boolean;
}

export interface ListPaymentsOptions {
  payer?: string;
  recipient?: string;
  state?: PaymentStatus["state"];
  limit?: number;
  offset?: number;
}

export interface ListPaymentsResponse {
  data: PaymentStatus[];
  total: number;
  limit: number;
  offset: number;
}

export interface WaitForSettlementOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export interface BatchQuoteResultItem {
  index: number;
  viable: boolean;
  decision?: JsonRouteDecision;
  error?: string;
}

export class BrazenApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "BrazenApiError";
    this.status = status;
    this.body = body;
  }
}

/**
 * Zero-dependency TypeScript client for autonomous agents and services
 * integrating with the Brazen Stellar Soroban Relayer HTTP API.
 */
export class BrazenClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BrazenClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(this.timeoutMs),
      headers: {
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      const msg =
        typeof parsed === "object" && parsed !== null && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : `Brazen API error (HTTP ${res.status})`;
      throw new BrazenApiError(res.status, msg, parsed);
    }

    return parsed as T;
  }

  async ready(): Promise<{ ready: boolean; paymentsTracked: number }> {
    return this.request("/ready");
  }

  async networks(): Promise<{
    protocol: string;
    asset: string;
    decimals: number;
    sources: Array<{ chainId: number; name: string; rpcUrl: string }>;
    destination: { chainId: number; name: string; rpcUrl: string };
  }> {
    return this.request("/networks");
  }

  async stats(): Promise<{
    totalPayments: number;
    releasedCount: number;
    failedCount: number;
    pendingCount: number;
    totalVolumeStroops: string;
    decimals: number;
  }> {
    return this.request("/stats");
  }

  async quote(payload: PayRequestBody): Promise<{ decision: JsonRouteDecision }> {
    const res = await this.fetchImpl(`${this.baseUrl}/quote`, {
      method: "POST",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const parsed = (await res.json()) as { decision?: JsonRouteDecision; error?: string };
    if ((res.status === 200 || res.status === 422) && parsed.decision) {
      return { decision: parsed.decision };
    }
    throw new BrazenApiError(res.status, parsed.error ?? `Quote failed (HTTP ${res.status})`, parsed);
  }

  async batchQuote(requests: PayRequestBody[]): Promise<{ results: BatchQuoteResultItem[] }> {
    return this.request("/quotes/batch", {
      method: "POST",
      body: JSON.stringify({ requests }),
    });
  }

  async pay(payload: PayRequestBody, idempotencyKey: string = randomUUID()): Promise<PayResult> {
    return this.request("/pay", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(payload),
    });
  }

  async getStatus(paymentId: string): Promise<PaymentStatus> {
    return this.request(`/status/${encodeURIComponent(paymentId)}`);
  }

  async listPayments(options: ListPaymentsOptions = {}): Promise<ListPaymentsResponse> {
    const params = new URLSearchParams();
    if (options.payer) params.set("payer", options.payer);
    if (options.recipient) params.set("recipient", options.recipient);
    if (options.state) params.set("state", options.state);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    const qs = params.toString();
    return this.request(`/payments${qs ? `?${qs}` : ""}`);
  }

  async listEvents(limit = 50): Promise<{ data: IndexedEventRecord[]; total: number }> {
    return this.request(`/events?limit=${limit}`);
  }

  async waitForSettlement(
    paymentId: string,
    options: WaitForSettlementOptions = {},
  ): Promise<PaymentStatus> {
    const pollIntervalMs = options.pollIntervalMs ?? 500;
    const timeoutMs = options.timeoutMs ?? 60_000;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const status = await this.getStatus(paymentId);
      if (status.state === "released" || status.state === "failed") {
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for payment ${paymentId}`);
  }
}
