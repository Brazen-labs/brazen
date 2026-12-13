import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";

import {
  formatStroops,
  isStellarAddress,
  STELLAR_FUTURENET_CHAIN_ID,
  STELLAR_TESTNET_CHAIN_ID,
} from "../chains/stellar.js";
import { computeFee, type RouteDecision } from "../agent/router.js";
import { explainRouteDecision } from "../agent/explain.js";
import { parseConfiguredLiquidity } from "../services/liquidity.js";
import { FilePaymentStore } from "../services/store.js";
import { createRateLimiter } from "./rate-limit.js";
import {
  createApiRouter,
  payloadFingerprint,
  validatePayRequest,
  type ApiRouterDeps,
  type PayRequestBody,
} from "./routes.js";

const VALID_PAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_RECIPIENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const OTHER_RECIPIENT = "GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const BASE_PAYLOAD: PayRequestBody = {
  fromChainId: STELLAR_TESTNET_CHAIN_ID,
  toChainId: STELLAR_TESTNET_CHAIN_ID,
  payer: VALID_PAYER,
  recipient: VALID_RECIPIENT,
  amount: "100000000", // 10 USDC (7 decimals)
};

function mockViableDecision(): RouteDecision {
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

function mockUnviableDecision(reason = "InsufficientLiquidity"): RouteDecision {
  return {
    viable: false,
    reason,
    feeBps: 50,
    feeAmount: 500_000n,
    payoutAmount: 99_500_000n,
    sourceLedgerSequence: 120_000,
    destLedgerSequence: 120_001,
    destPoolBalance: 100n,
    destPoolPaused: false,
    estimatedSeconds: 0,
  };
}

async function withServer<T>(
  deps: ApiRouterDeps,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use("/", createApiRouter(deps));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

describe("Stellar helpers & computeFee", () => {
  it("validates Stellar G... account and C... contract StrKey addresses", () => {
    assert.equal(isStellarAddress(VALID_PAYER), true);
    assert.equal(isStellarAddress(VALID_CONTRACT), true);
    assert.equal(isStellarAddress("0x1111111111111111111111111111111111111111"), false);
    assert.equal(isStellarAddress("GSHORT"), false);
  });

  it("formats 7-decimal stroops accurately", () => {
    assert.equal(formatStroops(100_000_000n), "10");
    assert.equal(formatStroops(99_500_000n), "9.95");
    assert.equal(formatStroops(500_000n), "0.05");
  });

  it("computes basis-point fee and net payout accurately", () => {
    const res = computeFee(100_000_000n, 50n);
    assert.equal(res.feeAmount, 500_000n);
    assert.equal(res.payoutAmount, 99_500_000n);
  });

  it("parses configured liquidity stroops safely and rejects invalid values", () => {
    assert.equal(parseConfiguredLiquidity("500000000"), 500_000_000n);
    assert.equal(parseConfiguredLiquidity(" 0 "), 0n);
    assert.equal(parseConfiguredLiquidity("-100"), null);
    assert.equal(parseConfiguredLiquidity("not-a-number"), null);
    assert.equal(parseConfiguredLiquidity(undefined), null);
  });

  it("explains viable routes and rejection reasons offline", async () => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const ok = await explainRouteDecision(mockViableDecision());
      assert.match(ok, /Settled via Stellar Soroban/);
      assert.match(ok, /0\.05 USDC/);

      const unsupported = await explainRouteDecision(mockUnviableDecision("UnsupportedSourceChain"));
      assert.match(unsupported, /Stellar Testnet \(1001\)/);

      const paused = await explainRouteDecision(mockUnviableDecision("PoolPaused"));
      assert.match(paused, /temporarily paused/);
    } finally {
      if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });
});

describe("validatePayRequest & payloadFingerprint", () => {
  it("accepts valid Stellar Testnet and Futurenet requests", () => {
    assert.equal(validatePayRequest(BASE_PAYLOAD), null);
    assert.equal(
      validatePayRequest({ ...BASE_PAYLOAD, fromChainId: STELLAR_FUTURENET_CHAIN_ID }),
      null,
    );
  });

  it("rejects unsupported source chain", () => {
    assert.match(
      validatePayRequest({ ...BASE_PAYLOAD, fromChainId: 11155111 }) ?? "",
      /1001 \(Stellar Testnet\)/,
    );
  });

  it("rejects invalid Stellar addresses and non-positive amounts", () => {
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, payer: "0x1234" }) ?? "", /Stellar address/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, recipient: "bad" }) ?? "", /Stellar address/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, amount: "0" }) ?? "", /positive integer/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, amount: "-10" }) ?? "", /positive integer/);
  });

  it("rejects empty signedXdr when provided", () => {
    assert.match(
      validatePayRequest({ ...BASE_PAYLOAD, signedXdr: "   " }) ?? "",
      /signedXdr/,
    );
  });

  it("produces deterministic payload fingerprints", () => {
    assert.equal(payloadFingerprint(BASE_PAYLOAD), payloadFingerprint({ ...BASE_PAYLOAD }));
  });
});

describe("API routes", () => {
  it("POST /quote returns 200 for viable routes and 422 for non-viable routes", async () => {
    await withServer({ decideRoute: async () => mockViableDecision() }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_PAYLOAD),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { decision: { viable: boolean; payoutAmount: string } };
      assert.equal(data.decision.viable, true);
      assert.equal(data.decision.payoutAmount, "99500000");
    });

    await withServer({ decideRoute: async () => mockUnviableDecision() }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_PAYLOAD),
      });
      assert.equal(res.status, 422);
      const data = (await res.json()) as { decision: { viable: boolean; reason: string } };
      assert.equal(data.decision.viable, false);
      assert.equal(data.decision.reason, "InsufficientLiquidity");
    });
  });

  it("POST /pay supports Idempotency-Key replay and rejects mismatched payload with 409", async () => {
    let executions = 0;

    await withServer(
      {
        decideRoute: async () => mockViableDecision(),
        executePayment: async () => {
          executions += 1;
        },
      },
      async (baseUrl) => {
        const first = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "stellar-idem-001",
          },
          body: JSON.stringify(BASE_PAYLOAD),
        });
        assert.equal(first.status, 202);
        const firstJson = (await first.json()) as { id: string };
        assert.ok(firstJson.id);
        assert.equal(executions, 1);

        const replay = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "stellar-idem-001",
          },
          body: JSON.stringify(BASE_PAYLOAD),
        });
        assert.equal(replay.status, 200);
        const replayJson = (await replay.json()) as { id: string; replayed: boolean };
        assert.equal(replayJson.id, firstJson.id);
        assert.equal(replayJson.replayed, true);
        assert.equal(executions, 1);

        const conflict = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "stellar-idem-001",
          },
          body: JSON.stringify({ ...BASE_PAYLOAD, amount: "200000000" }),
        });
        assert.equal(conflict.status, 409);
        assert.equal(executions, 1);
      },
    );
  });

  it("GET /payments filters results and GET /status/:id returns 200 or 404", async () => {
    await withServer(
      {
        decideRoute: async () => mockViableDecision(),
        executePayment: async () => {},
      },
      async (baseUrl) => {
        const res1 = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(BASE_PAYLOAD),
        });
        const { id: id1 } = (await res1.json()) as { id: string };

        await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...BASE_PAYLOAD, recipient: OTHER_RECIPIENT }),
        });

        const allRes = await fetch(`${baseUrl}/payments`);
        assert.equal(allRes.status, 200);
        const allJson = (await allRes.json()) as { data: unknown[]; total: number };
        assert.equal(allJson.total, 2);

        const filteredRes = await fetch(
          `${baseUrl}/payments?recipient=${OTHER_RECIPIENT}&limit=1`,
        );
        const filteredJson = (await filteredRes.json()) as {
          data: Array<{ recipient: string }>;
          total: number;
          limit: number;
          offset: number;
        };
        assert.equal(filteredJson.total, 1);
        assert.equal(filteredJson.limit, 1);
        assert.equal(filteredJson.offset, 0);
        assert.equal(filteredJson.data[0].recipient, OTHER_RECIPIENT);

        const pagedRes = await fetch(`${baseUrl}/payments?limit=1&offset=1`);
        const pagedJson = (await pagedRes.json()) as {
          data: unknown[];
          total: number;
          offset: number;
        };
        assert.equal(pagedJson.total, 2);
        assert.equal(pagedJson.offset, 1);
        assert.equal(pagedJson.data.length, 1);

        const badStateRes = await fetch(`${baseUrl}/payments?state=invalid_state`);
        assert.equal(badStateRes.status, 400);

        const statusRes = await fetch(`${baseUrl}/status/${id1}`);
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as { id: string; state: string };
        assert.equal(statusJson.id, id1);
        assert.equal(statusJson.state, "pending_deposit");

        const missingRes = await fetch(`${baseUrl}/status/does-not-exist`);
        assert.equal(missingRes.status, 404);

        const statsRes = await fetch(`${baseUrl}/stats`);
        assert.equal(statsRes.status, 200);
        const statsJson = (await statsRes.json()) as {
          totalPayments: number;
          pendingCount: number;
          totalVolumeStroops: string;
        };
        assert.equal(statsJson.totalPayments, 2);
        assert.equal(statsJson.pendingCount, 2);
        assert.equal(statsJson.totalVolumeStroops, "200000000");

        const networksRes = await fetch(`${baseUrl}/networks`);
        assert.equal(networksRes.status, 200);
        const networksJson = (await networksRes.json()) as {
          protocol: string;
          sources: Array<{ chainId: number }>;
        };
        assert.equal(networksJson.protocol, "stellar-soroban");
        assert.equal(networksJson.sources.length, 2);
      },
    );
  });

  it("FilePaymentStore persists payments and idempotency keys across restarts", async () => {
    const storeFile = join(tmpdir(), `brazen-store-test-${Date.now()}.json`);
    try {
      const store1 = new FilePaymentStore(storeFile);
      let firstId = "";

      await withServer(
        {
          store: store1,
          decideRoute: async () => mockViableDecision(),
          executePayment: async () => {},
        },
        async (baseUrl) => {
          const res = await fetch(`${baseUrl}/pay`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": "persist-key-1",
            },
            body: JSON.stringify(BASE_PAYLOAD),
          });
          assert.equal(res.status, 202);
          const body = (await res.json()) as { id: string };
          firstId = body.id;
        },
      );

      // Simulate relayer restart by loading a brand-new FilePaymentStore from the same path
      const store2 = new FilePaymentStore(storeFile);
      await withServer(
        {
          store: store2,
          decideRoute: async () => mockViableDecision(),
          executePayment: async () => {},
        },
        async (baseUrl) => {
          const statusRes = await fetch(`${baseUrl}/status/${firstId}`);
          assert.equal(statusRes.status, 200);
          const status = (await statusRes.json()) as { id: string; payer: string };
          assert.equal(status.id, firstId);
          assert.equal(status.payer, VALID_PAYER);

          const replayRes = await fetch(`${baseUrl}/pay`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": "persist-key-1",
            },
            body: JSON.stringify(BASE_PAYLOAD),
          });
          assert.equal(replayRes.status, 200);
          const replay = (await replayRes.json()) as { id: string; replayed: boolean };
          assert.equal(replay.id, firstId);
          assert.equal(replay.replayed, true);
        },
      );
    } finally {
      rmSync(storeFile, { force: true });
    }
  });

  it("rate limiter allows requests within limit and returns 429 with Retry-After when exceeded", async () => {
    const app = express();
    app.use(createRateLimiter({ max: 2, windowMs: 60_000 }));
    app.get("/ping", (_req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const r1 = await fetch(`${baseUrl}/ping`);
      const r2 = await fetch(`${baseUrl}/ping`);
      const r3 = await fetch(`${baseUrl}/ping`);

      assert.equal(r1.status, 200);
      assert.ok(Number(r1.headers.get("x-ratelimit-reset")) > 0);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.ok(Number(r3.headers.get("retry-after")) >= 1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it("GET /ready and GET /metrics expose store readiness and Prometheus metrics", async () => {
    await withServer(
      {
        decideRoute: async () => mockViableDecision(),
        executePayment: async () => {},
      },
      async (baseUrl) => {
        await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(BASE_PAYLOAD),
        });

        const readyRes = await fetch(`${baseUrl}/ready`);
        assert.equal(readyRes.status, 200);
        const readyJson = (await readyRes.json()) as { ready: boolean; paymentsTracked: number };
        assert.equal(readyJson.ready, true);
        assert.equal(readyJson.paymentsTracked, 1);

        const metricsRes = await fetch(`${baseUrl}/metrics`);
        assert.equal(metricsRes.status, 200);
        assert.match(metricsRes.headers.get("content-type") ?? "", /text\/plain/);
        const text = await metricsRes.text();
        assert.match(text, /brazen_store_ready 1/);
        assert.match(text, /brazen_payments_total\{state="pending_deposit"\} 1/);
        assert.match(text, /brazen_volume_stroops_total 100000000/);
      },
    );

    const brokenStore = {
      getPayment: async () => undefined,
      setPayment: async () => {},
      listPayments: async () => {
        throw new Error("db offline");
      },
      getIdempotency: async () => undefined,
      setIdempotency: async () => {},
      size: async () => {
        throw new Error("db offline");
      },
    };
    await withServer({ store: brokenStore }, async (baseUrl) => {
      const readyRes = await fetch(`${baseUrl}/ready`);
      assert.equal(readyRes.status, 503);
      const metricsRes = await fetch(`${baseUrl}/metrics`);
      assert.equal(metricsRes.status, 503);
      assert.match(await metricsRes.text(), /brazen_store_ready 0/);
    });
  });

  it("POST /quotes/batch evaluates multiple routes and rejects empty or oversized batches", async () => {
    await withServer({ decideRoute: async () => mockViableDecision() }, async (baseUrl) => {
      const emptyRes = await fetch(`${baseUrl}/quotes/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requests: [] }),
      });
      assert.equal(emptyRes.status, 400);

      const batchRes = await fetch(`${baseUrl}/quotes/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [BASE_PAYLOAD, { ...BASE_PAYLOAD, amount: "0" }],
        }),
      });
      assert.equal(batchRes.status, 200);
      const batchJson = (await batchRes.json()) as {
        results: Array<{ index: number; viable: boolean; error?: string }>;
      };
      assert.equal(batchJson.results.length, 2);
      assert.equal(batchJson.results[0].viable, true);
      assert.equal(batchJson.results[1].viable, false);
      assert.match(batchJson.results[1].error ?? "", /positive integer/);
    });
  });
});
