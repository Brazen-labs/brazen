"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { isStellarAccount, STELLAR_TESTNET_CHAIN_ID } from "@/lib/stellar";

interface FreighterApi {
  isConnected?: () => Promise<boolean | { isConnected: boolean }>;
  requestAccess?: () => Promise<string | { address: string; error?: string }>;
  getPublicKey?: () => Promise<string>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<string | { signedTxXdr: string; error?: string }>;
}

declare global {
  interface Window {
    freighterApi?: FreighterApi;
  }
}

interface StellarWalletContextValue {
  publicKey: string | null;
  isConnected: boolean;
  isConnecting: boolean;
  networkChainId: number;
  error: string | null;
  connectFreighter: () => Promise<boolean>;
  connectManual: (address: string) => void;
  disconnect: () => void;
  setNetworkChainId: (chainId: number) => void;
  signTransaction: (xdr: string, networkPassphrase?: string) => Promise<string>;
}

const StellarWalletContext = createContext<StellarWalletContextValue | null>(null);

export function useStellarWallet(): StellarWalletContextValue {
  const ctx = useContext(StellarWalletContext);
  if (!ctx) {
    throw new Error("useStellarWallet must be used inside <Providers>");
  }
  return ctx;
}

export default function Providers({ children }: { children: React.ReactNode }) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [networkChainId, setNetworkChainId] = useState<number>(STELLAR_TESTNET_CHAIN_ID);
  const [error, setError] = useState<string | null>(null);

  const connectFreighter = useCallback(async (): Promise<boolean> => {
    setError(null);
    setIsConnecting(true);
    try {
      const api = typeof window !== "undefined" ? window.freighterApi : undefined;
      if (!api) {
        setError("Freighter wallet extension not detected. Install Freighter or enter a Stellar G... address.");
        return false;
      }

      if (api.requestAccess) {
        const res = await api.requestAccess();
        const addr = typeof res === "string" ? res : res.address;
        if (addr && isStellarAccount(addr)) {
          setPublicKey(addr);
          return true;
        }
        throw new Error(typeof res === "object" && res.error ? res.error : "Access declined in Freighter.");
      }

      if (api.getPublicKey) {
        const addr = await api.getPublicKey();
        if (addr && isStellarAccount(addr)) {
          setPublicKey(addr);
          return true;
        }
      }

      throw new Error("Unable to read Stellar public key from Freighter.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect Freighter wallet.");
      return false;
    } finally {
      setIsConnecting(false);
    }
  }, []);

  const connectManual = useCallback((address: string) => {
    const trimmed = address.trim();
    if (!isStellarAccount(trimmed)) {
      setError("Enter a valid Stellar account public key starting with G (56 characters).");
      return;
    }
    setError(null);
    setPublicKey(trimmed);
  }, []);

  const disconnect = useCallback(() => {
    setPublicKey(null);
    setError(null);
  }, []);

  const signTransaction = useCallback(
    async (xdr: string, networkPassphrase = "Test SDF Network ; September 2015"): Promise<string> => {
      const api = typeof window !== "undefined" ? window.freighterApi : undefined;
      if (!api?.signTransaction) {
        throw new Error("Freighter extension with signTransaction is required to sign Soroban XDR.");
      }
      const res = await api.signTransaction(xdr, {
        networkPassphrase,
        address: publicKey ?? undefined,
      });
      if (typeof res === "string") return res;
      if (res.error) throw new Error(res.error);
      if (!res.signedTxXdr) throw new Error("Freighter returned an empty signed XDR.");
      return res.signedTxXdr;
    },
    [publicKey],
  );

  return (
    <StellarWalletContext.Provider
      value={{
        publicKey,
        isConnected: Boolean(publicKey),
        isConnecting,
        networkChainId,
        error,
        connectFreighter,
        connectManual,
        disconnect,
        setNetworkChainId,
        signTransaction,
      }}
    >
      {children}
    </StellarWalletContext.Provider>
  );
}
