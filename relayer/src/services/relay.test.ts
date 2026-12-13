import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";
import { submitDeposit, submitRelease } from "./relay.js";

const VALID_PAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_RECIPIENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

describe("relay submitDeposit & submitRelease", () => {
  it("generates deterministic 64-hex hashes in simulated mode when no signedXdr is provided", async () => {
    const dep = await submitDeposit({
      payer: VALID_PAYER,
      recipient: VALID_RECIPIENT,
      amount: 100_000_000n,
      destChainId: BigInt(STELLAR_TESTNET_CHAIN_ID),
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
    });
    assert.match(dep.txHash, /^[a-f0-9]{64}$/);

    const rel1 = await submitRelease(
      VALID_RECIPIENT,
      100_000_000n,
      dep.txHash,
      STELLAR_TESTNET_CHAIN_ID,
    );
    const rel2 = await submitRelease(
      VALID_RECIPIENT,
      100_000_000n,
      dep.txHash,
      STELLAR_TESTNET_CHAIN_ID,
    );
    assert.match(rel1.txHash, /^[a-f0-9]{64}$/);
    assert.equal(rel1.txHash, rel2.txHash);
  });
});
