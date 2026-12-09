import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

// Populate deterministic test-only env vars before importing modules that initialize viem clients.
process.env.SEPOLIA_RPC_URL ??= "http://127.0.0.1:8545";
process.env.BASE_SEPOLIA_RPC_URL ??= "http://127.0.0.1:8546";
process.env.HSK_RPC_URL ??= "http://127.0.0.1:8547";
process.env.PRIVATE_KEY ??= "0x0000000000000000000000000000000000000000000000000000000000000001";
process.env.SOURCE_VAULT_ADDRESS ??= "0x0000000000000000000000000000000000000001";
process.env.SEPOLIA_USDC_ADDRESS ??= "0x0000000000000000000000000000000000000002";
process.env.BASE_SEPOLIA_SOURCE_VAULT_ADDRESS ??= "0x0000000000000000000000000000000000000003";
process.env.BASE_SEPOLIA_USDC_ADDRESS ??= "0x0000000000000000000000000000000000000004";
process.env.DEST_POOL_ADDRESS ??= "0x0000000000000000000000000000000000000005";
process.env.HSK_TOKEN_ADDRESS ??= "0x0000000000000000000000000000000000000006";

const { computeFee } = await import("../agent/router.js");
const { createApiRouter, validatePayRequest, payloadFingerprint } = await import("./routes.js");
import type { RouteDecision } from "../agent/router.js";
import type { ApiRouterDeps, PayRequestBody } from "./routes.js";

const VALID_PAYER = "0x1111111111111111111111111111111111111111";
const VALID_RECIPIENT = "0x2222222222222222222222222222222222222222";
const OTHER_RECIPIENT = "0x3333333333333333333333333333333333333333";

const BASE_PAYLOAD: PayRequestBody = {
  fromChainId: 11155111,
  toChainId: 133,
  payer: VALID_PAYER,
  recipient: VALID_RECIPIENT,
  amount: "10000000",
};

function mockViableDecision(): RouteDecision {
  return {
    viable: true,
    feeBps: 50,
    feeAmount: 50_000n,
    payoutAmount: 9_950_000n,
    sourceChainGasPriceWei: 1_000_000_000n,
    hskGasPriceWei: 100_000_000n,
    destPoolBalance: 500_000_000n,
    destPoolPaused: false,
    estimatedSeconds: 10,
  };
}

function mockUnviableDecision(reason = "InsufficientLiquidity"): RouteDecision {
  return {
    viable: false,
    reason,
    feeBps: 50,
    feeAmount: 50_000n,
    payoutAmount: 9_950_000n,
    sourceChainGasPriceWei: 1_000_000_000n,
    hskGasPriceWei: 100_000_000n,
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

describe("computeFee", () => {
  it("computes basis-point fee and net payout accurately", () => {
    const res = computeFee(10_000_000n, 50n);
    assert.equal(res.feeAmount, 50_000n);
    assert.equal(res.payoutAmount, 9_950_000n);
  });

  it("handles zero feeBps", () => {
    const res = computeFee(1_234_567n, 0n);
    assert.equal(res.feeAmount, 0n);
    assert.equal(res.payoutAmount, 1_234_567n);
  });
});

describe("validatePayRequest & payloadFingerprint", () => {
  it("accepts a valid request", () => {
    assert.equal(validatePayRequest(BASE_PAYLOAD), null);
  });

  it("rejects unsupported source chain", () => {
    assert.match(
      validatePayRequest({ ...BASE_PAYLOAD, fromChainId: 1 }) ?? "",
      /fromChainId must be one of/,
    );
  });

  it("rejects invalid addresses and non-positive amounts", () => {
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, payer: "not-an-address" }) ?? "", /payer/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, recipient: "0x123" }) ?? "", /recipient/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, amount: "0" }) ?? "", /positive integer/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, amount: "-5" }) ?? "", /positive integer/);
    assert.match(validatePayRequest({ ...BASE_PAYLOAD, amount: "abc" }) ?? "", /positive integer/);
  });

  it("rejects malformed authorization objects", () => {
    assert.match(
      validatePayRequest({
        ...BASE_PAYLOAD,
        authorization: { validAfter: "0" } as unknown as PayRequestBody["authorization"],
      }) ?? "",
      /authorization is malformed/,
    );
  });

  it("produces case-insensitive fingerprints for addresses", () => {
    const fp1 = payloadFingerprint(BASE_PAYLOAD);
    const fp2 = payloadFingerprint({
      ...BASE_PAYLOAD,
      payer: VALID_PAYER.toUpperCase(),
      recipient: VALID_RECIPIENT.toUpperCase(),
    });
    assert.equal(fp1, fp2);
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
      assert.equal(data.decision.payoutAmount, "9950000");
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
            "Idempotency-Key": "idem-001",
          },
          body: JSON.stringify(BASE_PAYLOAD),
        });
        assert.equal(first.status, 202);
        const firstJson = (await first.json()) as { id: string };
        assert.ok(firstJson.id);
        assert.equal(executions, 1);

        // Same key + same payload => 200 replay, no second execution
        const replay = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-001",
          },
          body: JSON.stringify(BASE_PAYLOAD),
        });
        assert.equal(replay.status, 200);
        const replayJson = (await replay.json()) as { id: string; replayed: boolean };
        assert.equal(replayJson.id, firstJson.id);
        assert.equal(replayJson.replayed, true);
        assert.equal(executions, 1);

        // Same key + different payload => 409 conflict
        const conflict = await fetch(`${baseUrl}/pay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-001",
          },
          body: JSON.stringify({ ...BASE_PAYLOAD, amount: "20000000" }),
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
        };
        assert.equal(filteredJson.total, 1);
        assert.equal(filteredJson.data[0].recipient.toLowerCase(), OTHER_RECIPIENT.toLowerCase());

        const statusRes = await fetch(`${baseUrl}/status/${id1}`);
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as { id: string; state: string };
        assert.equal(statusJson.id, id1);
        assert.equal(statusJson.state, "pending_deposit");

        const missingRes = await fetch(`${baseUrl}/status/does-not-exist`);
        assert.equal(missingRes.status, 404);
      },
    );
  });
});
