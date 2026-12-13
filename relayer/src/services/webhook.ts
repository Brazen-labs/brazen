import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { PaymentStatus } from "../api/routes.js";

const DEFAULT_WEBHOOK_TIMEOUT_MS = 5000;

export interface WebhookOptions {
  url?: string;
  secret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function signWebhookPayload(body: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(body).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  body: string,
  secret: string,
  signatureHeader: string,
): boolean {
  const expected = signWebhookPayload(body, secret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader.trim(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Best-effort HTTP webhook delivery for terminal settlement states (`released` / `failed`).
 * Never throws so webhook outages cannot interfere with on-chain settlement.
 */
export async function notifySettlementWebhook(
  payment: PaymentStatus,
  options: WebhookOptions = {},
): Promise<boolean> {
  if (payment.state !== "released" && payment.state !== "failed") {
    return false;
  }

  const url = options.url ?? process.env.SETTLEMENT_WEBHOOK_URL?.trim();
  if (!url) return false;

  const secret = options.secret ?? process.env.SETTLEMENT_WEBHOOK_SECRET?.trim();
  const timeoutMs = options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  const eventName = payment.state === "released" ? "payment.released" : "payment.failed";
  const body = JSON.stringify({
    event: eventName,
    timestamp: new Date().toISOString(),
    payment,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Brazen-Event": eventName,
    "X-Brazen-Delivery-Id": randomUUID(),
  };
  if (secret) {
    headers["X-Brazen-Signature"] = signWebhookPayload(body, secret);
  }

  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}
