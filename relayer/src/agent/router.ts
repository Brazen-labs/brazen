import {
  STELLAR_TESTNET_CHAIN_ID,
  STELLAR_FUTURENET_CHAIN_ID,
  isStellarAddress,
  getLatestLedger,
} from "../chains/stellar.js";
import { getDestPoolLiquidity } from "../services/liquidity.js";

const ESTIMATED_RELEASE_SECONDS = 5;
const DEFAULT_FEE_BPS = 50n;

export const SUPPORTED_SOURCE_CHAINS = [
  STELLAR_TESTNET_CHAIN_ID,
  STELLAR_FUTURENET_CHAIN_ID,
] as const;

export const DEST_CHAIN_ID = Number(process.env.DEST_CHAIN_ID ?? STELLAR_TESTNET_CHAIN_ID);

export interface PaymentRequest {
  payer: string;
  recipient: string;
  amount: bigint;
  fromChainId: number;
  toChainId: number;
}

export interface RouteDecision {
  viable: boolean;
  reason?: string;
  feeBps: number;
  feeAmount: bigint;
  payoutAmount: bigint;
  sourceLedgerSequence: number;
  destLedgerSequence: number;
  destPoolBalance: bigint;
  destPoolPaused: boolean;
  estimatedSeconds: number;
}

function emptyDecision(overrides: Partial<RouteDecision> & { reason: string }): RouteDecision {
  return {
    viable: false,
    feeBps: 0,
    feeAmount: 0n,
    payoutAmount: 0n,
    sourceLedgerSequence: 0,
    destLedgerSequence: 0,
    destPoolBalance: 0n,
    destPoolPaused: false,
    estimatedSeconds: 0,
    ...overrides,
  };
}

export function computeFee(amount: bigint, feeBps: bigint): { feeAmount: bigint; payoutAmount: bigint } {
  const feeAmount = (amount * feeBps) / 10_000n;
  const payoutAmount = amount - feeAmount;
  return { feeAmount, payoutAmount };
}

export async function decideRoute(request: PaymentRequest): Promise<RouteDecision> {
  if (
    request.fromChainId !== STELLAR_TESTNET_CHAIN_ID &&
    request.fromChainId !== STELLAR_FUTURENET_CHAIN_ID
  ) {
    return emptyDecision({ reason: "UnsupportedSourceChain" });
  }

  if (request.toChainId !== DEST_CHAIN_ID) {
    return emptyDecision({ reason: "UnsupportedDestChain" });
  }

  if (request.amount <= 0n) {
    return emptyDecision({ reason: "ZeroAmount" });
  }

  if (!isStellarAddress(request.recipient)) {
    return emptyDecision({ reason: "InvalidRecipient" });
  }

  const destPoolPaused = process.env.DEST_POOL_PAUSED === "true";
  if (destPoolPaused) {
    return emptyDecision({ reason: "PoolPaused", destPoolPaused: true });
  }

  const feeBpsRaw = BigInt(process.env.DEST_FEE_BPS ?? DEFAULT_FEE_BPS.toString());
  const feeBps = Number(feeBpsRaw);
  const { feeAmount, payoutAmount } = computeFee(request.amount, feeBpsRaw);

  const [destPoolBalance, sourceLedger, destLedger] = await Promise.all([
    getDestPoolLiquidity(),
    getLatestLedger(request.fromChainId),
    getLatestLedger(request.toChainId),
  ]);

  if (destPoolBalance < payoutAmount) {
    return {
      viable: false,
      reason: "InsufficientLiquidity",
      feeBps,
      feeAmount,
      payoutAmount,
      sourceLedgerSequence: sourceLedger.sequence,
      destLedgerSequence: destLedger.sequence,
      destPoolBalance,
      destPoolPaused,
      estimatedSeconds: 0,
    };
  }

  return {
    viable: true,
    feeBps,
    feeAmount,
    payoutAmount,
    sourceLedgerSequence: sourceLedger.sequence,
    destLedgerSequence: destLedger.sequence,
    destPoolBalance,
    destPoolPaused,
    estimatedSeconds: ESTIMATED_RELEASE_SECONDS,
  };
}
