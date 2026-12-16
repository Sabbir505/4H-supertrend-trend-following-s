"use client";

import { useState, useEffect, useMemo } from "react";
import { DashboardLayout } from "@/components/dashboard-layout";
import {
  ArrowUpRight,
  ArrowDownRight,
  History,
  RefreshCw,
} from "lucide-react";
import { getPnlRecords, PnlRecords, PnlRecord } from "@/lib/api";
import { Spinner } from "@/components/spinner";
import { formatTimestamp } from "@/lib/utils";

type Grouping = "day" | "week" | "month";

const BRASS = "#d9a441";

const fmtUsd = (v: number | null, digits = 2) =>
  v == null
    ? "—"
    : `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(digits)}`;

function groupKey(iso: string, g: Grouping): string {
  if (g === "day") return iso.slice(0, 10);
  if (g === "month") return iso.slice(0, 7);
  // ISO week: Monday-start week label = the Monday's date
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - day);
  return monday.toISOString().slice(0, 10);
}

function groupLabel(key: string, g: Grouping): string {
  if (g === "day")
    return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  if (g === "month")
    return new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const end = new Date(`${key}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  return `Week of ${end.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })}`;
}

interface Group {
  key: string;
  label: string;
  records: PnlRecord[];
  pnl: number;
  wins: number;
  losses: number;
  knownUsd: boolean; // false when every record lacks a USD value (estimated mode)
}

export default function HistoryPage() {
  const [data, setData] = useState<PnlRecords | null>(null);
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [symbolFilter, setSymbolFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const fetchData = async () => {
    try {
      setData(await getPnlRecords());
      setUpdatedAt(new Date());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load closed positions");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const symbols = useMemo(() => {
    const set = new Set((data?.records ?? []).map((r) => r.symbol));
    return ["all", ...Array.from(set).sort()];
  }, [data]);

  const groups: Group[] = useMemo(() => {
    const map = new Map<string, Group>();
    for (const r of data?.records ?? []) {
      if (symbolFilter !== "all" && r.symbol !== symbolFilter) continue;
      const key = groupKey(r.time, grouping);
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          label: groupLabel(key, grouping),
          records: [],
          pnl: 0,
          wins: 0,
          losses: 0,
          knownUsd: false,
        };
        map.set(key, g);
      }
      g.records.push(r);
      if (r.pnl_usd != null) {
        g.pnl += r.pnl_usd;
        g.knownUsd = true;
        if (r.pnl_usd >= 0) g.wins += 1;
        else g.losses += 1;
      }
    }
    const out = Array.from(map.values());
    // chronological: oldest group last feels like a ledger you read down;
    // newest first is what a trader wants — newest on top, sorted by key desc.
    out.sort((a, b) => b.key.localeCompare(a.key));
    return out;
  }, [data, grouping, symbolFilter]);

  const totals = useMemo(() => {
    let pnl = 0;
    let wins = 0;
    let losses = 0;
    let n = 0;
    for (const g of groups) {
      pnl += g.pnl;
      wins += g.wins;
      losses += g.losses;
      n += g.records.length;
    }
    return { pnl, wins, losses, n };
  }, [groups]);

  return (
    <DashboardLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 animate-fade-in-up">
          <div>
            <h1
              className="text-3xl text-foreground"
              style={{ fontFamily: "var(--font-display), serif" }}
            >
              History
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Every closed position on the exchange, newest first · UTC
            </p>
          </div>
          <div className="flex items-center gap-3">
            {updatedAt && (
              <span className="text-xs text-muted-foreground hidden sm:block">
                {updatedAt.toLocaleTimeString()}
              </span>
            )}
            <button
              onClick={() => {
                setLoading(true);
                fetchData();
              }}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg glass hover:bg-white/[0.06] transition-all text-xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-3 animate-fade-in-up opacity-0 stagger-1">
          <div className="glass rounded-xl p-1 flex">
            {(["day", "week", "month"] as Grouping[]).map((g) => (
              <button
                key={g}
                onClick={() => setGrouping(g)}
                className={`px-4 py-1.5 rounded-lg text-xs font-medium capitalize transition-all ${
                  grouping === g
                    ? "bg-[rgba(217,164,65,0.14)] text-foreground shadow-[inset_0_0_0_1px_rgba(217,164,65,0.3)]"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
          <select
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            className="glass rounded-xl px-3 py-2 text-xs text-foreground bg-transparent outline-none [&>option]:bg-[#161410]"
          >
            {symbols.map((s) => (
              <option key={s} value={s}>
                {s === "all" ? "All symbols" : s}
              </option>
            ))}
          </select>
          {data && (
            <span className="text-xs text-muted-foreground ml-auto">
              <span className="font-mono text-foreground">{totals.n}</span> closes ·{" "}
              <span
                className={`font-mono ${
                  totals.pnl >= 0 ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {fmtUsd(totals.pnl)}
              </span>{" "}
              · {totals.wins}W / {totals.losses}L
            </span>
          )}
        </div>

        {/* Error state */}
        {error && (
          <div className="glass rounded-2xl p-6 text-center text-sm text-muted-foreground">
            {error}
          </div>
        )}

        {/* Loading */}
        {loading && (
          <div className="glass rounded-2xl">
            <Spinner label="Loading closed positions…" />
          </div>
        )}

        {/* Groups */}
        {!loading && !error && (
          <div className="space-y-4">
            {groups.length === 0 && (
              <div className="glass rounded-2xl p-10 flex flex-col items-center text-muted-foreground">
                <History className="w-8 h-8 mb-2 opacity-30" />
                <p className="text-sm">No closed positions in this filter</p>
              </div>
            )}
            {groups.map((g) => (
              <div key={g.key} className="glass rounded-2xl overflow-hidden animate-fade-in-up">
                {/* Group header / subtotal */}
                <div className="px-5 py-3 flex items-center justify-between border-b border-border bg-white/[0.02]">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-semibold text-foreground">
                      {g.label}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {g.records.length} {g.records.length === 1 ? "close" : "closes"}
                    </span>
                  </div>
                  <div className="flex items-center gap-5">
                    <span className="text-xs text-muted-foreground">
                      {g.wins}W / {g.losses}L
                    </span>
                    <span
                      className={`font-mono text-sm font-bold ${
                        !g.knownUsd
                          ? "text-muted-foreground"
                          : g.pnl >= 0
                            ? "text-emerald-400"
                            : "text-red-400"
                      }`}
                    >
                      {g.knownUsd ? fmtUsd(g.pnl) : "R only"}
                    </span>
                  </div>
                </div>
                {/* Rows */}
                {g.records.map((r) => {
                  const isBuy = r.direction === "BUY";
                  const pos = (r.pnl_usd ?? 0) >= 0;
                  return (
                    <div
                      key={`${r.symbol}-${r.ts}`}
                      className="glass-table-row flex items-center justify-between px-5 py-2.5 border-b border-border/40 last:border-0"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                            r.direction == null
                              ? "bg-white/[0.04] border border-border"
                              : isBuy
                                ? "bg-emerald-500/10 border border-emerald-500/20"
                                : "bg-red-500/10 border border-red-500/20"
                          }`}
                        >
                          {r.direction === "SELL" ? (
                            <ArrowDownRight className="w-3.5 h-3.5 text-red-400" />
                          ) : (
                            <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                            {r.symbol}
                            {r.direction != null && (
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                  isBuy
                                    ? "text-emerald-400 bg-emerald-500/5"
                                    : "text-red-400 bg-red-500/5"
                                }`}
                              >
                                {r.direction}
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatTimestamp(r.time)}
                            {r.exit_reason && ` · ${r.exit_reason}`}
                            {r.direction == null && " · unmatched"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-6">
                        {r.net_r != null && (
                          <span
                            className={`font-mono text-xs hidden sm:block ${
                              r.net_r >= 0 ? "text-emerald-400/80" : "text-red-400/80"
                            }`}
                          >
                            {r.net_r >= 0 ? "+" : ""}
                            {r.net_r.toFixed(2)}R
                          </span>
                        )}
                        <span
                          className={`font-mono text-sm font-semibold w-20 text-right ${
                            r.pnl_usd == null
                              ? "text-muted-foreground"
                              : pos
                                ? "text-emerald-400"
                                : "text-red-400"
                          }`}
                        >
                          {r.pnl_usd != null
                            ? fmtUsd(r.pnl_usd)
                            : r.net_r != null
                              ? `${r.net_r >= 0 ? "+" : ""}${r.net_r.toFixed(2)}R`
                              : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        <p className="text-center text-xs text-muted-foreground">
          Rows come from the exchange&apos;s realized-P&L income stream (excludes commissions and
          funding); direction and R are joined from the bot&apos;s tracker where they match.
        </p>
      </div>
    </DashboardLayout>
  );
}
