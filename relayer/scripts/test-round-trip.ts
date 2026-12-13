import "dotenv/config";
import { randomUUID } from "node:crypto";
import { formatStroops, STELLAR_TESTNET_CHAIN_ID } from "../src/chains/stellar.js";

const API_BASE = process.env.RELAYER_API_URL ?? `http://localhost:${process.env.PORT ?? 3001}`;
const AMOUNT_STROOPS = 10_000_000n; // 1 USDC (7 decimals)

interface PayResponse {
  id: string;
  decision: {
    viable: boolean;
    feeBps: number;
    feeAmount: string;
    payoutAmount: string;
  };
}

type StatusResponse =
  | { state: "pending_deposit" }
  | { state: "deposit_confirmed"; sourceTxHash: string }
  | { state: "released"; sourceTxHash: string; destTxHash: string; explanation: string }
  | { state: "failed"; error: string };

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var: ${name}`);
  return value;
}

async function pollStatus(id: string, timeoutMs: number): Promise<StatusResponse> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${API_BASE}/status/${id}`);
    if (res.ok) {
      const status = (await res.json()) as StatusResponse;
      if (status.state === "released" || status.state === "failed") return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Timed out waiting for Stellar settlement status to resolve");
}

async function main() {
  const payer = requireEnv("STELLAR_TEST_PAYER");
  const recipient = requireEnv("STELLAR_TEST_RECIPIENT");

  console.log(`Payer:     ${payer}`);
  console.log(`Recipient: ${recipient}`);
  console.log(`Amount:    ${formatStroops(AMOUNT_STROOPS)} USDC`);

  const payRes = await fetch(`${API_BASE}/pay`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({
      fromChainId: STELLAR_TESTNET_CHAIN_ID,
      toChainId: STELLAR_TESTNET_CHAIN_ID,
      payer,
      recipient,
      amount: AMOUNT_STROOPS.toString(),
    }),
  });

  if (payRes.status !== 202 && payRes.status !== 200) {
    throw new Error(`POST /pay failed (${payRes.status}): ${await payRes.text()}`);
  }

  const { id, decision } = (await payRes.json()) as PayResponse;
  console.log(`Payment ID: ${id}`);
  console.log(`Fee: ${formatStroops(BigInt(decision.feeAmount))} USDC (${decision.feeBps} bps)`);
  console.log(`Payout: ${formatStroops(BigInt(decision.payoutAmount))} USDC`);

  const finalStatus = await pollStatus(id, 60_000);
  if (finalStatus.state === "failed") {
    throw new Error(`Settlement failed: ${finalStatus.error}`);
  }
  if (finalStatus.state === "released") {
    console.log(`Source Tx: https://stellar.expert/explorer/testnet/tx/${finalStatus.sourceTxHash}`);
    console.log(`Dest Tx:   https://stellar.expert/explorer/testnet/tx/${finalStatus.destTxHash}`);
    console.log(`Summary:   ${finalStatus.explanation}`);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
