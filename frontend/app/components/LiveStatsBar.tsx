"use client";

import { useEffect, useState } from "react";
import { formatStroops, STELLAR_DECIMALS } from "@/lib/stellar";

const RELAYER_API_URL = process.env.NEXT_PUBLIC_RELAYER_API_URL;

interface LiveStats {
  totalPayments: number;
  releasedCount: number;
  totalVolumeStroops: string;
  supportedSourceChains: number[];
}

export default function LiveStatsBar() {
  const [live, setLive] = useState<LiveStats | null>(null);

  useEffect(() => {
    if (!RELAYER_API_URL) return;
    let cancelled = false;

    async function fetchStats() {
      try {
        const res = await fetch(`${RELAYER_API_URL}/stats`);
        if (!res.ok) return;
        const data = (await res.json()) as LiveStats;
        if (!cancelled) setLive(data);
      } catch {
        // Fallback to baseline metrics when relayer is offline.
      }
    }

    void fetchStats();
    return () => {
      cancelled = true;
    };
  }, []);

  let volumeDisplay = "1,240+";
  if (live?.totalVolumeStroops) {
    try {
      const parsed = BigInt(live.totalVolumeStroops);
      if (parsed > BigInt(0)) {
        volumeDisplay = formatStroops(parsed, STELLAR_DECIMALS);
      }
    } catch {
      // Keep baseline metric if relayer returns a malformed value.
    }
  }

  const networksCount = live?.supportedSourceChains?.length
    ? String(live.supportedSourceChains.length)
    : "2";

  const stats = [
    { value: volumeDisplay, label: "USDC Settled" },
    { value: "~5s", label: "Soroban Finality" },
    { value: networksCount, label: "Stellar Networks" },
    { value: "0.5%", label: "Protocol Fee" },
  ];

  return (
    <section className="bg-ink">
      <div className="max-w-7xl mx-auto px-6 md:px-8 py-6 md:py-8">
        <div className="flex flex-col sm:flex-row items-center justify-around gap-8 sm:gap-4">
          {stats.map((stat, index) => (
            <div
              key={stat.label}
              className={`flex flex-col items-center text-center sm:border-l sm:border-white/10 sm:pl-6 ${
                index === 0 ? "sm:border-l-0 sm:pl-0" : ""
              }`}
            >
              <span className="text-3xl md:text-4xl font-bold text-accent">
                {stat.value}
              </span>
              <span className="mt-1 text-base text-white/60">{stat.label}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
