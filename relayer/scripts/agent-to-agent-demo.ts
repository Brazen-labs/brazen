import "dotenv/config";
import { randomUUID } from "node:crypto";
import { formatStroops, STELLAR_TESTNET_CHAIN_ID } from "../src/chains/stellar.js";

const RELAYER_URL = process.env.RELAYER_API_URL ?? `http://localhost:${process.env.PORT ?? 3001}`;
const AMOUNT_STROOPS = 10_000_000n; // 1 USDC (7 decimals)

interface QuoteResponse {
  decision: {
    viable: boolean;
    reason?: string;
    feeBps: number;
    feeAmount: string;
    payoutAmount: string;
    estimatedSeconds: number;
  };
}

interface PayResponse {
  id: string;
  decision: QuoteResponse["decision"];
}

type StatusResponse =
  | { state: "pending_deposit" }
  | { state: "deposit_confirmed"; sourceTxHash: string }
  | { state: "released"; sourceTxHash: string; destTxHash: string; explanation: string }
  | { state: "failed"; error: string };

function timestamp(): string {
  return new Date().toISOString().split("T")[1].replace("Z", "");
}

function log(message: string): void {
  console.log(`[${timestamp()}] ${message}`);
}

async function pollStatus(id: string, timeoutMs: number): Promise<StatusResponse> {
  const deadline = Date.now() + timeoutMs;
  let lastState = "";
  while (Date.now() < deadline) {
    const res = await fetch(`${RELAYER_URL}/status/${id}`);
    if (res.ok) {
      const status = (await res.json()) as StatusResponse;
      if (status.state !== lastState) {
        lastState = status.state;
        log(`Status: ${status.state}`);
      }
      if (status.state === "released" || status.state === "failed") return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Timed out waiting for Stellar settlement to resolve");
}

async function main() {
  const agentA =
    process.env.AGENT_A_ADDRESS ?? "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const agentB =
    process.env.AGENT_B_ADDRESS ?? "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

  console.log("=".repeat(64));
  console.log("Brazen — Stellar Soroban Agent-to-Agent Settlement Demo");
  console.log("=".repeat(64));
  log(`Agent A (payer):     ${agentA}`);
  log(`Agent B (recipient): ${agentB}`);
  log(`Amount:              ${formatStroops(AMOUNT_STROOPS)} USDC`);

  const payload = {
    fromChainId: STELLAR_TESTNET_CHAIN_ID,
    toChainId: STELLAR_TESTNET_CHAIN_ID,
    payer: agentA,
    recipient: agentB,
    amount: AMOUNT_STROOPS.toString(),
  };

  log("1. Requesting dry-run quote via POST /quote...");
  const quoteRes = await fetch(`${RELAYER_URL}/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const quote = (await quoteRes.json()) as QuoteResponse;
  if (!quoteRes.ok || !quote.decision.viable) {
    throw new Error(`Route not viable: ${quote.decision?.reason ?? quoteRes.status}`);
  }
  log(
    `Quote viable: fee=${formatStroops(BigInt(quote.decision.feeAmount))} USDC, payout=${formatStroops(BigInt(quote.decision.payoutAmount))} USDC, est=~${quote.decision.estimatedSeconds}s`,
  );

  log("2. Submitting idempotent payment via POST /pay...");
  const payRes = await fetch(`${RELAYER_URL}/pay`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(payload),
  });
  if (payRes.status !== 202 && payRes.status !== 200) {
    throw new Error(`POST /pay rejected (${payRes.status}): ${await payRes.text()}`);
  }
  const { id } = (await payRes.json()) as PayResponse;
  log(`Accepted with payment ID: ${id}`);

  log("3. Polling settlement status...");
  const finalStatus = await pollStatus(id, 60_000);
  if (finalStatus.state === "failed") {
    throw new Error(`Settlement failed: ${finalStatus.error}`);
  }
  if (finalStatus.state === "released") {
    log(`Source Tx: https://stellar.expert/explorer/testnet/tx/${finalStatus.sourceTxHash}`);
    log(`Dest Tx:   https://stellar.expert/explorer/testnet/tx/${finalStatus.destTxHash}`);
    log(`Summary:   ${finalStatus.explanation}`);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
