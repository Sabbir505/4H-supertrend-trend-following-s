"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { DashboardLayout } from "@/components/dashboard-layout";
import { Badge } from "@/components/ui/badge";
import {
  ArrowUpRight,
  ArrowDownRight,
  CalendarDays,
  RefreshCw,
  Activity,
  Clock,
  Wallet,
} from "lucide-react";
import {
  getOpenPositions,
  OpenPosition,
  getPnlSummary,
  PnlSummary,
  getDailyPnl,
  DailyPnl,
  getKlines,
  KlineData,
} from "@/lib/api";
import { PnlHeatmap } from "@/components/pnl-heatmap";
import { Sparkline } from "@/components/sparkline";
import { formatPrice, formatTimestamp } from "@/lib/utils";

export default function PositionsPage() {
  const [positions, setPositions] = useState<OpenPosition[]>([]);
  const [summary, setSummary] = useState<PnlSummary | null>(null);
  const [daily, setDaily] = useState<DailyPnl | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [klines, setKlines] = useState<Record<string, KlineData>>({});
  const [klinesReady, setKlinesReady] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      // Summary/daily failure (e.g. older backend) must not take the page
      // down; the header falls back to open-positions-only totals.
      const [data, sum, day] = await Promise.all([
        getOpenPositions(),
        getPnlSummary().catch(() => null),
        getDailyPnl().catch(() => null),
      ]);
      setPositions(data);
      setSummary(sum);
      setDaily(day);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to fetch open positions"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    if (!autoRefresh) return;
    const interval = setInterval(fetchData, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchData]);

  // Sparklines for the position symbols (entry line shows where we're in/out
  // of profit at a glance). Prices also power the card's "current" column,
  // falling back to the API's enriched current_price when absent.
  useEffect(() => {
    const symbols = Array.from(new Set(positions.map((p) => p.symbol)));
    if (symbols.length === 0) return;
    let cancelled = false;
    setKlinesReady(false);
    getKlines(symbols)
      .then((data) => {
        if (!cancelled) {
          setKlines(data);
          setKlinesReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) setKlinesReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [positions]);

  const totals = useMemo(() => {
    let pnlUsd = 0;
    let winners = 0;
    let losers = 0;
    for (const p of positions) {
      if (p.pnl_usd != null) {
        pnlUsd += p.pnl_usd;
        if (p.pnl_usd >= 0) winners += 1;
        else losers += 1;
      }
    }
    return { pnlUsd, winners, losers };
  }, [positions]);

  // The heatmap shows only the CURRENT month's realized P/L (the all-time
  // grid lives on the history page); UTC months match the backend's day keys.
  const monthView = useMemo(() => {
    if (!daily || daily.days.length === 0) return null;
    const prefix = new Date().toISOString().slice(0, 7); // "YYYY-MM"
    const days = daily.days.filter((d) => d.date.startsWith(prefix));
    const label = new Date(`${prefix}-01T00:00:00Z`).toLocaleDateString(
      "en-US", { month: "long", year: "numeric", timeZone: "UTC" }
    );
    const pnl = days.reduce((a, d) => a + d.pnl_usd, 0);
    return { days, label, pnl };
  }, [daily]);

  // Header strip shows the CURRENT month (matching the heatmap): month
  // realized from the daily series; all-time realized stays as a secondary.
  const monthPrefix = new Date().toISOString().slice(0, 7); // "YYYY-MM"
  const monthDays = (daily?.days ?? []).filter((d) =>
    d.date.startsWith(monthPrefix)
  );
  const monthRealized = monthDays.reduce((a, d) => a + d.pnl_usd, 0);
  const monthCloses = monthDays.reduce((a, d) => a + d.trades, 0);
  const monthWins = monthDays.reduce((a, d) => a + d.winners, 0);
  const monthLosses = monthDays.reduce((a, d) => a + d.losers, 0);
  const monthLabel = new Date(`${monthPrefix}-01T00:00:00Z`).toLocaleDateString(
    "en-US", { month: "short", timeZone: "UTC" }
  );

  // Prefer the backend summary (realized + unrealized); without it, fall
  // back to locally-summed open positions and "—" for the closed side.
  const realizedUsd = summary ? summary.realized_usd : null;
  const totalUsd = summary ? summary.total_usd : null;
  const unrealizedUsd = summary ? summary.unrealized_usd : totals.pnlUsd;
  const fmtUsd = (v: number) =>
    `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;
  const pnlClass = (v: number | null) =>
    v == null
      ? "text-muted-foreground"
      : v >= 0
        ? "text-emerald-400"
        : "text-red-400";
  const hasAnyPnl = summary
    ? summary.open_count > 0 || summary.closed_count > 0
    : positions.length > 0;

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-6 animate-pulse">
          <div className="h-9 w-64 bg-white/5 rounded-xl" />
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="glass rounded-2xl h-64" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (error) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="glass rounded-2xl p-8 text-center max-w-sm">
            <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4">
              <Activity className="w-5 h-5 text-red-400" />
            </div>
            <h3 className="text-foreground font-semibold mb-1">Connection Error</h3>
            <p className="text-sm text-muted-foreground">{error}</p>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        {/* Page header + total P/L */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 animate-fade-in-up">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Positions</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Live positions managed by the trend-ride trail · realized +
              unrealized P/L
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div
              className={`glass rounded-xl px-4 py-2.5 flex items-center gap-4 ${
                hasAnyPnl ? "" : "opacity-60"
              }`}
            >
              {/* Total: closed + open */}
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <Wallet
                    className={`w-3.5 h-3.5 ${pnlClass(totalUsd ?? unrealizedUsd)}`}
                  />
                  <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                    Month + open
                  </span>
                </div>
                <div className="text-right">
                  <p
                    className={`font-mono text-sm font-bold ${pnlClass(
                      monthRealized + unrealizedUsd
                    )}`}
                  >
                    {fmtUsd(monthRealized + unrealizedUsd)}
                  </p>
                  <p className="text-[10px] text-muted-foreground whitespace-nowrap">
                    {positions.length} open
                    {realizedUsd != null &&
                      ` · all-time ${fmtUsd(realizedUsd)}`}
                  </p>
                </div>
              </div>
              <div className="w-px h-9 bg-white/10" />
              {/* Realized: THIS month's closed positions */}
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                  Realized · {monthLabel}
                </p>
                <p
                  className={`font-mono text-sm font-bold ${pnlClass(monthRealized)}`}
                >
                  {fmtUsd(monthRealized)}
                </p>
                <p className="text-[10px] text-muted-foreground whitespace-nowrap">
                  {monthCloses > 0
                    ? `${monthWins}W / ${monthLosses}L · ${monthCloses} closes`
                    : "no closes yet"}
                </p>
              </div>
              {/* Unrealized: open positions */}
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                  Unrealized
                </p>
                <p
                  className={`font-mono text-sm font-bold ${pnlClass(unrealizedUsd)}`}
                >
                  {fmtUsd(unrealizedUsd)}
                </p>
                <p className="text-[10px] text-muted-foreground whitespace-nowrap">
                  {totals.winners}W / {totals.losers}L
                </p>
              </div>
            </div>
            <button
              onClick={() => setAutoRefresh(!autoRefresh)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg glass text-xs"
            >
              <div
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  autoRefresh
                    ? "bg-emerald-400 animate-pulse"
                    : "bg-muted-foreground"
                }`}
              />
              <span className="text-muted-foreground">
                {autoRefresh ? "Live" : "Paused"}
              </span>
            </button>
            <button
              onClick={fetchData}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg glass hover:bg-white/[0.08] transition-all text-xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {/* P/L heatmap — current month only */}
        {monthView && (
          <div className="glass rounded-2xl p-5 animate-fade-in-up">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold text-foreground">
                  P/L Heatmap — {monthView.label}
                </h3>
              </div>
              <Badge
                variant="outline"
                className="text-[10px] border-white/10 text-muted-foreground"
              >
                {daily?.source === "exchange" ? "Exchange income" : "Estimated"}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              Realized P/L per day this month (UTC) — color intensity scales
              with the day&rsquo;s P/L
              {daily?.source === "estimated"
                ? " · virtual trades valued at the fixed margin per trade"
                : ""}
              {" · full history on the "}
              <Link href="/history" prefetch={false} className="underline underline-offset-2 hover:text-foreground">
                history page
              </Link>
            </p>
            {monthView.days.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-32 text-muted-foreground">
                <CalendarDays className="w-8 h-8 mb-2 opacity-30" />
                <p className="text-sm">
                  No closed positions yet in {monthView.label}
                </p>
              </div>
            ) : (
              <PnlHeatmap days={monthView.days} />
            )}
          </div>
        )}

        {/* Position cards */}
        {positions.length === 0 ? (
          <div className="glass rounded-2xl">
            <div className="flex flex-col items-center justify-center h-52 text-muted-foreground">
              <Activity className="w-8 h-8 mb-2 opacity-30" />
              <p className="text-sm">No open positions right now</p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {positions.map((pos, idx) => {
              const isBuy = pos.direction === "BUY";
              const k = klines[pos.symbol];
              const current = pos.current_price ?? k?.current ?? null;
              // Prefer the API's USD P/L; percent from price as fallback.
              const pnlPct =
                pos.pnl_pct ??
                (current != null
                  ? (isBuy
                      ? (current - pos.entry) / pos.entry
                      : (pos.entry - current) / pos.entry) * 100
                  : null);
              const pnlUsd = pos.pnl_usd;
              const inProfit = (pnlPct ?? 0) >= 0;
              const pnlColor = pnlPct == null
                ? "text-muted-foreground"
                : inProfit
                  ? "text-emerald-400"
                  : "text-red-400";
              return (
                <div
                  key={pos.symbol}
                  className="glass glass-hover rounded-2xl p-5 relative overflow-hidden animate-fade-in-up"
                  style={{ animationDelay: `${Math.min(idx, 15) * 30}ms` }}
                >
                  {/* P/L accent (direction-colored top bar like signal cards) */}
                  <div
                    className={`absolute top-0 left-0 right-0 h-[3px] ${
                      isBuy
                        ? "bg-gradient-to-r from-emerald-400/70 via-emerald-400/20 to-transparent"
                        : "bg-gradient-to-r from-red-400/70 via-red-400/20 to-transparent"
                    }`}
                  />

                  {/* Card header */}
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                          isBuy
                            ? "bg-emerald-500/10 border border-emerald-500/20"
                            : "bg-red-500/10 border border-red-500/20"
                        }`}
                      >
                        {isBuy ? (
                          <ArrowUpRight className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <ArrowDownRight className="w-4 h-4 text-red-400" />
                        )}
                      </div>
                      <span className="font-semibold text-foreground truncate">
                        {pos.symbol}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-bold ${
                          isBuy
                            ? "border-emerald-500/30 text-emerald-400 bg-emerald-500/5"
                            : "border-red-500/30 text-red-400 bg-red-500/5"
                        }`}
                      >
                        {isBuy ? "BUY" : "SELL"}
                      </Badge>
                      {pos.leverage != null && (
                        <Badge
                          variant="outline"
                          className="text-[10px] font-bold border-[#d9a441]/40 text-[#d9a441] bg-[#d9a441]/5"
                          title={
                            pos.position_amt != null
                              ? `Size: ${pos.position_amt} ${pos.symbol.replace("USDT", "")}`
                              : undefined
                          }
                        >
                          {pos.leverage}x
                        </Badge>
                      )}
                      <Badge
                        variant="outline"
                        className="text-[10px] border-white/10 text-muted-foreground"
                      >
                        {pos.interval.toUpperCase()}
                      </Badge>
                    </div>
                  </div>

                  {/* Sparkline + current price */}
                  <div className="flex items-center gap-3 mb-3.5">
                    <div className="flex-1 h-10 min-w-0">
                      {k ? (
                        <Sparkline
                          closes={k.closes}
                          entry={pos.entry}
                          positive={inProfit}
                          className="w-full h-full"
                        />
                      ) : klinesReady ? (
                        <div className="h-full w-full rounded-xl bg-white/[0.02] border border-white/[0.04]" />
                      ) : (
                        <div className="h-full w-full rounded-xl bg-white/[0.03] animate-pulse" />
                      )}
                    </div>
                    <div className="text-right shrink-0 w-20">
                      <p className={`font-mono text-sm font-semibold ${pnlColor}`}>
                        {current != null ? formatPrice(current) : "—"}
                      </p>
                      <p
                        className={`text-[11px] font-mono ${pnlColor} ${
                          pnlPct == null ? "opacity-0" : ""
                        }`}
                      >
                        {pnlPct != null
                          ? `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%`
                          : "0.00%"}
                      </p>
                    </div>
                  </div>

                  {/* Main metrics: Entry / Current / Trail SL */}
                  <div className="grid grid-cols-3 gap-2 mb-3.5">
                    <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] px-3 py-2.5 min-w-0">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-0.5">
                        Entry
                      </p>
                      <p className="font-mono text-sm font-semibold text-foreground truncate">
                        {formatPrice(pos.entry)}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] px-3 py-2.5 min-w-0">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-0.5">
                        Mark
                      </p>
                      <p className={`font-mono text-sm font-semibold truncate ${pnlColor}`}>
                        {current != null ? formatPrice(current) : "—"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] px-3 py-2.5 min-w-0">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-0.5">
                        Trail SL
                      </p>
                      <p className="font-mono text-sm font-semibold text-red-400/80 truncate">
                        {(pos.trail_stop ?? pos.initial_stop) != null
                          ? formatPrice(pos.trail_stop ?? pos.initial_stop!)
                          : "—"}
                      </p>
                    </div>
                  </div>

                  {/* Secondary metrics: unrealized USD / liq price / risk */}
                  <div className="flex items-center justify-between gap-2 text-xs mb-3">
                    <span className={`font-mono font-semibold ${pnlColor}`}>
                      P/L{" "}
                      {pnlUsd != null
                        ? `${pnlUsd >= 0 ? "+" : ""}$${Math.abs(pnlUsd).toFixed(2)}`
                        : "—"}
                    </span>
                    {pos.liquidation_price != null && (
                      <span
                        className="font-mono text-muted-foreground truncate"
                        title="Liquidation price"
                      >
                        Liq{" "}
                        <span className="text-amber-400/90">
                          {formatPrice(pos.liquidation_price)}
                        </span>
                      </span>
                    )}
                    <span className="font-mono text-muted-foreground truncate">
                      SL{" "}
                      <span className="text-foreground/80">
                        {formatPrice(pos.trail_stop ?? pos.initial_stop ?? 0)}
                      </span>
                    </span>
                  </div>

                  {/* Footer: entry time (or size) + trail freshness */}
                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                    <span className="text-[11px] text-muted-foreground flex items-center gap-1.5 min-w-0">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {pos.entry_time
                          ? formatTimestamp(pos.entry_time)
                          : pos.position_amt != null
                            ? `Size ${pos.position_amt}`
                            : "—"}
                      </span>
                    </span>
                    {pos.trail_stop_asof ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] border-white/10 text-muted-foreground shrink-0"
                      >
                        Trail {formatTimestamp(pos.trail_stop_asof)}
                      </Badge>
                    ) : pos.source === "exchange" ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] border-white/10 text-muted-foreground shrink-0"
                      >
                        Live account
                      </Badge>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
