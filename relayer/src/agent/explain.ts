import Anthropic from "@anthropic-ai/sdk";
import { formatStroops, STELLAR_DECIMALS } from "../chains/stellar.js";
import type { RouteDecision } from "./router.js";

const EXPLAIN_MODEL = "claude-haiku-4-5";
const EXPLAIN_TIMEOUT_MS = 5000;
const DEFAULT_TOKEN_DECIMALS = STELLAR_DECIMALS;
const DEFAULT_TOKEN_SYMBOL = "USDC";

interface ExplainContext {
  tokenSymbol?: string;
  tokenDecimals?: number;
}

const REJECTION_MESSAGES: Record<string, string> = {
  InsufficientLiquidity:
    "Settlement unavailable right now — the Stellar destination pool doesn't have enough liquidity for this amount.",
  PoolPaused: "Settlement is temporarily paused by the pool administrator.",
  ZeroAmount: "This payment amount must be greater than zero.",
  InvalidRecipient: "A valid Stellar address (G... or C...) is required.",
  UnsupportedSourceChain:
    "Unsupported source network — use Stellar Testnet (1001) or Stellar Futurenet (1002).",
  UnsupportedDestChain: "Unsupported destination network for this relayer.",
};

function explainRejection(reason: string | undefined): string {
  if (reason && REJECTION_MESSAGES[reason]) {
    return REJECTION_MESSAGES[reason];
  }
  return "Settlement unavailable right now — this payment can't be routed.";
}

function templatedStatus(decision: RouteDecision, tokenSymbol: string, tokenDecimals: number): string {
  const feeDisplay = formatStroops(decision.feeAmount, tokenDecimals);
  return `Settled via Stellar Soroban · fee ${feeDisplay} ${tokenSymbol} · ~${decision.estimatedSeconds}s`;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("explain timeout")), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

async function generateLlmSummary(
  decision: RouteDecision,
  tokenSymbol: string,
  tokenDecimals: number,
): Promise<string> {
  const client = new Anthropic();
  const feeDisplay = formatStroops(decision.feeAmount, tokenDecimals);
  const payoutDisplay = formatStroops(decision.payoutAmount, tokenDecimals);

  const response = await withTimeout(
    client.messages.create({
      model: EXPLAIN_MODEL,
      max_tokens: 100,
      messages: [
        {
          role: "user",
          content:
            "Write one short, natural sentence for a UI status message summarizing a completed Stellar Soroban payment. " +
            "Use only these facts, do not invent anything: " +
            `settled via Stellar Soroban, fee ${feeDisplay} ${tokenSymbol}, payout ${payoutDisplay} ${tokenSymbol}, ` +
            `estimated time ${decision.estimatedSeconds} seconds. ` +
            "Style example: 'Settled via Stellar Soroban, fee 0.05 USDC, payout 9.95 USDC, finalized in ~5s.' " +
            "Respond with only the sentence, no preamble or quotes.",
        },
      ],
    }),
    EXPLAIN_TIMEOUT_MS,
  );

  const textBlock = response.content.find((block) => block.type === "text");
  const text = textBlock && "text" in textBlock ? textBlock.text.trim() : "";
  if (!text) {
    throw new Error("empty LLM response");
  }
  return text;
}

export async function explainRouteDecision(
  decision: RouteDecision,
  context?: ExplainContext,
): Promise<string> {
  if (!decision.viable) {
    return explainRejection(decision.reason);
  }

  const tokenSymbol = context?.tokenSymbol ?? DEFAULT_TOKEN_SYMBOL;
  const tokenDecimals = context?.tokenDecimals ?? DEFAULT_TOKEN_DECIMALS;

  if (!process.env.ANTHROPIC_API_KEY) {
    return templatedStatus(decision, tokenSymbol, tokenDecimals);
  }

  try {
    return await generateLlmSummary(decision, tokenSymbol, tokenDecimals);
  } catch {
    return templatedStatus(decision, tokenSymbol, tokenDecimals);
  }
}
