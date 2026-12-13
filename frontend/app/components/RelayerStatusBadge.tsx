"use client";

import { useEffect, useState } from "react";

const RELAYER_API_URL = process.env.NEXT_PUBLIC_RELAYER_API_URL;

type HealthState =
  | { status: "checking" }
  | { status: "online"; storeBackend?: string }
  | { status: "offline" }
  | { status: "unconfigured" };

export default function RelayerStatusBadge() {
  const [health, setHealth] = useState<HealthState>(() =>
    RELAYER_API_URL ? { status: "checking" } : { status: "unconfigured" },
  );

  useEffect(() => {
    if (!RELAYER_API_URL) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    async function check() {
      try {
        const res = await fetch(`${RELAYER_API_URL}/health`, { signal: controller.signal });
        if (!res.ok) {
          if (!cancelled) setHealth({ status: "offline" });
          return;
        }
        const data = (await res.json()) as { status?: string; storeBackend?: string };
        if (!cancelled) {
          setHealth(
            data.status === "ok"
              ? { status: "online", storeBackend: data.storeBackend }
              : { status: "offline" },
          );
        }
      } catch {
        if (!cancelled) setHealth({ status: "offline" });
      } finally {
        clearTimeout(timer);
      }
    }

    void check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (health.status === "unconfigured") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-white px-3 py-1 text-xs font-medium text-body">
        <span className="h-2 w-2 rounded-full bg-body/50" aria-hidden />
        Relayer not configured
      </span>
    );
  }

  if (health.status === "checking") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-white px-3 py-1 text-xs font-medium text-body">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden />
        Checking relayer...
      </span>
    );
  }

  if (health.status === "online") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-white px-3 py-1 text-xs font-medium text-ink">
        <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
        Relayer online{health.storeBackend ? ` · ${health.storeBackend}` : ""}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-border bg-white px-3 py-1 text-xs font-medium text-accent">
      <span className="h-2 w-2 rounded-full bg-accent" aria-hidden />
      Relayer offline
    </span>
  );
}
