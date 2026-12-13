"use client";

import { useEffect, useMemo, useState } from "react";
import { useStellarWallet } from "@/app/providers";
import {
  formatStroops,
  isStellarAddress,
  parseStroops,
  STELLAR_DECIMALS,
  STELLAR_NETWORKS,
  STELLAR_TESTNET_CHAIN_ID,
  type StellarSourceNetwork,
} from "@/lib/stellar";
import ChainSelector from "./ChainSelector";

const RELAYER_API_URL = process.env.NEXT_PUBLIC_RELAYER_API_URL;
const DEST_CHAIN_ID = Number(process.env.NEXT_PUBLIC_DEST_CHAIN_ID ?? STELLAR_TESTNET_CHAIN_ID);
const BRIDGE_FEE_BPS = BigInt(50);

type SubmitPhase = "idle" | "submitting";

interface LiveQuoteDecision {
  viable: boolean;
  reason?: string;
  feeBps: number;
  feeAmount: string;
  payoutAmount: string;
  estimatedSeconds: number;
}

interface BridgeWidgetProps {
  onSubmitted?: (paymentId: string) => void;
}

export default function BridgeWidget({ onSubmitted }: BridgeWidgetProps) {
  const { publicKey, isConnected, setNetworkChainId, signTransaction } = useStellarWallet();

  const [amount, setAmount] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [recipientTouched, setRecipientTouched] = useState(false);
  const [showAdvancedXdr, setShowAdvancedXdr] = useState(false);
  const [xdrInput, setXdrInput] = useState("");
  const [isSigningXdr, setIsSigningXdr] = useState(false);
  const [phase, setPhase] = useState<SubmitPhase>("idle");
  const [formError, setFormError] = useState<string | null>(null);
  const [sourceChain, setSourceChain] = useState<StellarSourceNetwork>("stellarTestnet");
  const [liveQuote, setLiveQuote] = useState<LiveQuoteDecision | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);

  const activeNetwork = STELLAR_NETWORKS[sourceChain];

  function handleChainChange(next: StellarSourceNetwork) {
    setFormError(null);
    setLiveQuote(null);
    setSourceChain(next);
    setNetworkChainId(STELLAR_NETWORKS[next].chainId);
  }

  const recipient = recipientTouched ? recipientInput : publicKey ?? "";

  const amountStroops = useMemo(() => {
    if (!amount) return null;
    return parseStroops(amount, STELLAR_DECIMALS);
  }, [amount]);

  const recipientIsValid = recipient.length > 0 && isStellarAddress(recipient);

  useEffect(() => {
    if (!RELAYER_API_URL || !publicKey || amountStroops === null || !recipientIsValid) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      try {
        const res = await fetch(`${RELAYER_API_URL}/quote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fromChainId: activeNetwork.chainId,
            toChainId: DEST_CHAIN_ID,
            payer: publicKey,
            recipient: recipient.trim(),
            amount: amountStroops.toString(),
          }),
        });
        if (!res.ok && res.status !== 422) return;
        const json = (await res.json()) as { decision?: LiveQuoteDecision };
        if (!cancelled && json.decision) {
          setLiveQuote(json.decision);
        }
      } catch {
        // Keep local fee estimate when relayer is unreachable.
      } finally {
        if (!cancelled) setQuoteLoading(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      setQuoteLoading(false);
    };
  }, [activeNetwork.chainId, amountStroops, publicKey, recipient, recipientIsValid]);

  const effectiveQuote =
    RELAYER_API_URL && publicKey && amountStroops !== null && recipientIsValid ? liveQuote : null;

  const feeStroops =
    effectiveQuote !== null
      ? BigInt(effectiveQuote.feeAmount)
      : amountStroops !== null
        ? (amountStroops * BRIDGE_FEE_BPS) / BigInt(10_000)
        : null;
  const payoutStroops =
    effectiveQuote !== null
      ? BigInt(effectiveQuote.payoutAmount)
      : amountStroops !== null && feeStroops !== null
        ? amountStroops - feeStroops
        : null;
  const feeBpsDisplay = effectiveQuote ? (effectiveQuote.feeBps / 100).toFixed(2) : "0.50";
  const isBusy = phase !== "idle" || isSigningXdr;

  async function handleSignXdr() {
    setFormError(null);
    const raw = xdrInput.trim();
    if (!raw) {
      setFormError("Paste an unsigned Soroban transaction XDR before signing with Freighter.");
      return;
    }
    try {
      setIsSigningXdr(true);
      const signed = await signTransaction(raw, activeNetwork.networkPassphrase);
      setXdrInput(signed);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to sign XDR with Freighter.");
    } finally {
      setIsSigningXdr(false);
    }
  }

  const canSubmit =
    isConnected &&
    Boolean(publicKey) &&
    amountStroops !== null &&
    recipientIsValid &&
    effectiveQuote?.viable !== false &&
    !isBusy;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);

    if (!publicKey) {
      setFormError("Connect your Stellar wallet to continue.");
      return;
    }
    if (amountStroops === null) {
      setFormError("Enter a valid USDC amount greater than 0 (up to 7 decimal places).");
      return;
    }
    if (!recipientIsValid) {
      setFormError("Enter a valid Stellar recipient address (G... or C...).");
      return;
    }
    if (!RELAYER_API_URL) {
      setFormError("Settlement relayer is misconfigured: missing NEXT_PUBLIC_RELAYER_API_URL.");
      return;
    }

    const idempotencyKey =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    try {
      setPhase("submitting");

      const response = await fetch(`${RELAYER_API_URL}/pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          fromChainId: activeNetwork.chainId,
          toChainId: DEST_CHAIN_ID,
          payer: publicKey,
          recipient: recipient.trim(),
          amount: amountStroops.toString(),
          ...(xdrInput.trim() ? { signedXdr: xdrInput.trim() } : {}),
        }),
      });

      if (response.status !== 202 && response.status !== 200) {
        let message = `Relayer rejected the request (${response.status}).`;
        try {
          const body = await response.json();
          if (body?.error || body?.message) {
            message = body.error ?? body.message;
          }
        } catch {}
        setFormError(message);
        setPhase("idle");
        return;
      }

      const body = await response.json();
      setPhase("idle");
      setAmount("");
      setXdrInput("");
      onSubmitted?.(body.id);
    } catch (err) {
      setPhase("idle");
      setFormError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-border bg-white p-6 md:p-8 shadow-sm">
      <h2 className="text-2xl font-bold tracking-tight text-ink">
        Settle USDC on Stellar Soroban
      </h2>
      <p className="mt-1 text-base text-body">
        Escrow SEP-41 USDC in <code className="font-mono text-sm">source_vault</code> and release
        instantly from <code className="font-mono text-sm">dest_pool</code>.
      </p>

      <div className="mt-6">
        <ChainSelector
          selected={sourceChain}
          onChange={handleChainChange}
          disabled={isBusy}
        />
      </div>

      <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-5">
        <div>
          <label htmlFor="amount" className="block text-base font-medium text-ink">
            Amount (USDC)
          </label>
          <div className="relative mt-1.5">
            <input
              id="amount"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              placeholder="10.0"
              value={amount}
              onChange={(event) => {
                setLiveQuote(null);
                setAmount(event.target.value);
              }}
              disabled={!isConnected || isBusy}
              className="w-full rounded-xl border border-border px-4 py-3 text-base text-ink outline-none focus:border-accent disabled:bg-gray-50 disabled:text-body"
            />
          </div>
        </div>

        {amountStroops !== null && payoutStroops !== null && feeStroops !== null && (
          <div className="rounded-xl bg-badge-bg px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-base font-medium text-ink">
                Recipient receives
                {quoteLoading ? (
                  <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs font-medium text-body">
                    Updating quote...
                  </span>
                ) : effectiveQuote ? (
                  <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs font-medium text-accent">
                    Live quote
                  </span>
                ) : null}
              </span>
              <span className="text-base font-semibold text-ink">
                {formatStroops(payoutStroops, STELLAR_DECIMALS)} USDC
              </span>
            </div>
            <p className="mt-1 text-sm text-body">
              via Stellar Soroban · Protocol fee ({feeBpsDisplay}%):{" "}
              {formatStroops(feeStroops, STELLAR_DECIMALS)} USDC
              {effectiveQuote && effectiveQuote.viable
                ? ` · ~${effectiveQuote.estimatedSeconds}s`
                : ""}
            </p>
            {effectiveQuote && !effectiveQuote.viable && (
              <p className="mt-1.5 text-sm font-medium text-accent">
                Route currently unavailable: {effectiveQuote.reason ?? "Insufficient liquidity"}
              </p>
            )}
          </div>
        )}

        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="recipient" className="block text-base font-medium text-ink">
              Recipient (Stellar Address)
            </label>
            {recipientTouched && publicKey && recipient.trim() !== publicKey && (
              <button
                type="button"
                onClick={() => {
                  setLiveQuote(null);
                  setRecipientTouched(false);
                  setRecipientInput("");
                }}
                disabled={isBusy}
                className="text-xs font-medium text-accent hover:underline disabled:opacity-50"
              >
                Use my wallet
              </button>
            )}
          </div>
          <input
            id="recipient"
            type="text"
            placeholder="G..."
            value={recipient}
            onChange={(event) => {
              setLiveQuote(null);
              setRecipientTouched(true);
              setRecipientInput(event.target.value);
            }}
            disabled={!isConnected || isBusy}
            className="mt-1.5 w-full rounded-xl border border-border px-4 py-3 font-mono text-sm text-ink outline-none focus:border-accent disabled:bg-gray-50 disabled:text-body"
          />
          <p className="mt-1.5 text-sm text-body">
            Defaults to your connected Stellar public key — or paste any G... / C... address to pay
            another user or agent.
          </p>
          {recipient.length > 0 && !recipientIsValid && (
            <p className="mt-1.5 text-sm font-medium text-accent">
              Enter a valid 56-character Stellar address (G... or C...).
            </p>
          )}
        </div>

        <div className="rounded-xl border border-border bg-surface/60 px-4 py-3">
          <button
            type="button"
            onClick={() => setShowAdvancedXdr((prev) => !prev)}
            className="flex w-full items-center justify-between text-left text-sm font-medium text-ink"
          >
            <span>Advanced: Attach or sign Soroban XDR</span>
            <span className="text-xs text-body">{showAdvancedXdr ? "Hide" : "Optional"}</span>
          </button>
          {showAdvancedXdr && (
            <div className="mt-3 flex flex-col gap-2">
              <textarea
                rows={3}
                value={xdrInput}
                onChange={(e) => setXdrInput(e.target.value)}
                disabled={!isConnected || isBusy}
                placeholder="Paste unsigned or signed base64 Soroban XDR..."
                className="w-full rounded-xl border border-border bg-white px-3 py-2 font-mono text-xs text-ink outline-none focus:border-accent disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => void handleSignXdr()}
                disabled={!isConnected || isBusy || !xdrInput.trim()}
                className="self-start rounded-full border border-border bg-white px-3.5 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSigningXdr ? "Signing with Freighter..." : "Sign XDR with Freighter"}
              </button>
            </div>
          )}
        </div>

        {!isConnected && (
          <p className="rounded-xl bg-badge-bg px-4 py-3 text-base font-medium text-accent">
            Connect your Stellar wallet in the top navigation bar to continue.
          </p>
        )}

        {formError && (
          <p className="rounded-xl bg-badge-bg px-4 py-3 text-base font-medium text-accent">
            {formError}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="mt-1 w-full rounded-full bg-accent px-6 py-3.5 text-lg font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {phase === "submitting" ? "Submitting to Stellar relayer..." : "Settle Now"}
        </button>
      </form>
    </div>
  );
}
