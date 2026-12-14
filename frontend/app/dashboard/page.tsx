"use client";

import { useEffect, useMemo, useState } from "react";
import Nav from "../components/Nav";
import Footer from "../components/Footer";
import RelayerStatusBadge from "../components/RelayerStatusBadge";
import {
  formatStroops,
  getStellarNetworkByChainId,
  STELLAR_DECIMALS,
  truncateStellarAddress,
} from "@/lib/stellar";

const RELAYER_API_URL = process.env.NEXT_PUBLIC_RELAYER_API_URL;

type FilterMode = "all" | "self" | "third-party";
type StateFilter = "all" | "released" | "pending" | "failed";
type DashboardTab = "settlements" | "events";

interface IndexedEventItem {
  id: string;
  chainId: number;
  contractId: string;
  ledger: number;
  txHash: string;
  topic: string[];
  value: string;
}

interface PaymentItem {
  id: string;
  state: "pending_deposit" | "deposit_confirmed" | "released" | "failed";
  payer: string;
  recipient: string;
  amount: string;
  fromChainId: number;
  toChainId: number;
  createdAt: number;
  sourceTxHash?: string;
  destTxHash?: string;
}

export default function DashboardPage() {
  const [rows, setRows] = useState<PaymentItem[] | null>(null);
  const [events, setEvents] = useState<IndexedEventItem[] | null>(null);
  const [activeTab, setActiveTab] = useState<DashboardTab>("settlements");
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      setRefreshTick((t) => t + 1);
    }, 10_000);
    return () => clearInterval(interval);
  }, [autoRefresh]);

  useEffect(() => {
    let cancelled = false;

    async function loadHistory() {
      if (!RELAYER_API_URL) {
        setError("Configure NEXT_PUBLIC_RELAYER_API_URL to view live Stellar settlement history.");
        setIsRefreshing(false);
        return;
      }
      try {
        const [paymentsRes, eventsRes] = await Promise.all([
          fetch(`${RELAYER_API_URL}/payments?limit=100`),
          fetch(`${RELAYER_API_URL}/events?limit=100`).catch(() => null),
        ]);
        if (!paymentsRes.ok) {
          throw new Error(`Relayer returned HTTP ${paymentsRes.status}`);
        }
        const json = (await paymentsRes.json()) as { data: PaymentItem[] };
        let parsedEvents: IndexedEventItem[] = [];
        if (eventsRes && eventsRes.ok) {
          const evJson = (await eventsRes.json()) as { data?: IndexedEventItem[] };
          parsedEvents = evJson.data ?? [];
        }
        if (!cancelled) {
          setError(null);
          setRows(json.data ?? []);
          setEvents(parsedEvents);
          setIsRefreshing(false);
        }
      } catch {
        if (!cancelled) {
          setError(
            "Couldn't load Stellar settlement history from the relayer. Check that the relayer is running and try again.",
          );
          setIsRefreshing(false);
        }
      }
    }

    void loadHistory();

    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const filteredRows = useMemo(() => {
    if (!rows) return null;
    const query = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter !== "all") {
        const isSelf = row.payer === row.recipient;
        if (filter === "self" && !isSelf) return false;
        if (filter === "third-party" && isSelf) return false;
      }
      if (stateFilter !== "all") {
        if (stateFilter === "released" && row.state !== "released") return false;
        if (stateFilter === "failed" && row.state !== "failed") return false;
        if (
          stateFilter === "pending" &&
          row.state !== "pending_deposit" &&
          row.state !== "deposit_confirmed"
        ) {
          return false;
        }
      }
      if (query) {
        return (
          row.payer.toLowerCase().includes(query) ||
          row.recipient.toLowerCase().includes(query) ||
          row.id.toLowerCase().includes(query)
        );
      }
      return true;
    });
  }, [rows, filter, stateFilter, searchQuery]);

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    } catch {
      // Clipboard API unavailable in non-secure context.
    }
  }

  function handleExportCsv() {
    if (!filteredRows || filteredRows.length === 0) return;
    const header = [
      "id",
      "network",
      "payer",
      "recipient",
      "type",
      "amount_usdc",
      "state",
      "source_tx",
      "dest_tx",
      "created_at",
    ];
    const escapeCell = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const lines = [
      header.join(","),
      ...filteredRows.map((row) => {
        const sourceNet = getStellarNetworkByChainId(row.fromChainId);
        const type = row.payer === row.recipient ? "self-transfer" : "third-party";
        return [
          row.id,
          sourceNet.displayName,
          row.payer,
          row.recipient,
          type,
          formatStroops(BigInt(row.amount), STELLAR_DECIMALS),
          row.state,
          row.sourceTxHash ?? "",
          row.destTxHash ?? "",
          new Date(row.createdAt).toISOString(),
        ]
          .map(escapeCell)
          .join(",");
      }),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "brazen-settlements.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const summary = useMemo(() => {
    if (!rows) return { count: 0, released: 0, totalVolume: BigInt(0) };
    let released = 0;
    let totalVolume = BigInt(0);
    for (const row of rows) {
      try {
        totalVolume += BigInt(row.amount);
      } catch {}
      if (row.state === "released") released += 1;
    }
    return { count: rows.length, released, totalVolume };
  }, [rows]);

  return (
    <div className="flex flex-col flex-1 bg-surface">
      <Nav />
      <main className="flex flex-col flex-1">
        <section className="max-w-7xl w-full mx-auto px-6 md:px-8 py-12">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-sans font-bold text-4xl tracking-tight text-ink">
                Stellar Settlement History
              </h1>
              <p className="mt-2 text-lg text-body">
                Live SEP-41 USDC deposits and Soroban dest_pool releases across Stellar Testnet &amp;
                Futurenet.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              <RelayerStatusBadge />
              <button
                type="button"
                onClick={() => setAutoRefresh((prev) => !prev)}
                aria-pressed={autoRefresh}
                className={`rounded-full px-3.5 py-2 text-xs font-medium transition-colors ${
                  autoRefresh
                    ? "bg-accent text-white"
                    : "border border-border bg-white text-body hover:border-accent hover:text-ink"
                }`}
              >
                {autoRefresh ? "Auto-refresh: ON (10s)" : "Auto-refresh"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsRefreshing(true);
                  setRefreshTick((t) => t + 1);
                }}
                disabled={isRefreshing}
                className="rounded-full border border-border bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {isRefreshing ? "Refreshing..." : "Refresh"}
              </button>
            </div>
          </div>

          {!error && rows !== null && (
            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-2xl border border-border bg-white p-5">
                <p className="text-sm text-body">Total Transfers</p>
                <p className="mt-1 text-2xl font-bold text-ink">{summary.count}</p>
              </div>
              <div className="rounded-2xl border border-border bg-white p-5">
                <p className="text-sm text-body">Total Volume</p>
                <p className="mt-1 text-2xl font-bold text-ink">
                  {formatStroops(summary.totalVolume, STELLAR_DECIMALS)} USDC
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-white p-5">
                <p className="text-sm text-body">Settled on Stellar</p>
                <p className="mt-1 text-2xl font-bold text-ink">{summary.released}</p>
              </div>
            </div>
          )}

          {!error && rows !== null && (
            <div className="mt-6 flex items-center gap-2 border-b border-border pb-3">
              <button
                type="button"
                onClick={() => setActiveTab("settlements")}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === "settlements"
                    ? "bg-ink text-white"
                    : "border border-border bg-white text-body hover:border-accent hover:text-ink"
                }`}
              >
                Settlements ({rows.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("events")}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === "events"
                    ? "bg-ink text-white"
                    : "border border-border bg-white text-body hover:border-accent hover:text-ink"
                }`}
              >
                Soroban Events ({events?.length ?? 0})
              </button>
            </div>
          )}

          {!error && activeTab === "settlements" && rows !== null && rows.length > 0 && (
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["all", "All"],
                    ["self", "Self-transfer"],
                    ["third-party", "Third-party / Agent payment"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFilter(mode)}
                    className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                      filter === mode
                        ? "bg-accent text-white"
                        : "border border-border bg-white text-body hover:border-accent hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={stateFilter}
                  onChange={(e) => setStateFilter(e.target.value as StateFilter)}
                  aria-label="Filter settlements by status"
                  className="rounded-full border border-border bg-white px-3.5 py-1.5 text-sm font-medium text-ink outline-none focus:border-accent"
                >
                  <option value="all">All statuses</option>
                  <option value="released">Released</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                </select>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search G.../C... address or ID"
                  aria-label="Search settlements by Stellar address or payment ID"
                  className="w-64 rounded-full border border-border bg-white px-4 py-1.5 font-mono text-xs text-ink outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={!filteredRows || filteredRows.length === 0}
                  className="rounded-full border border-border bg-white px-4 py-1.5 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Export CSV
                </button>
              </div>
            </div>
          )}

          <div className="mt-6">
            {error && <p className="text-red-600 text-sm">{error}</p>}

            {!error && activeTab === "events" && (
              <>
                {events === null && (
                  <p className="text-body text-sm">Loading indexed Soroban events...</p>
                )}
                {events !== null && events.length === 0 && (
                  <p className="text-body text-sm">
                    No Soroban contract events indexed yet. Configure contract IDs on the relayer to
                    stream on-chain events.
                  </p>
                )}
                {events !== null && events.length > 0 && (
                  <div className="overflow-x-auto rounded-2xl border border-border bg-white">
                    <table className="w-full text-base">
                      <thead>
                        <tr className="border-b border-border text-left text-body">
                          <th className="px-4 py-3 font-medium">Network</th>
                          <th className="px-4 py-3 font-medium">Ledger</th>
                          <th className="px-4 py-3 font-medium">Contract</th>
                          <th className="px-4 py-3 font-medium">Topics</th>
                          <th className="px-4 py-3 font-medium">Transaction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {events.map((ev) => {
                          const net = getStellarNetworkByChainId(ev.chainId);
                          return (
                            <tr key={ev.id} className="border-b border-border last:border-b-0">
                              <td className="px-4 py-3">
                                <span className="inline-flex items-center rounded-full bg-badge-bg px-3 py-1 text-xs font-medium text-ink">
                                  {net.displayName}
                                </span>
                              </td>
                              <td className="px-4 py-3 font-mono text-sm text-ink">{ev.ledger}</td>
                              <td className="px-4 py-3 font-mono text-sm text-ink">
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(`ev:${ev.id}`, ev.contractId)}
                                  title={`Copy contract ID: ${ev.contractId}`}
                                  className="hover:text-accent transition-colors"
                                >
                                  {copiedKey === `ev:${ev.id}`
                                    ? "Copied!"
                                    : truncateStellarAddress(ev.contractId)}
                                </button>
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-body">
                                {ev.topic.join(", ") || "-"}
                              </td>
                              <td className="px-4 py-3">
                                {ev.txHash ? (
                                  <a
                                    href={net.explorerTxUrl(ev.txHash)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-accent hover:underline"
                                  >
                                    Stellar Expert
                                  </a>
                                ) : (
                                  <span className="text-body">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}

            {!error && activeTab === "settlements" && filteredRows === null && (
              <p className="text-body text-sm">Loading Stellar settlement history...</p>
            )}

            {!error && activeTab === "settlements" && filteredRows !== null && filteredRows.length === 0 && (
              <p className="text-body text-sm">
                {rows && rows.length > 0
                  ? "No transfers match this filter."
                  : "No Stellar settlements recorded yet."}
              </p>
            )}

            {!error && activeTab === "settlements" && filteredRows !== null && filteredRows.length > 0 && (
              <div className="overflow-x-auto rounded-2xl border border-border bg-white">
                <table className="w-full text-base">
                  <thead>
                    <tr className="border-b border-border text-left text-body">
                      <th className="px-4 py-3 font-medium">Network</th>
                      <th className="px-4 py-3 font-medium">Payer</th>
                      <th className="px-4 py-3 font-medium">Recipient</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Amount</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Source Tx</th>
                      <th className="px-4 py-3 font-medium">Release Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row) => {
                      const isSelf = row.payer === row.recipient;
                      const sourceNet = getStellarNetworkByChainId(row.fromChainId);
                      const destNet = getStellarNetworkByChainId(row.toChainId);

                      return (
                        <tr key={row.id} className="border-b border-border last:border-b-0">
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center rounded-full bg-badge-bg px-3 py-1 text-xs font-medium text-ink">
                              {sourceNet.displayName}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-sm text-ink">
                            <button
                              type="button"
                              onClick={() => void handleCopy(`${row.id}:payer`, row.payer)}
                              title={`Copy payer address: ${row.payer}`}
                              className="hover:text-accent transition-colors"
                            >
                              {copiedKey === `${row.id}:payer`
                                ? "Copied!"
                                : truncateStellarAddress(row.payer)}
                            </button>
                          </td>
                          <td className="px-4 py-3 font-mono text-sm text-ink">
                            <button
                              type="button"
                              onClick={() => void handleCopy(`${row.id}:recipient`, row.recipient)}
                              title={`Copy recipient address: ${row.recipient}`}
                              className="hover:text-accent transition-colors"
                            >
                              {copiedKey === `${row.id}:recipient`
                                ? "Copied!"
                                : truncateStellarAddress(row.recipient)}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            {isSelf ? (
                              <span className="inline-flex items-center rounded-full bg-badge-bg text-body px-3 py-1 text-xs font-medium">
                                Self-transfer
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-accent text-white px-3 py-1 text-xs font-semibold">
                                Agent / 3rd-party
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-ink">
                            {formatStroops(BigInt(row.amount), STELLAR_DECIMALS)} USDC
                          </td>
                          <td className="px-4 py-3 text-ink">
                            <div className="flex flex-col">
                              <span className="capitalize">{row.state.replace("_", " ")}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(`${row.id}:id`, row.id)}
                                title={`Copy payment ID: ${row.id}`}
                                className="self-start font-mono text-xs text-body hover:text-accent transition-colors"
                              >
                                {copiedKey === `${row.id}:id` ? "ID copied!" : `${row.id.slice(0, 8)}...`}
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {row.sourceTxHash ? (
                              <a
                                href={sourceNet.explorerTxUrl(row.sourceTxHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="text-accent hover:underline"
                              >
                                Stellar Expert
                              </a>
                            ) : (
                              <span className="text-body">-</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {row.destTxHash ? (
                              <a
                                href={destNet.explorerTxUrl(row.destTxHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="text-accent hover:underline"
                              >
                                Stellar Expert
                              </a>
                            ) : (
                              <span className="text-body">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
