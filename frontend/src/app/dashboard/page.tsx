"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { DashboardLayout } from "@/components/dashboard-layout";
import {
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  Wallet,
  History,
  Activity,
  ArrowRight,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from "recharts";
import {
  getAccount,
  getPnlSummary,
  getMonthlyPnl,
  getPnlRecords,
  getOpenPositions,
  getPnlCosts,
  AccountSnapshot,
  PnlSummary,
  MonthlyPnl,
  PnlRecords,
  PnlRecord,
  OpenPosition,
  PnlCosts,
} from "@/lib/api";
import { Spinner } from "@/components/spinner";
import { formatTimestamp } from "@/lib/utils";

const BRASS = "#d9a441";

const fmtUsd = (v: number | null, digits = 2) =>
  v == null
    ? "—"
    : `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(digits)}`;

/* Balances are levels — no sign prefix. */
const fmtBal = (v: number | null, digits = 2) =>
  v == null ? "—" : `$${Math.abs(v).toFixed(digits)}`;

function SectionHeading({ index, title }: { index: string; title: string }) {
  return (
    <div className="flex items-center gap-3 mb-4">
      <span className="eyebrow">{index}</span>
      <span className="h-px flex-1 bg-border" />
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
    </div>
  );
}

export default function DashboardPage() {
  const [account, setAccount] = useState<AccountSnapshot | null>(null);
  const [summary, setSummary] = useState<PnlSummary | null>(null);
  const [monthly, setMonthly] = useState<MonthlyPnl | null>(null);
  const [records, setRecords] = useState<PnlRecords | null>(null);
  const [openCount, setOpenCount] = useState<number | null>(null);
  const [costs, setCosts] = useState<PnlCosts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  useEffect(() => {
    let busy = false;
    async function fetchData() {
      if (busy) return;
      busy = true;
      try {
        // Every block degrades independently: a stale account snapshot or
        // an estimated-records fallback must not blank the whole page.
        const [acct, sum, mon, rec, pos, cost] = await Promise.all([
          getAccount().catch(() => null),
          getPnlSummary().catch(() => null),
          getMonthlyPnl().catch(() => null),
          getPnlRecords().catch(() => null),
          getOpenPositions().catch(() => [] as OpenPosition[]),
          getPnlCosts().catch(() => null),
        ]);
        setAccount(acct);
        setSummary(sum);
        setMonthly(mon);
        setRecords(rec);
        setOpenCount(pos.length);
        setCosts(cost);
        setUpdatedAt(new Date());
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to fetch account data");
      } finally {
        setLoading(false);
        busy = false;
      }
    }
    fetchData();
    const interval = setInterval(() => {
      if (autoRefresh) fetchData();
    }, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh]);

  const recentRecords: PnlRecord[] = useMemo(
    () => (records?.records ?? []).slice(0, 8),
    [records]
  );

  // Month-range selector for the months KPI: [fromYm .. toYm] inclusive,
  // "YYYY-MM" strings compare chronologically. Defaults to the full range.
  const [fromYm, setFromYm] = useState<string | null>(null);
  const [toYm, setToYm] = useState<string | null>(null);

  const allMonths = monthly?.months ?? [];
  useEffect(() => {
    // (re)clamp the selection when the server's month list changes
    if (allMonths.length === 0) return;
    const first = allMonths[0].month;
    const last = allMonths[allMonths.length - 1].month;
    setFromYm((f) => (f && f >= first && f <= last ? f : first));
    setToYm((t) => (t && t >= first && t <= last ? t : last));
  }, [allMonths]);

  const monthOptions = useMemo(
    () =>
      allMonths.map((m) => ({
        ym: m.month,
        label: new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString("en-US", {
          month: "short",
          year: "2-digit",
          timeZone: "UTC",
        }),
      })),
    [allMonths]
  );

  const monthData = useMemo(() => {
    const lo = fromYm ?? "";
    const hi = toYm ?? "9999";
    return allMonths
      .filter((m) => m.month >= lo && m.month <= hi)
      .map((m) => ({
        ...m,
        label: new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString("en-US", {
          month: "short",
        }),
      }));
  }, [allMonths, fromYm, toYm]);

  const monthStats = useMemo(() => {
    const ms = monthData;
    if (ms.length === 0) return null;
    const best = ms.reduce((a, b) => (b.pnl_usd > a.pnl_usd ? b : a));
    const worst = ms.reduce((a, b) => (b.pnl_usd < a.pnl_usd ? b : a));
    const total = ms.reduce((a, b) => a + b.pnl_usd, 0);
    const trades = ms.reduce((a, b) => a + b.trades, 0);
    return { best, worst, months: ms.length, total, trades };
  }, [monthData]);

  const source = summary?.source ?? records?.source ?? "estimated";
  const isLive = source === "exchange";

  const tooltipStyle = {
    backgroundColor: "rgba(22, 20, 16, 0.96)",
    border: "1px solid rgba(236,231,219,0.16)",
    borderRadius: "12px",
    color: "#ece7db",
    fontSize: "12px",
  };
  const tooltipLabelStyle = { color: "#ece7db", fontWeight: 600, marginBottom: 4 };
  const tooltipItemStyle = { color: "#c9c2b2" };

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-8">
          <div
            className="text-3xl text-foreground/40"
            style={{ fontFamily: "var(--font-display), serif" }}
          >
            Dashboard
          </div>
          <div className="glass rounded-2xl">
            <Spinner label="Loading account — first load after a restart can take a few seconds…" />
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (error && !summary && !records) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="glass rounded-2xl p-8 text-center max-w-sm">
            <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4">
              <Activity className="w-5 h-5 text-red-400" />
            </div>
            <h3 className="text-foreground font-semibold mb-1">Connection error</h3>
            <p className="text-sm text-muted-foreground">{error}</p>
            <button
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2 rounded-lg glass text-xs text-muted-foreground hover:text-foreground"
            >
              Retry
            </button>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  const unrealized = account ? account.unrealized : summary?.unrealized_usd ?? null;
  const realized = summary?.realized_usd ?? null;
  const equity = account?.equity ?? null;
  const wallet = account?.wallet_balance ?? null;
  const closedCount = summary?.closed_count ?? null;
  const winRate =
    summary && summary.closed_winners + summary.closed_losers > 0
      ? (summary.closed_winners / (summary.closed_winners + summary.closed_losers)) * 100
      : null;

  return (
    <DashboardLayout>
      <div className="space-y-8">
        {/* Page header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 animate-fade-in-up">
          <div>
            <h1
              className="text-3xl text-foreground"
              style={{ fontFamily: "var(--font-display), serif" }}
            >
              Dashboard
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Live futures account · ST 10/3.5 trend-ride · 4H
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`text-[10px] uppercase tracking-wider font-semibold px-2 py-1 rounded-md border ${
                isLive
                  ? "border-emerald-500/30 text-emerald-400 bg-emerald-500/5"
                  : "border-border text-muted-foreground"
              }`}
            >
              {isLive ? "exchange data" : "estimated"}
            </span>
            {updatedAt && (
              <span className="text-xs text-muted-foreground hidden sm:block">
                {updatedAt.toLocaleTimeString()}
              </span>
            )}
            <button
              onClick={() => setAutoRefresh(!autoRefresh)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg glass text-xs"
            >
              <div
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  autoRefresh ? "bg-emerald-400 animate-pulse" : "bg-muted-foreground"
                }`}
              />
              <span className="text-muted-foreground">
                {autoRefresh ? "Live" : "Paused"}
              </span>
            </button>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg glass hover:bg-white/[0.06] transition-all text-xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {/* 01 — Account strip */}
        <section className="animate-fade-in-up opacity-0 stagger-1">
          <SectionHeading index="01 — Account" title="Live equity" />
          <div className="glass rounded-2xl px-6 py-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-6">
              <div>
                <p className="eyebrow mb-2">Equity</p>
                <p className="font-mono text-3xl font-semibold text-foreground">
                  {fmtBal(equity)}
                </p>
                <div className="h-0.5 w-12 rounded-full bg-[#d9a441] mt-3 shadow-[0_0_8px_rgba(217,164,65,0.5)]" />
              </div>
              <div>
                <p className="eyebrow mb-2">Wallet</p>
                <p className="font-mono text-3xl font-semibold text-foreground">
                  {fmtBal(wallet)}
                </p>
              </div>
              <div>
                <p className="eyebrow mb-2">Unrealized · {openCount ?? "—"} open</p>
                <p
                  className={`font-mono text-3xl font-semibold ${
                    unrealized == null
                      ? "text-foreground"
                      : unrealized >= 0
                        ? "text-emerald-400"
                        : "text-red-400"
                  }`}
                >
                  {fmtUsd(unrealized)}
                </p>
              </div>
              <div>
                <p className="eyebrow mb-2">Realized · all time</p>
                <p
                  className={`font-mono text-3xl font-semibold ${
                    realized == null
                      ? "text-foreground"
                      : realized >= 0
                        ? "text-emerald-400"
                        : "text-red-400"
                  }`}
                >
                  {fmtUsd(realized)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 mt-5 pt-4 border-t border-border text-xs text-muted-foreground">
              <span>
                Closed positions <span className="font-mono text-foreground">{closedCount ?? "—"}</span>
              </span>
              <span>
                Win rate <span className="font-mono text-foreground">{winRate != null ? `${winRate.toFixed(1)}%` : "—"}</span>
              </span>
              <span>
                Available <span className="font-mono text-foreground">{fmtBal(account?.available ?? null)}</span>
              </span>
              {costs && (
                <span
                  title="Binance-style lifetime PnL = price P&L + commissions + funding over the account's full income history — this is the number the Binance app shows."
                  className="flex items-center gap-1.5"
                >
                  <span className="text-muted-foreground">Lifetime (Binance-style)</span>
                  <span
                    className={`font-mono font-semibold ${
                      costs.lifetime_usd >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {fmtUsd(costs.lifetime_usd)}
                  </span>
                  <span className="text-muted-foreground/70">
                    = price {fmtUsd(costs.realized_all_time_usd)} · comm {fmtUsd(costs.commission_usd)} · fund {fmtUsd(costs.funding_usd)}
                    {costs.oldest && ` · since ${costs.oldest}`}
                  </span>
                </span>
              )}
              <Link href="/positions" prefetch={false} className="ml-auto inline-flex items-center gap-1 hover:text-foreground transition-colors">
                Open positions <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
          </div>
        </section>

        {/* 02 — Monthly realized */}
        <section className="animate-fade-in-up opacity-0 stagger-2">
          <SectionHeading index="02 — Months" title="Realized P&L by month" />
          {monthOptions.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <span className="eyebrow">Range</span>
              {([
                ["From", fromYm, setFromYm],
                ["To", toYm, setToYm],
              ] as const).map(([lbl, val, set]) => (
                <select
                  key={lbl}
                  value={val ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (lbl === "From") {
                      setFromYm(v);
                      if (toYm && v > toYm) setToYm(v);
                    } else {
                      setToYm(v);
                      if (fromYm && v < fromYm) setFromYm(v);
                    }
                  }}
                  className="glass rounded-lg px-3 py-1.5 text-xs text-foreground bg-transparent outline-none"
                >
                  {monthOptions.map((o) => (
                    <option key={o.ym} value={o.ym}>
                      {lbl} {o.label}
                    </option>
                  ))}
                </select>
              ))}
              <button
                onClick={() => {
                  setFromYm(monthOptions[0]?.ym ?? null);
                  setToYm(monthOptions[monthOptions.length - 1]?.ym ?? null);
                }}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                Reset
              </button>
              {monthStats && (
                <span className="text-xs text-muted-foreground ml-auto">
                  Selection:{" "}
                  <span
                    className={`font-mono font-semibold ${
                      monthStats.total >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {fmtUsd(monthStats.total)}
                  </span>{" "}
                  · {monthStats.trades} closes over {monthStats.months}{" "}
                  {monthStats.months === 1 ? "month" : "months"}
                </span>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="glass rounded-2xl p-5 lg:col-span-2">
              {monthData.length === 0 ? (
                <div className="flex items-center justify-center h-56 text-muted-foreground text-sm">
                  No closed positions yet
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={230}>
                  <BarChart data={monthData} barCategoryGap="28%">
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(236,231,219,0.05)" vertical={false} />
                    <XAxis dataKey="label" stroke="rgba(236,231,219,0.35)" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis
                      stroke="rgba(236,231,219,0.35)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      width={44}
                      tickFormatter={(v) => `$${v}`}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelStyle={tooltipLabelStyle}
                      itemStyle={tooltipItemStyle}
                      formatter={(value, _name, item) => {
                        const v = Number(value);
                        const p = item?.payload as { trades?: number } | undefined;
                        return [
                          `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)} · ${p?.trades ?? 0} closes`,
                          "Realized",
                        ];
                      }}
                      cursor={{ fill: "rgba(236,231,219,0.04)" }}
                    />
                    <ReferenceLine y={0} stroke="rgba(236,231,219,0.18)" />
                    <Bar dataKey="pnl_usd" radius={[4, 4, 4, 4]} maxBarSize={42} isAnimationActive={false}>
                      {monthData.map((m) => (
                        <Cell
                          key={m.month}
                          fill={m.pnl_usd >= 0 ? "#34d399" : "#f87171"}
                          fillOpacity={0.85}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="glass rounded-2xl p-5 flex flex-col justify-between gap-4">
              <div>
                <p className="eyebrow mb-2">Best month</p>
                <p className="font-mono text-2xl font-semibold text-emerald-400">
                  {monthStats ? fmtUsd(monthStats.best.pnl_usd) : "—"}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {monthStats ? `${monthStats.best.month} · ${monthStats.best.trades} closes` : ""}
                </p>
              </div>
              <div>
                <p className="eyebrow mb-2">Worst month</p>
                <p className="font-mono text-2xl font-semibold text-red-400">
                  {monthStats ? fmtUsd(monthStats.worst.pnl_usd) : "—"}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {monthStats ? `${monthStats.worst.month} · ${monthStats.worst.trades} closes` : ""}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 03 — Recent closed positions */}
        <section className="animate-fade-in-up opacity-0 stagger-3">
          <SectionHeading index="03 — Recent" title="Latest closed positions" />
          <div className="glass rounded-2xl overflow-hidden">
            <div className="px-5 pt-4 pb-3 flex items-center justify-between border-b border-border">
              <div className="flex items-center gap-2 text-muted-foreground">
                <History className="w-4 h-4" />
                <span className="text-sm font-semibold text-foreground">
                  {records?.records.length ?? 0} closed · {records?.source ?? "—"}
                </span>
              </div>
              <Link
                href="/history"
                prefetch={false}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                Full history <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            <div>
              {recentRecords.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-32 text-muted-foreground">
                  <Activity className="w-8 h-8 mb-2 opacity-30" />
                  <p className="text-sm">No closed positions yet</p>
                </div>
              ) : (
                recentRecords.map((r) => {
                  const isBuy = r.direction === "BUY";
                  const pos = (r.pnl_usd ?? 0) >= 0;
                  return (
                    <div
                      key={`${r.symbol}-${r.ts}`}
                      className="glass-table-row flex items-center justify-between px-5 py-2.5 border-b border-border/50 last:border-0"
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
                          <p className="text-sm font-semibold text-foreground">{r.symbol}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatTimestamp(r.time)}
                            {r.direction == null && " · unmatched"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-6">
                        {r.net_r != null && (
                          <span className="font-mono text-xs text-muted-foreground hidden sm:block">
                            {r.net_r >= 0 ? "+" : ""}
                            {r.net_r.toFixed(2)}R
                          </span>
                        )}
                        <span
                          className={`font-mono text-sm font-semibold ${
                            r.pnl_usd == null
                              ? "text-muted-foreground"
                              : pos
                                ? "text-emerald-400"
                                : "text-red-400"
                          }`}
                        >
                          {r.pnl_usd != null ? fmtUsd(r.pnl_usd) : `${(r.net_r ?? 0) >= 0 ? "+" : ""}${(r.net_r ?? 0).toFixed(2)}R`}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>

        {/* Footer note */}
        <p className="text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
          <Wallet className="w-3.5 h-3.5" />
          Equity, wallet and unrealized come straight from the futures account; realized sums the
          exchange&apos;s closed-position income (UTC).
        </p>
      </div>
    </DashboardLayout>
  );
}
