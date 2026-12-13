import {
  getDestPoolContractId,
  getLatestLedger,
  getSorobanContractEvents,
  getSourceVaultContractId,
  STELLAR_FUTURENET_CHAIN_ID,
  STELLAR_TESTNET_CHAIN_ID,
  type SorobanContractEvent,
} from "../chains/stellar.js";
import type { PaymentStore } from "./store.js";

const POLL_INTERVAL_MS = 6000;
const MAX_SEEN_EVENT_IDS = 5000;

export interface SorobanWatchedEvent {
  id: string;
  chainId: number;
  contractId: string;
  ledger: number;
  txHash: string;
  topic: string[];
  value: string;
}

function watchContractEvents(
  chainId: number,
  contractId: string,
  onEvent: (event: SorobanWatchedEvent) => void,
  store?: PaymentStore,
): () => void {
  if (!contractId) {
    return () => {};
  }

  let stopped = false;
  let cursorLedger: number | null = null;
  const seenIds = new Set<string>();

  const poll = async () => {
    if (stopped) return;
    try {
      if (cursorLedger === null) {
        const persisted = store?.getCursor ? await store.getCursor(chainId, contractId) : null;
        if (persisted !== null && persisted > 0) {
          cursorLedger = persisted;
        } else {
          const latest = await getLatestLedger(chainId);
          cursorLedger = Math.max(1, latest.sequence - 20);
        }
      }

      const res = await getSorobanContractEvents(chainId, contractId, cursorLedger);
      for (const ev of res.events as SorobanContractEvent[]) {
        if (seenIds.has(ev.id)) continue;
        if (seenIds.size >= MAX_SEEN_EVENT_IDS) {
          const oldest = seenIds.values().next().value;
          if (oldest) seenIds.delete(oldest);
        }
        seenIds.add(ev.id);
        const watched: SorobanWatchedEvent = {
          id: ev.id,
          chainId,
          contractId: ev.contractId,
          ledger: ev.ledger,
          txHash: ev.txHash,
          topic: ev.topic,
          value: ev.value,
        };
        if (store?.recordEvent) {
          await store.recordEvent(watched);
        }
        onEvent(watched);
      }
      if (res.latestLedger >= cursorLedger) {
        cursorLedger = res.latestLedger;
        if (store?.setCursor) {
          await store.setCursor(chainId, contractId, cursorLedger);
        }
      }
    } catch {
      // Transient Soroban RPC errors are retried on the next poll interval.
    }
  };

  void poll();
  const interval = setInterval(() => {
    void poll();
  }, POLL_INTERVAL_MS);

  return () => {
    stopped = true;
    clearInterval(interval);
  };
}

export function watchStellarTestnetDeposits(
  onEvent: (event: SorobanWatchedEvent) => void,
  store?: PaymentStore,
): () => void {
  return watchContractEvents(
    STELLAR_TESTNET_CHAIN_ID,
    getSourceVaultContractId(STELLAR_TESTNET_CHAIN_ID),
    onEvent,
    store,
  );
}

export function watchStellarFuturenetDeposits(
  onEvent: (event: SorobanWatchedEvent) => void,
  store?: PaymentStore,
): () => void {
  return watchContractEvents(
    STELLAR_FUTURENET_CHAIN_ID,
    getSourceVaultContractId(STELLAR_FUTURENET_CHAIN_ID),
    onEvent,
    store,
  );
}

export function watchStellarDestPoolReleases(
  onEvent: (event: SorobanWatchedEvent) => void,
  store?: PaymentStore,
): () => void {
  const destChainId = Number(process.env.DEST_CHAIN_ID ?? STELLAR_TESTNET_CHAIN_ID);
  return watchContractEvents(destChainId, getDestPoolContractId(), onEvent, store);
}
