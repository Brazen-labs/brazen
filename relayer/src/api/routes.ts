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
import { MemoryPaymentStore, type PaymentStore } from "../services/store.js";
import { notifySettlementWebhook } from "../services/webhook.js";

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
  store?: PaymentStore;
}

export const SUPPORTED_SOURCE_CHAIN_IDS = [
  STELLAR_TESTNET_CHAIN_ID,
  STELLAR_FUTURENET_CHAIN_ID,
];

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
  const store = deps.store ?? new MemoryPaymentStore();
  const routeDecider = deps.decideRoute ?? decideRoute;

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

      const current = await store.getPayment(id);
      if (current) {
        await store.setPayment({ ...current, state: "deposit_confirmed", sourceTxHash });
      }

      const { txHash: destTxHash } = await submitRelease(
        body.recipient,
        amount,
        sourceTxHash,
        body.toChainId,
      );
      const explanation = await explainRouteDecision(decision);

      const afterDeposit = await store.getPayment(id);
      if (afterDeposit) {
        const releasedStatus: PaymentStatus = {
          ...afterDeposit,
          state: "released",
          sourceTxHash,
          destTxHash,
          explanation,
        };
        await store.setPayment(releasedStatus);
        void notifySettlementWebhook(releasedStatus);
      }
    } catch (error) {
      const current = await store.getPayment(id);
      if (current) {
        const failedStatus: PaymentStatus = { ...current, state: "failed", error: String(error) };
        await store.setPayment(failedStatus);
        void notifySettlementWebhook(failedStatus);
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

  const MAX_BATCH_QUOTES = 20;

  router.post("/quotes/batch", (req: Request, res: Response) => {
    const body = req.body as { requests?: Partial<PayRequestBody>[] };
    if (!Array.isArray(body?.requests) || body.requests.length === 0) {
      res.status(400).json({ error: "requests must be a non-empty array of quote payloads" });
      return;
    }
    if (body.requests.length > MAX_BATCH_QUOTES) {
      res.status(400).json({ error: `requests cannot exceed ${MAX_BATCH_QUOTES} items per batch` });
      return;
    }

    const requests = body.requests;
    void (async () => {
      try {
        const results = await Promise.all(
          requests.map(async (item, index) => {
            const validationError = validatePayRequest(item);
            if (validationError) {
              return { index, viable: false, error: validationError };
            }
            const payload = item as PayRequestBody;
            try {
              const decision = await routeDecider({
                payer: payload.payer,
                recipient: payload.recipient,
                amount: BigInt(payload.amount),
                fromChainId: payload.fromChainId,
                toChainId: payload.toChainId,
              });
              return { index, viable: decision.viable, decision };
            } catch (error) {
              return { index, viable: false, error: String(error) };
            }
          }),
        );
        res.status(200).json(toJsonSafe({ results }));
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

    void (async () => {
      try {
        if (rawKey) {
          const existing = await store.getIdempotency(rawKey);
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
        await store.setPayment({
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
          await store.setIdempotency(rawKey, { id, fingerprint, decision });
        }

        res.status(202).json(toJsonSafe({ id, decision }));

        void executor(id, payload, decision);
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  router.get("/ready", (_req: Request, res: Response) => {
    void (async () => {
      try {
        const paymentsTracked = await store.size();
        res.status(200).json({ ready: true, paymentsTracked });
      } catch (error) {
        res.status(503).json({ ready: false, error: String(error) });
      }
    })();
  });

  router.get("/metrics", (_req: Request, res: Response) => {
    void (async () => {
      try {
        const counts: Record<PaymentStatus["state"], number> = {
          pending_deposit: 0,
          deposit_confirmed: 0,
          released: 0,
          failed: 0,
        };
        let totalVolumeStroops = 0n;
        const allPayments = await store.listPayments();
        for (const payment of allPayments) {
          counts[payment.state] += 1;
          try {
            totalVolumeStroops += BigInt(payment.amount);
          } catch {}
        }
        const events = store.listEvents ? await store.listEvents(200) : [];

        const lines = [
          "# HELP brazen_store_ready Whether the relayer payment store is reachable (1 = ready, 0 = not ready)",
          "# TYPE brazen_store_ready gauge",
          "brazen_store_ready 1",
          "# HELP brazen_payments_total Total tracked settlement payments by state",
          "# TYPE brazen_payments_total gauge",
          `brazen_payments_total{state="pending_deposit"} ${counts.pending_deposit}`,
          `brazen_payments_total{state="deposit_confirmed"} ${counts.deposit_confirmed}`,
          `brazen_payments_total{state="released"} ${counts.released}`,
          `brazen_payments_total{state="failed"} ${counts.failed}`,
          "# HELP brazen_volume_stroops_total Cumulative settlement volume in 7-decimal stroops",
          "# TYPE brazen_volume_stroops_total counter",
          `brazen_volume_stroops_total ${totalVolumeStroops.toString()}`,
          "# HELP brazen_events_indexed_total Number of Soroban contract events indexed",
          "# TYPE brazen_events_indexed_total gauge",
          `brazen_events_indexed_total ${events.length}`,
          "# HELP brazen_process_uptime_seconds Relayer process uptime in seconds",
          "# TYPE brazen_process_uptime_seconds gauge",
          `brazen_process_uptime_seconds ${Math.floor(process.uptime())}`,
          "",
        ];
        res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
        res.status(200).send(lines.join("\n"));
      } catch (error) {
        res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
        res.status(503).send(`# ERROR ${String(error)}\nbrazen_store_ready 0\n`);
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
    void (async () => {
      try {
        let releasedCount = 0;
        let failedCount = 0;
        let pendingCount = 0;
        let totalVolumeStroops = 0n;

        const allPayments = await store.listPayments();
        for (const payment of allPayments) {
          try {
            totalVolumeStroops += BigInt(payment.amount);
          } catch {}
          if (payment.state === "released") releasedCount += 1;
          else if (payment.state === "failed") failedCount += 1;
          else pendingCount += 1;
        }

        res.json(
          toJsonSafe({
            totalPayments: allPayments.length,
            releasedCount,
            failedCount,
            pendingCount,
            totalVolumeStroops,
            decimals: STELLAR_DECIMALS,
            supportedSourceChains: SUPPORTED_SOURCE_CHAIN_IDS,
            destChainId: DEST_CHAIN_ID,
          }),
        );
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  const VALID_PAYMENT_STATES = new Set([
    "pending_deposit",
    "deposit_confirmed",
    "released",
    "failed",
  ]);

  router.get("/payments", (req: Request, res: Response) => {
    void (async () => {
      try {
        const payerFilter = typeof req.query.payer === "string" ? req.query.payer.trim() : null;
        const recipientFilter = typeof req.query.recipient === "string" ? req.query.recipient.trim() : null;
        const stateFilter = typeof req.query.state === "string" ? req.query.state.trim() : null;
        if (stateFilter && !VALID_PAYMENT_STATES.has(stateFilter)) {
          res.status(400).json({
            error: "state must be one of: pending_deposit, deposit_confirmed, released, failed",
          });
          return;
        }
        const rawLimit = Number(req.query.limit ?? 50);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 50;
        const rawOffset = Number(req.query.offset ?? 0);
        const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

        let items = (await store.listPayments()).sort((a, b) => b.createdAt - a.createdAt);
        if (payerFilter) items = items.filter((p) => p.payer === payerFilter);
        if (recipientFilter) items = items.filter((p) => p.recipient === recipientFilter);
        if (stateFilter) items = items.filter((p) => p.state === stateFilter);

        res.json(
          toJsonSafe({
            data: items.slice(offset, offset + limit),
            total: items.length,
            limit,
            offset,
          }),
        );
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  router.get("/events", (req: Request, res: Response) => {
    void (async () => {
      try {
        const rawLimit = Number(req.query.limit ?? 50);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 50;
        const events = store.listEvents ? await store.listEvents(limit) : [];
        res.json(toJsonSafe({ data: events, total: events.length }));
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  router.get("/status/:id", (req: Request, res: Response) => {
    void (async () => {
      try {
        const status = await store.getPayment(req.params.id);
        if (!status) {
          res.status(404).json({ error: `No payment found with id ${req.params.id}` });
          return;
        }
        res.json(toJsonSafe(status));
      } catch (error) {
        res.status(500).json({ error: String(error) });
      }
    })();
  });

  return router;
}
