import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatStroops,
  getStellarNetworkByChainId,
  isStellarAccount,
  isStellarAddress,
  parseStroops,
  STELLAR_FUTURENET_CHAIN_ID,
  STELLAR_TESTNET_CHAIN_ID,
  truncateStellarAddress,
} from "./stellar";

const VALID_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("frontend Stellar helpers", () => {
  it("validates Stellar G... accounts and C... contracts", () => {
    assert.equal(isStellarAccount(VALID_ACCOUNT), true);
    assert.equal(isStellarAccount(VALID_CONTRACT), false);
    assert.equal(isStellarAddress(VALID_ACCOUNT), true);
    assert.equal(isStellarAddress(VALID_CONTRACT), true);
    assert.equal(isStellarAddress("0x1111111111111111111111111111111111111111"), false);
    assert.equal(isStellarAddress("GSHORT"), false);
  });

  it("truncates long Stellar addresses while leaving short strings intact", () => {
    assert.equal(truncateStellarAddress(VALID_ACCOUNT), "GAAAAA...AWHF");
    assert.equal(truncateStellarAddress("GSHORT"), "GSHORT");
  });

  it("parses and formats 7-decimal USDC stroops accurately", () => {
    assert.equal(parseStroops("10"), BigInt(100_000_000));
    assert.equal(parseStroops("9.95"), BigInt(99_500_000));
    assert.equal(parseStroops("0.0000001"), BigInt(1));
    assert.equal(parseStroops("0.00000001"), null); // > 7 decimals
    assert.equal(parseStroops("0"), null);
    assert.equal(parseStroops("-5"), null);
    assert.equal(parseStroops("abc"), null);

    assert.equal(formatStroops(BigInt(100_000_000)), "10");
    assert.equal(formatStroops(BigInt(99_500_000)), "9.95");
    assert.equal(formatStroops(BigInt(1)), "0.0000001");
    assert.equal(formatStroops(BigInt(-500_000)), "-0.05");
  });

  it("resolves Stellar Testnet and Futurenet network metadata", () => {
    const testnet = getStellarNetworkByChainId(STELLAR_TESTNET_CHAIN_ID);
    assert.equal(testnet.shortName, "Testnet");
    assert.match(testnet.explorerTxUrl("abc123"), /testnet\/tx\/abc123$/);

    const futurenet = getStellarNetworkByChainId(STELLAR_FUTURENET_CHAIN_ID);
    assert.equal(futurenet.shortName, "Futurenet");
    assert.match(futurenet.explorerTxUrl("def456"), /futurenet\/tx\/def456$/);
  });
});
