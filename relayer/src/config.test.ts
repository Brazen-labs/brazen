import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateRelayerConfig } from "./config.js";

const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("validateRelayerConfig", () => {
  it("accepts clean default/empty env with an ephemeral store warning", () => {
    const res = validateRelayerConfig({});
    assert.deepEqual(res.errors, []);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /in-memory store/);
  });

  it("accepts valid production configuration with zero errors and zero warnings", () => {
    const res = validateRelayerConfig({
      PORT: "3001",
      DEST_FEE_BPS: "50",
      SOURCE_VAULT_CONTRACT_ID: VALID_CONTRACT,
      DEST_POOL_CONTRACT_ID: VALID_CONTRACT,
      DATABASE_URL: "postgres://brazen:pass@localhost:5432/brazen",
      SETTLEMENT_WEBHOOK_URL: "https://hooks.example.com/brazen",
      SETTLEMENT_WEBHOOK_SECRET: "whsec_123",
    });
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.warnings, []);
  });

  it("rejects invalid PORT, DEST_FEE_BPS, contract IDs, and webhook URL", () => {
    const res = validateRelayerConfig({
      PORT: "99999",
      DEST_FEE_BPS: "15000",
      SOURCE_VAULT_CONTRACT_ID: "not-a-contract",
      SETTLEMENT_WEBHOOK_URL: "ftp://bad.example.com",
    });
    assert.equal(res.errors.length, 4);
    assert.match(res.errors.join("\n"), /PORT/);
    assert.match(res.errors.join("\n"), /DEST_FEE_BPS/);
    assert.match(res.errors.join("\n"), /SOURCE_VAULT_CONTRACT_ID/);
    assert.match(res.errors.join("\n"), /SETTLEMENT_WEBHOOK_URL/);
  });

  it("warns when SETTLEMENT_WEBHOOK_URL is set without SETTLEMENT_WEBHOOK_SECRET", () => {
    const res = validateRelayerConfig({
      DATABASE_URL: "postgres://brazen:pass@localhost:5432/brazen",
      SETTLEMENT_WEBHOOK_URL: "https://hooks.example.com/brazen",
    });
    assert.deepEqual(res.errors, []);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /SETTLEMENT_WEBHOOK_SECRET/);
  });
});
