import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";
import type { RouteDecision } from "../agent/router.js";
import { createApiRouter, type PayRequestBody } from "../api/routes.js";
import { MemoryPaymentStore } from "../services/store.js";
import { BrazenApiError, BrazenClient } from "./client.js";

const VALID_PAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_RECIPIENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const SAMPLE_PAY: PayRequestBody = {
  fromChainId: STELLAR_TESTNET_CHAIN_ID,
  toChainId: STELLAR_TESTNET_CHAIN_ID,
  payer: VALID_PAYER,
  recipient: VALID_RECIPIENT,
  amount: "250000000",
};

function viableDecision(): RouteDecision {
  return {
    viable: true,
    feeBps: 50,
    feeAmount: 1_250_000n,
    payoutAmount: 248_750_000n,
    sourceLedgerSequence: 200_000,
    destLedgerSequence: 200_001,
    destPoolBalance: 10_000_000_000n,
    destPoolPaused: false,
    estimatedSeconds: 5,
  };
}

describe("BrazenClient SDK", () => {
  it("quotes, submits idempotent payments, waits for settlement, and lists payments/events", async () => {
    const store = new MemoryPaymentStore();
    store.recordEvent({
      id: "sdk-evt-1",
      chainId: STELLAR_TESTNET_CHAIN_ID,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ledger: 200_005,
      txHash: "sdk-tx-1",
      topic: ["pay_req"],
      value: "xdr",
    });

    const app = express();
    app.use(express.json());
    app.use(
      "/",
      createApiRouter({
        store,
        decideRoute: async () => viableDecision(),
        executePayment: async (id) => {
          const current = store.getPayment(id);
          if (current) {
            store.setPayment({
              ...current,
              state: "released",
              sourceTxHash: "src_tx_sdk",
              destTxHash: "dest_tx_sdk",
              explanation: "Settled via SDK test",
            });
          }
        },
      }),
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const client = new BrazenClient({ baseUrl: `http://127.0.0.1:${port}` });

    try {
      const readiness = await client.ready();
      assert.equal(readiness.ready, true);

      const networks = await client.networks();
      assert.equal(networks.protocol, "stellar-soroban");

      const { decision } = await client.quote(SAMPLE_PAY);
      assert.equal(decision.viable, true);
      assert.equal(decision.payoutAmount, "248750000");

      const batch = await client.batchQuote([SAMPLE_PAY, SAMPLE_PAY]);
      assert.equal(batch.results.length, 2);
      assert.equal(batch.results[0].viable, true);

      const submitted = await client.pay(SAMPLE_PAY, "sdk-idem-1");
      assert.ok(submitted.id);

      const replayed = await client.pay(SAMPLE_PAY, "sdk-idem-1");
      assert.equal(replayed.id, submitted.id);
      assert.equal(replayed.replayed, true);

      const finalStatus = await client.waitForSettlement(submitted.id, {
        pollIntervalMs: 10,
        timeoutMs: 2000,
      });
      assert.equal(finalStatus.state, "released");

      const list = await client.listPayments({ state: "released", limit: 10, offset: 0 });
      assert.equal(list.total, 1);
      assert.equal(list.data[0].id, submitted.id);

      const events = await client.listEvents(10);
      assert.equal(events.total, 1);
      assert.equal(events.data[0].id, "sdk-evt-1");

      const stats = await client.stats();
      assert.equal(stats.releasedCount, 1);

      await assert.rejects(
        () => client.getStatus("missing-id"),
        (err: unknown) => err instanceof BrazenApiError && err.status === 404,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
