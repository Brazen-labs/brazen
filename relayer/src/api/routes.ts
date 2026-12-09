import { createHash, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { isAddress } from "viem";
import { decideRoute, type PaymentRequest, type RouteDecision } from "../agent/router.js";
import { explainRouteDecision } from "../agent/explain.js";
import {
  submitDepositWithAuthorization,
  submitDeposit,
  submitRelease,
} from "../services/relay.js";

export interface PaymentAuthorization {
  validAfter: string;
  validBefore: string;
  nonce: string;
  v: number;
  r: string;
  s: string;
}

export interface PayRequestBody {
  fromChainId: number;
  toChainId: number;
  payer: string;
  recipient: string;
  amount: string;
  authorization?: PaymentAuthorization;
}

export type PaymentStatus =
  | {
      id: string;
      state: "pending_deposit";
      payer: `0x${string}`;
      recipient: `0x${string}`;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
    }
  | {
      id: string;
      state: "deposit_confirmed";
      payer: `0x${string}`;
      recipient: `0x${string}`;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
      sepoliaTxHash: `0x${string}`;
    }
  | {
      id: string;
      state: "released";
      payer: `0x${string}`;
      recipient: `0x${string}`;
      amount: string;
      fromChainId: number;
      toChainId: number;
      createdAt: number;
      sepoliaTxHash: `0x${string}`;
      hskTxHash: `0x${string}`;
      explanation: string;
    }
  | {
      id: string;
      state: "failed";
      payer: `0x${string}`;
      recipient: `0x${string}`;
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

export const SUPPORTED_SOURCE_CHAIN_IDS = [11155111, 84532];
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
    body.payer.toLowerCase(),
    body.recipient.toLowerCase(),
    body.amount,
  ].join(":");
  return createHash("sha256").update(canonical).digest("hex");
}

export function validatePayRequest(body: Partial<PayRequestBody>): string | null {
  if (typeof body.fromChainId !== "number") return "fromChainId is required and must be a number";
  if (!SUPPORTED_SOURCE_CHAIN_IDS.includes(body.fromChainId)) {
    return "fromChainId must be one of: 11155111 (Sepolia), 84532 (Base Sepolia)";
  }
  if (typeof body.toChainId !== "number") return "toChainId is required and must be a number";
  if (typeof body.payer !== "string" || !isAddress(body.payer)) return "payer must be a valid address";
  if (typeof body.recipient !== "string" || !isAddress(body.recipient)) return "recipient must be a valid address";
  if (typeof body.amount !== "string" || !isPositiveBigint(body.amount)) {
    return "amount must be a stringified positive integer";
  }
  if (body.authorization) {
    const auth = body.authorization;
    if (
      typeof auth.validAfter !== "string" ||
      typeof auth.validBefore !== "string" ||
      typeof auth.nonce !== "string" ||
      typeof auth.v !== "number" ||
      typeof auth.r !== "string" ||
      typeof auth.s !== "string"
    ) {
      return "authorization is malformed";
    }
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
    const payer = body.payer as `0x${string}`;
    const recipient = body.recipient as `0x${string}`;
    const amount = BigInt(body.amount);
    const destChainId = BigInt(body.toChainId);

    try {
      const { txHash: sepoliaTxHash } = body.authorization
        ? await submitDepositWithAuthorization({
            payer,
            recipient,
            amount,
            destChainId,
            validAfter: BigInt(body.authorization.validAfter),
            validBefore: BigInt(body.authorization.validBefore),
            nonce: body.authorization.nonce as `0x${string}`,
            v: body.authorization.v,
            r: body.authorization.r as `0x${string}`,
            s: body.authorization.s as `0x${string}`,
            fromChainId: body.fromChainId,
          })
        : await submitDeposit({ payer, recipient, amount, destChainId, fromChainId: body.fromChainId });

      const current = paymentStatuses.get(id);
      if (current) {
        paymentStatuses.set(id, { ...current, state: "deposit_confirmed", sepoliaTxHash });
      }

      const { txHash: hskTxHash } = await submitRelease(recipient, amount, sepoliaTxHash);
      const explanation = await explainRouteDecision(decision);

      const afterDeposit = paymentStatuses.get(id);
      if (afterDeposit) {
        paymentStatuses.set(id, {
          ...afterDeposit,
          state: "released",
          sepoliaTxHash,
          hskTxHash,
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
          payer: payload.payer as `0x${string}`,
          recipient: payload.recipient as `0x${string}`,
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
          payer: payload.payer as `0x${string}`,
          recipient: payload.recipient as `0x${string}`,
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
          payer: payload.payer as `0x${string}`,
          recipient: payload.recipient as `0x${string}`,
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

  router.get("/payments", (req: Request, res: Response) => {
    const payerFilter = typeof req.query.payer === "string" ? req.query.payer.toLowerCase() : null;
    const recipientFilter =
      typeof req.query.recipient === "string" ? req.query.recipient.toLowerCase() : null;
    const stateFilter = typeof req.query.state === "string" ? req.query.state : null;
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 50;

    let items = Array.from(paymentStatuses.values()).sort((a, b) => b.createdAt - a.createdAt);
    if (payerFilter) items = items.filter((p) => p.payer.toLowerCase() === payerFilter);
    if (recipientFilter) items = items.filter((p) => p.recipient.toLowerCase() === recipientFilter);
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
