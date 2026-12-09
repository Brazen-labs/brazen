import { createHash, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import {
  getStellarNetwork,
  isStellarAddress,
  STELLAR_DECIMALS,
  STELLAR_FUTURENET_CHAIN_ID,
  STELLAR_TESTNET_CHAIN_ID,
} from "../chains/stellar.js";
import { decideRoute, DEST_CHAIN_ID, type PaymentRequest, type RouteDecision } from "../agent/router.js";
import { explainRouteDecision } from "../agent/explain.js";
import { submitDeposit, submitRelease } from "../services/relay.js";

export interface PayRequestBody {
  fromChainId: number;
  toChainId: number;
  payer: string;
  recipient: string;
  amount: string;
  signedXdr?: string;
}

export type PaymentStatus =
  | {
      id: string;
      state: "pending_deposit";
      payer: string;
      recipient: string;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
    }
  | {
      id: string;
      state: "deposit_confirmed";
      payer: string;
      recipient: string;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
      sourceTxHash: string;
    }
  | {
      id: string;
      state: "released";
      payer: string;
      recipient: string;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
      sourceTxHash: string;
      destTxHash: string;
      explanation: string;
    }
  | {
      id: string;
      state: "failed";
      payer: string;
      recipient: string;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
      error: string;
    };

export interface ApiRouterDeps {
  decideRoute?: (request: PaymentRequest) => Promise<RouteDecision>;
  executePayment?: (id: string, body: PayRequestBody, decision: RouteDecision) => Promise<void>;
}

interface IdempotencyRecord {
  id: string;
  fingerprint: string;
  decision: RouteDecision;
}

export const SUPPORTED_SOURCE_CHAIN_IDS = [
  STELLAR_TESTNET_CHAIN_ID,
  STELLAR_FUTURENET_CHAIN_ID,
];
const MAX_STORED_PAYMENTS = 1000;

export function toJsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function isPositiveBigint(value: string): boolean {
  try {
    return BigInt(value) > 0n;
  } catch {
    return false;
  }
}

export function payloadFingerprint(body: PayRequestBody): string {
  const canonical = [
    body.fromChainId,
    body.toChainId,
    body.payer.trim(),
    body.recipient.trim(),
    body.amount,
  ].join(":");
  return createHash("sha256").update(canonical).digest("hex");
}

export function validatePayRequest(body: Partial<PayRequestBody>): string | null {
  if (typeof body.fromChainId !== "number") return "fromChainId is required and must be a number";
  if (!SUPPORTED_SOURCE_CHAIN_IDS.includes(body.fromChainId)) {
    return "fromChainId must be one of: 1001 (Stellar Testnet), 1002 (Stellar Futurenet)";
  }
  if (typeof body.toChainId !== "number") return "toChainId is required and must be a number";
  if (typeof body.payer !== "string" || !isStellarAddress(body.payer)) {
    return "payer must be a valid Stellar address (G... or C...)";
  }
  if (typeof body.recipient !== "string" || !isStellarAddress(body.recipient)) {
    return "recipient must be a valid Stellar address (G... or C...)";
  }
  if (typeof body.amount !== "string" || !isPositiveBigint(body.amount)) {
    return "amount must be a stringified positive integer (stroops)";
  }
  if (body.signedXdr !== undefined && (typeof body.signedXdr !== "string" || body.signedXdr.trim().length === 0)) {
    return "signedXdr must be a non-empty base64 XDR string when provided";
  }
  return null;
}

export function createApiRouter(deps: ApiRouterDeps = {}): Router {
  const router = Router();
  const paymentStatuses = new Map<string, PaymentStatus>();
  const idempotencyRecords = new Map<string, IdempotencyRecord>();
  const routeDecider = deps.decideRoute ?? decideRoute;

  function recordPayment(status: PaymentStatus) {
    if (paymentStatuses.size >= MAX_STORED_PAYMENTS && !paymentStatuses.has(status.id)) {
      const oldestKey = paymentStatuses.keys().next().value;
      if (oldestKey) paymentStatuses.delete(oldestKey);
    }
    paymentStatuses.set(status.id, status);
  }

  async function defaultRunDepositAndRelease(
    id: string,
    body: PayRequestBody,
    decision: RouteDecision,
  ): Promise<void> {
    const amount = BigInt(body.amount);
    const destChainId = BigInt(body.toChainId);

    try {
      const { txHash: sourceTxHash } = await submitDeposit({
        payer: body.payer,
        recipient: body.recipient,
        amount,
        destChainId,
        fromChainId: body.fromChainId,
        signedXdr: body.signedXdr,
      });

      const current = paymentStatuses.get(id);
      if (current) {
        paymentStatuses.set(id, { ...current, state: "deposit_confirmed", sourceTxHash });
      }

      const { txHash: destTxHash } = await submitRelease(
        body.recipient,
        amount,
        sourceTxHash,
        body.toChainId,
      );
      const explanation = await explainRouteDecision(decision);

      const afterDeposit = paymentStatuses.get(id);
      if (afterDeposit) {
        paymentStatuses.set(id, {
          ...afterDeposit,
          state: "released",
          sourceTxHash,
          destTxHash,
          explanation,
        });
      }
    } catch (error) {
      const current = paymentStatuses.get(id);
      if (current) {
        paymentStatuses.set(id, { ...current, state: "failed", error: String(error) });
      }
    }
  }

  const executor = deps.executePayment ?? defaultRunDepositAndRelease;

  router.post("/quote", (req: Request, res: Response) => {
    const body = req.body as Partial<PayRequestBody>;
    const validationError = validatePayRequest(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const payload = body as PayRequestBody;
    void (async () => {
      try {
        const decision = await routeDecider({
          payer: payload.payer,
          recipient: payload.recipient,
          amount: BigInt(payload.amount),
          fromChainId: payload.fromChainId,
          toChainId: payload.toChainId,
        });
        res.status(decision.viable ? 200 : 422).json(toJsonSafe({ decision }));
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  router.post("/pay", (req: Request, res: Response) => {
    const body = req.body as Partial<PayRequestBody>;
    const validationError = validatePayRequest(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const payload = body as PayRequestBody;
    const rawKey = req.header("idempotency-key")?.trim();
    const fingerprint = payloadFingerprint(payload);

    if (rawKey) {
      const existing = idempotencyRecords.get(rawKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          res.status(409).json({
            error: "Idempotency-Key already used with a different payment payload",
          });
          return;
        }
        res.status(200).json(
          toJsonSafe({
            id: existing.id,
            decision: existing.decision,
            replayed: true,
          }),
        );
        return;
      }
    }

    void (async () => {
      try {
        const decision = await routeDecider({
          payer: payload.payer,
          recipient: payload.recipient,
          amount: BigInt(payload.amount),
          fromChainId: payload.fromChainId,
          toChainId: payload.toChainId,
        });

        if (!decision.viable) {
          res.status(422).json(toJsonSafe({ error: decision.reason, decision }));
          return;
        }

        const id = randomUUID();
        recordPayment({
          id,
          state: "pending_deposit",
          payer: payload.payer,
          recipient: payload.recipient,
          amount: payload.amount,
          fromChainId: payload.fromChainId,
          toChainId: payload.toChainId,
          createdAt: Date.now(),
        });

        if (rawKey) {
          idempotencyRecords.set(rawKey, { id, fingerprint, decision });
        }

        res.status(202).json(toJsonSafe({ id, decision }));

        void executor(id, payload, decision);
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  router.get("/networks", (_req: Request, res: Response) => {
    const sources = SUPPORTED_SOURCE_CHAIN_IDS.map((id) => {
      const net = getStellarNetwork(id);
      return {
        chainId: net.chainId,
        name: net.name,
        rpcUrl: net.rpcUrl,
        networkPassphrase: net.networkPassphrase,
        explorerTxBaseUrl: net.explorerTxBaseUrl,
        decimals: STELLAR_DECIMALS,
      };
    });
    const destination = getStellarNetwork(DEST_CHAIN_ID);
    res.json({
      protocol: "stellar-soroban",
      asset: "USDC",
      decimals: STELLAR_DECIMALS,
      sources,
      destination: {
        chainId: destination.chainId,
        name: destination.name,
        rpcUrl: destination.rpcUrl,
        networkPassphrase: destination.networkPassphrase,
        explorerTxBaseUrl: destination.explorerTxBaseUrl,
      },
    });
  });

  router.get("/stats", (_req: Request, res: Response) => {
    let releasedCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let totalVolumeStroops = 0n;

    for (const payment of paymentStatuses.values()) {
      try {
        totalVolumeStroops += BigInt(payment.amount);
      } catch {}
      if (payment.state === "released") releasedCount += 1;
      else if (payment.state === "failed") failedCount += 1;
      else pendingCount += 1;
    }

    res.json(
      toJsonSafe({
        totalPayments: paymentStatuses.size,
        releasedCount,
        failedCount,
        pendingCount,
        totalVolumeStroops,
        decimals: STELLAR_DECIMALS,
        supportedSourceChains: SUPPORTED_SOURCE_CHAIN_IDS,
        destChainId: DEST_CHAIN_ID,
      }),
    );
  });

  router.get("/payments", (req: Request, res: Response) => {
    const payerFilter = typeof req.query.payer === "string" ? req.query.payer.trim() : null;
    const recipientFilter = typeof req.query.recipient === "string" ? req.query.recipient.trim() : null;
    const stateFilter = typeof req.query.state === "string" ? req.query.state : null;
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 50;

    let items = Array.from(paymentStatuses.values()).sort((a, b) => b.createdAt - a.createdAt);
    if (payerFilter) items = items.filter((p) => p.payer === payerFilter);
    if (recipientFilter) items = items.filter((p) => p.recipient === recipientFilter);
    if (stateFilter) items = items.filter((p) => p.state === stateFilter);

    res.json(toJsonSafe({ data: items.slice(0, limit), total: items.length }));
  });

  router.get("/status/:id", (req: Request, res: Response) => {
    const status = paymentStatuses.get(req.params.id);
    if (!status) {
      res.status(404).json({ error: `No payment found with id ${req.params.id}` });
      return;
    }
    res.json(toJsonSafe(status));
  });

  return router;
}
