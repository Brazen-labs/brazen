"use client";

import { useEffect, useState } from "react";
import { getStellarNetworkByChainId } from "@/lib/stellar";

type PaymentStatus =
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

const RELAYER_URL = process.env.NEXT_PUBLIC_RELAYER_API_URL;
const POLL_INTERVAL_MS = 2000;
const MAX_CONSECUTIVE_FAILURES = 3;

function Spinner() {
  return (
    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-accent border-t-transparent" />
  );
}

function ElapsedTime({ createdAt, frozen }: { createdAt: number; frozen: boolean }) {
  const [elapsedMs, setElapsedMs] = useState(() => Date.now() - createdAt);

  useEffect(() => {
    if (frozen) return;
    const interval = setInterval(() => {
      setElapsedMs(Date.now() - createdAt);
    }, 250);
    return () => clearInterval(interval);
  }, [createdAt, frozen]);

  const seconds = Math.max(0, elapsedMs / 1000).toFixed(1);
  return <span>{seconds}s elapsed</span>;
}

function ExplorerLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-2 text-base font-medium text-ink transition-colors hover:border-accent hover:text-accent"
    >
      {label}
      <span aria-hidden>↗</span>
    </a>
  );
}

export default function StatusTracker({ paymentId }: { paymentId: string }) {
  const [status, setStatus] = useState<PaymentStatus | null>(null);
  const [failureCount, setFailureCount] = useState(0);
  const [notFound, setNotFound] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let consecutiveFailures = 0;

    const recordFailure = () => {
      consecutiveFailures += 1;
      setFailureCount(consecutiveFailures);
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const poll = async () => {
      if (!RELAYER_URL) {
        consecutiveFailures = MAX_CONSECUTIVE_FAILURES;
        setFailureCount(MAX_CONSECUTIVE_FAILURES);
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
        return;
      }
      try {
        const res = await fetch(`${RELAYER_URL}/status/${paymentId}`);

        if (cancelled) return;

        if (res.status === 404) {
          setNotFound(true);
          if (intervalId) {
            clearInterval(intervalId);
            intervalId = null;
          }
          return;
        }

        if (!res.ok) {
          recordFailure();
          return;
        }

        const data = (await res.json()) as PaymentStatus;
        if (cancelled) return;

        consecutiveFailures = 0;
        setFailureCount(0);
        setStatus(data);

        if (data.state === "released" || data.state === "failed") {
          if (intervalId) {
            clearInterval(intervalId);
            intervalId = null;
          }
        }
      } catch {
        if (!cancelled) {
          recordFailure();
        }
      }
    };

    void poll();
    intervalId = setInterval(poll, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (intervalId) clearInterval(intervalId);
    };
  }, [paymentId, retryTick]);

  function handleRetry() {
    setNotFound(false);
    setFailureCount(0);
    setRetryTick((t) => t + 1);
  }

  const connectionLost = notFound || failureCount >= MAX_CONSECUTIVE_FAILURES;

  if (connectionLost && !status) {
    return (
      <div className="rounded-2xl border border-border bg-surface p-6 md:p-8">
        <p className="text-base font-semibold text-ink">
          {notFound ? "Unable to find this payment" : "Lost connection to relayer"}
        </p>
        <p className="mt-2 text-base text-body">
          {notFound
            ? "The relayer doesn't recognize this payment id. It may have restarted, or the id may be incorrect."
            : "We couldn't reach the relayer after several attempts. Check that it's running."}
        </p>
        {!notFound && (
          <button
            type="button"
            onClick={handleRetry}
            className="mt-4 rounded-full border border-border bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent"
          >
            Retry connection
          </button>
        )}
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded-2xl border border-border bg-surface p-6 md:p-8">
        <div className="flex items-center gap-3">
          <Spinner />
          <p className="text-base font-medium text-ink">Fetching Stellar settlement status...</p>
        </div>
      </div>
    );
  }

  if (connectionLost && (status.state === "pending_deposit" || status.state === "deposit_confirmed")) {
    return (
      <div className="rounded-2xl border border-border bg-surface p-6 md:p-8">
        <p className="text-base font-semibold text-ink">Lost connection to relayer</p>
        <p className="mt-2 text-base text-body">
          We couldn&apos;t reach the relayer after several attempts. The last known state was &ldquo;
          {status.state}&rdquo;.
        </p>
        <button
          type="button"
          onClick={handleRetry}
          className="mt-4 rounded-full border border-border bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent"
        >
          Retry connection
        </button>
      </div>
    );
  }

  const sourceNetwork = getStellarNetworkByChainId(status.fromChainId);
  const destNetwork = getStellarNetworkByChainId(status.toChainId);
  const isTerminal = status.state === "released" || status.state === "failed";

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 md:p-8">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center rounded-full bg-badge-bg px-4 py-1.5 text-base font-medium text-accent">
          Payment Status
        </span>
        <span className="text-sm text-body">
          <ElapsedTime createdAt={status.createdAt} frozen={isTerminal} />
        </span>
      </div>

      {status.state === "pending_deposit" && (
        <div className="mt-6 flex items-center gap-3">
          <Spinner />
          <p className="text-base font-medium text-ink">
            Escrowing in source_vault on {sourceNetwork.displayName}...
          </p>
        </div>
      )}

      {status.state === "deposit_confirmed" && (
        <div className="mt-6">
          <div className="flex items-center gap-3">
            <Spinner />
            <p className="text-base font-medium text-ink">
              Deposit confirmed. Releasing from dest_pool on {destNetwork.displayName}...
            </p>
          </div>
          <div className="mt-4">
            <ExplorerLink
              href={sourceNetwork.explorerTxUrl(status.sourceTxHash)}
              label={`View ${sourceNetwork.shortName} deposit`}
            />
          </div>
        </div>
      )}

      {status.state === "released" && (
        <div className="mt-6">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-badge-bg text-accent">
              ✓
            </span>
            <p className="text-base font-semibold text-ink">Settlement complete</p>
          </div>

          <div className="mt-5 rounded-xl border border-border bg-badge-bg/40 p-4">
            <p className="text-lg leading-relaxed text-ink">{status.explanation}</p>
          </div>

          <div className="mt-5 flex flex-wrap gap-3">
            <ExplorerLink
              href={sourceNetwork.explorerTxUrl(status.sourceTxHash)}
              label={`View ${sourceNetwork.shortName} deposit`}
            />
            <ExplorerLink
              href={destNetwork.explorerTxUrl(status.destTxHash)}
              label="View Stellar Expert release"
            />
          </div>
        </div>
      )}

      {status.state === "failed" && (
        <div className="mt-6">
          <p className="text-base font-semibold text-ink">Settlement failed</p>
          <div className="mt-3 rounded-xl border border-border bg-surface p-4">
            <p className="break-words text-base text-body">{status.error}</p>
          </div>
        </div>
      )}
    </div>
  );
}
