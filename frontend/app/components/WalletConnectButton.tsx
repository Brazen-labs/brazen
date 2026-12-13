"use client";

import { useEffect, useRef, useState } from "react";
import { useStellarWallet } from "@/app/providers";
import { isStellarAccount, truncateStellarAddress } from "@/lib/stellar";

export default function WalletConnectButton() {
  const { publicKey, isConnected, isConnecting, error, connectFreighter, connectManual, disconnect } =
    useStellarWallet();
  const [open, setOpen] = useState(false);
  const [manualKey, setManualKey] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [open]);

  if (isConnected && publicKey) {
    return (
      <div className="flex items-center gap-2">
        <span className="rounded-full border border-border bg-badge-bg px-3.5 py-2 font-mono text-sm font-medium text-ink">
          {truncateStellarAddress(publicKey)}
        </span>
        <button
          type="button"
          onClick={disconnect}
          className="rounded-full border border-border px-3 py-2 text-sm font-medium text-body transition-colors hover:border-accent hover:text-accent"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        disabled={isConnecting}
        aria-expanded={open}
        className="rounded-full border border-border bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
      >
        {isConnecting ? "Connecting..." : "Connect Stellar"}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 w-80 rounded-2xl border border-border bg-white p-4 shadow-md">
          <p className="text-sm font-semibold text-ink">Connect Stellar Wallet</p>
          <button
            type="button"
            onClick={async () => {
              const ok = await connectFreighter();
              if (ok) setOpen(false);
            }}
            className="mt-3 w-full rounded-full bg-accent px-4 py-2.5 text-sm font-medium text-white hover:opacity-90"
          >
            Connect with Freighter
          </button>

          <div className="mt-4 border-t border-border pt-3">
            <label htmlFor="manual-stellar-key" className="block text-xs font-medium text-body">
              Or paste a Stellar Testnet G... public key
            </label>
            <input
              id="manual-stellar-key"
              type="text"
              placeholder="G..."
              value={manualKey}
              onChange={(e) => setManualKey(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-border px-3 py-2 font-mono text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => {
                connectManual(manualKey);
                if (isStellarAccount(manualKey)) {
                  setOpen(false);
                }
              }}
              className="mt-2 w-full rounded-full border border-border px-3 py-2 text-xs font-medium text-ink hover:border-accent hover:text-accent"
            >
              Use Public Key
            </button>
          </div>

          {error && <p className="mt-2 text-xs font-medium text-accent">{error}</p>}
        </div>
      )}
    </div>
  );
}
