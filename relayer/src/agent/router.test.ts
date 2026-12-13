import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";
import { decideRoute, DEST_CHAIN_ID } from "./router.js";

const VALID_PAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_RECIPIENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

describe("decideRoute validation & pause guards", () => {
  it("rejects unsupported source chain", async () => {
    const decision = await decideRoute({
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: 100_000_000n,
      fromChainId: 9999,
      toChainId: DEST_CHAIN_ID,
    });
    assert.equal(decision.viable, false);
    assert.equal(decision.reason, "UnsupportedSourceChain");
  });

  it("rejects unsupported destination chain", async () => {
    const decision = await decideRoute({
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: 100_000_000n,
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: 9999,
    });
    assert.equal(decision.viable, false);
    assert.equal(decision.reason, "UnsupportedDestChain");
  });

  it("rejects zero/negative amount and invalid recipient", async () => {
    const zero = await decideRoute({
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: 0n,
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: DEST_CHAIN_ID,
    });
    assert.equal(zero.viable, false);
    assert.equal(zero.reason, "ZeroAmount");

    const badRecip = await decideRoute({
      payer: VALID_PAYER,
      recipient: "0xNotAStellarAddress",
      amount: 100_000_000n,
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: DEST_CHAIN_ID,
    });
    assert.equal(badRecip.viable, false);
    assert.equal(badRecip.reason, "InvalidRecipient");
  });

  it("rejects routes when DEST_POOL_PAUSED=true", async () => {
    const prev = process.env.DEST_POOL_PAUSED;
    process.env.DEST_POOL_PAUSED = "true";
    try {
      const decision = await decideRoute({
        payer: VALID_PAYER,
        recipient: VALID_RECIPIENT,
        amount: 100_000_000n,
        fromChainId: STELLAR_TESTNET_CHAIN_ID,
        toChainId: DEST_CHAIN_ID,
      });
      assert.equal(decision.viable, false);
      assert.equal(decision.destPoolPaused, true);
      assert.equal(decision.reason, "PoolPaused");
    } finally {
      if (prev === undefined) delete process.env.DEST_POOL_PAUSED;
      else process.env.DEST_POOL_PAUSED = prev;
    }
  });
});
