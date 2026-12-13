import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";
import type { PaymentStatus } from "../api/routes.js";
import {
  notifySettlementWebhook,
  signWebhookPayload,
  verifyWebhookSignature,
} from "./webhook.js";

const RELEASED_PAYMENT: PaymentStatus = {
  id: "wh-pay-1",
  state: "released",
  payer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  recipient: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  amount: "100000000",
  fromChainId: STELLAR_TESTNET_CHAIN_ID,
  toChainId: STELLAR_TESTNET_CHAIN_ID,
  createdAt: 1700000000000,
  sourceTxHash: "src_hash",
  destTxHash: "dest_hash",
  explanation: "Settled cleanly",
};

describe("Settlement Webhooks", () => {
  it("signs and verifies HMAC-SHA256 webhook signatures safely", () => {
    const body = JSON.stringify({ event: "payment.released" });
    const secret = "super-secret-key";
    const sig = signWebhookPayload(body, secret);

    assert.match(sig, /^sha256=[a-f0-9]{64}$/);
    assert.equal(verifyWebhookSignature(body, secret, sig), true);
    assert.equal(verifyWebhookSignature(body, "wrong-secret", sig), false);
    assert.equal(verifyWebhookSignature(`${body} `, secret, sig), false);
    assert.equal(verifyWebhookSignature(body, secret, "sha256=short"), false);
  });

  it("delivers signed webhook payloads for terminal states and ignores non-terminal states", async () => {
    let deliveredBody = "";
    let deliveredHeaders: Record<string, string> = {};

    const mockFetch: typeof fetch = async (_url, init) => {
      deliveredBody = String(init?.body ?? "");
      deliveredHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response("ok", { status: 200 });
    };

    const ok = await notifySettlementWebhook(RELEASED_PAYMENT, {
      url: "https://agent.example.test/webhook",
      secret: "whsec_test_123",
      fetchImpl: mockFetch,
    });
    assert.equal(ok, true);
    assert.equal(deliveredHeaders["X-Brazen-Event"], "payment.released");
    assert.ok(deliveredHeaders["X-Brazen-Delivery-Id"]);
    assert.equal(
      verifyWebhookSignature(deliveredBody, "whsec_test_123", deliveredHeaders["X-Brazen-Signature"]),
      true,
    );

    const skipped = await notifySettlementWebhook(
      {
        id: "wh-pay-2",
        state: "pending_deposit",
        payer: RELEASED_PAYMENT.payer,
        recipient: RELEASED_PAYMENT.recipient,
        amount: "100000000",
        fromChainId: STELLAR_TESTNET_CHAIN_ID,
        toChainId: STELLAR_TESTNET_CHAIN_ID,
        createdAt: 1700000000000,
      },
      { url: "https://agent.example.test/webhook", fetchImpl: mockFetch },
    );
    assert.equal(skipped, false);
  });

  it("returns false without throwing when webhook URL is unset or unreachable", async () => {
    const prev = process.env.SETTLEMENT_WEBHOOK_URL;
    delete process.env.SETTLEMENT_WEBHOOK_URL;
    try {
      const noUrl = await notifySettlementWebhook(RELEASED_PAYMENT);
      assert.equal(noUrl, false);

      const failedDelivery = await notifySettlementWebhook(RELEASED_PAYMENT, {
        url: "https://unreachable.example.test/hook",
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      });
      assert.equal(failedDelivery, false);
    } finally {
      if (prev !== undefined) process.env.SETTLEMENT_WEBHOOK_URL = prev;
    }
  });
});
