import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sorobanRpcCall } from "./stellar.js";

describe("sorobanRpcCall retry & backoff", () => {
  it("retries transient 503 and 429 HTTP errors and succeeds on subsequent attempt", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("Service Unavailable", { status: 503 });
      }
      if (calls === 2) {
        return new Response("Too Many Requests", { status: 429 });
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sequence: 999_001 } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await sorobanRpcCall<{ sequence: number }>(
      "https://rpc.example.test",
      "getLatestLedger",
      undefined,
      { maxRetries: 2, baseDelayMs: 5, fetchImpl: mockFetch },
    );

    assert.equal(calls, 3);
    assert.equal(res.sequence, 999_001);
  });

  it("does not retry non-retryable 400 client errors or JSON-RPC application errors", async () => {
    let clientCalls = 0;
    const mock400: typeof fetch = async () => {
      clientCalls += 1;
      return new Response("Bad Request", { status: 400 });
    };

    await assert.rejects(
      () =>
        sorobanRpcCall("https://rpc.example.test", "getLatestLedger", undefined, {
          maxRetries: 2,
          baseDelayMs: 5,
          fetchImpl: mock400,
        }),
      /HTTP 400/,
    );
    assert.equal(clientCalls, 1);

    let rpcErrCalls = 0;
    const mockRpcErr: typeof fetch = async () => {
      rpcErrCalls += 1;
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    await assert.rejects(
      () =>
        sorobanRpcCall("https://rpc.example.test", "getEvents", undefined, {
          maxRetries: 2,
          baseDelayMs: 5,
          fetchImpl: mockRpcErr,
        }),
      /Invalid params/,
    );
    assert.equal(rpcErrCalls, 1);
  });
});
