"use client";

import { useState, useEffect, useMemo } from "react";
import { DashboardLayout } from "@/components/dashboard-layout";
import { Badge } from "@/components/ui/badge";
import {
  Activity,
  FlaskConical,
  TrendingUp,
  RefreshCw,
  XCircle,
  CheckCircle2,
} from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
  ReferenceLine,
} from "recharts";
import { getBacktestResults, BacktestResults, BacktestWindowMetrics } from "@/lib/api";
import { Spinner } from "@/components/spinner";

const C = {
  deployed: "#d9a441", // brass - previous round-9 config
  proposal: "#34d399", // emerald - round-10 live config
  btc: "#8a857a",      // stone — buy & hold
  loss: "#f87171",
};

function SectionHeading({ index, title }: { index: string; title: string }) {
  return (
    <div className="flex items-center gap-3 mb-4">
      <span className="eyebrow">{index}</span>
      <span className="h-px flex-1 bg-border" />
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
    </div>
  );
}

function fmt(v?: number | null, digits = 1, suffix = ""): string {
  if (v === undefined || v === null) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}${suffix}`;
}

const tooltipStyle = {
  backgroundColor: "rgba(22, 20, 16, 0.96)",
  border: "1px solid rgba(236,231,219,0.16)",
  borderRadius: "12px",
  color: "#ece7db",
  fontSize: "12px",
};
const tooltipLabelStyle = { color: "#ece7db", fontWeight: 600, marginBottom: 4 };
const tooltipItemStyle = { color: "#c9c2b2" };

export default function BacktestPage() {
  const [data, setData] = useState<BacktestResults | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = async () => {
    setLoading(true);
    try {
      setData(await getBacktestResults());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const full = data?.headline?.full;
  const hold = data?.headline?.holdout;

  const summary = useMemo(() => {
    if (!full) return null;
    return [
      {
        label: "Return — 3y OOS",
        value: fmt(full.ret, 0, "%"),
        sub: `holdout ${fmt(hold?.ret, 0, "%")} · 2× costs ${fmt(
          data?.cost_stress?.[1]?.return_pct, 0, "%"
        )}`,
        tone: full.ret > 0 ? "good" : "bad",
      },
      {
        label: "Sharpe",
        value: fmt(full.sharpe, 2),
        sub: `holdout ${fmt(hold?.sharpe, 2)}`,
        tone: "good",
      },
      {
        label: "Max drawdown",
        value: fmt(-full.dd, 1, "%"),
        sub: `${full.trades.toLocaleString()} trades · WR ${fmt(full.win, 1, "%")}`,
        tone: "neutral",
      },
      {
        label: "Profit factor",
        value: fmt(full.pf, 2),
        sub: `avg ${fmt(full.avg_r, 3)}R per trade`,
        tone: "neutral",
      },
    ];
  }, [full, hold, data]);

  if (loading) {
    return (
      <DashboardLayout>
        <div
          className="text-3xl text-foreground/40"
          style={{ fontFamily: "var(--font-display), serif" }}
        >
          Backtest
        </div>
        <div className="glass rounded-2xl mt-6">
          <Spinner label="Loading research results…" />
        </div>
      </DashboardLayout>
    );
  }

  if (error || !data) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="glass rounded-2xl p-8 text-center max-w-sm">
            <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4">
              <Activity className="w-5 h-5 text-red-400" />
            </div>
            <h3 className="text-foreground font-semibold mb-1">Failed to load</h3>
            <p className="text-sm text-muted-foreground">{error}</p>
            <button
              onClick={fetchData}
              className="mt-4 px-4 py-2 rounded-lg glass text-xs text-muted-foreground hover:text-foreground"
            >
              Retry
            </button>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 animate-fade-in-up">
          <div>
            <h1
              className="text-3xl text-foreground"
              style={{ fontFamily: "var(--font-display), serif" }}
            >
              Backtest
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              {data.config.name} · 2023-10 → today · ~166 symbols
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline" className="text-[10px] border-border text-muted-foreground">
              refreshed {new Date(data.generated_at).toLocaleDateString()}
            </Badge>
            <button
              onClick={fetchData}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg glass hover:bg-white/[0.06] transition-all text-xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {/* Headline cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {summary?.map((s, i) => (
            <div
              key={s.label}
              className={`glass rounded-2xl p-5 animate-fade-in-up opacity-0 stagger-${i + 1}`}
            >
              <p className="eyebrow mb-3">{s.label}</p>
              <p
                className={`font-mono text-3xl font-semibold mb-1 ${
                  s.tone === "good"
                    ? "text-emerald-400"
                    : s.tone === "bad"
                      ? "text-red-400"
                      : "text-foreground"
                }`}
              >
                {s.value}
              </p>
              <p className="text-xs text-muted-foreground">{s.sub}</p>
            </div>
          ))}
        </div>

        {/* 01 — Equity curve */}
        <section className="animate-fade-in-up opacity-0 stagger-3">
          <SectionHeading index="01 — Equity" title="3-year out-of-sample" />
          <div className="glass rounded-2xl p-5">
            <p className="text-xs text-muted-foreground mb-4">
              Previous (round 9) = old deployed config. Round-10 live adds short ATR/ret20 and
              long range filters plus a 10% disaster cap. Series indexed to 100, 0.5%/0.25%
              risk per trade. See backtest/ROUND10_REPORT.md.
            </p>
            <ResponsiveContainer width="100%" height={340}>
              <LineChart data={data.equity} margin={{ top: 5, right: 10, bottom: 0, left: -10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(236,231,219,0.05)" vertical={false} />
                <XAxis dataKey="date" stroke="rgba(236,231,219,0.35)" fontSize={11} tickLine={false} axisLine={false} minTickGap={48} />
                <YAxis stroke="rgba(236,231,219,0.35)" fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={(v) => `${v}%`} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} itemStyle={tooltipItemStyle} formatter={(v) => `${Number(v).toFixed(2)}%`} />
                <ReferenceLine y={100} stroke="rgba(236,231,219,0.15)" />
                <Line type="monotone" dataKey="deployed" name="Previous (round 9)" stroke={C.deployed} strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line type="monotone" dataKey="proposal" name="Round-10 live" stroke={C.proposal} strokeWidth={1.75} dot={false} isAnimationActive={false} />
                <Line type="monotone" dataKey="btc_hold" name="BTC buy & hold" stroke={C.btc} strokeWidth={1.5} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
            <div className="flex flex-wrap items-center gap-4 mt-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: C.deployed }} /> Previous (round 9)</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: C.proposal }} /> Round-10 live</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: C.btc }} /> BTC buy &amp; hold</span>
            </div>
          </div>
        </section>

        {/* 02 — Risk + folds */}
        <section className="animate-fade-in-up opacity-0 stagger-4">
          <SectionHeading index="02 — Risk" title="Drawdown, folds, costs" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="glass rounded-2xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <TrendingUp className="w-4 h-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold text-foreground">Round-10 live - drawdown</h3>
              </div>
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={data.drawdown} margin={{ top: 5, right: 10, bottom: 0, left: -10 }}>
                  <defs>
                    <linearGradient id="ddGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.loss} stopOpacity={0.35} />
                      <stop offset="100%" stopColor={C.loss} stopOpacity={0.05} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(236,231,219,0.05)" vertical={false} />
                  <XAxis dataKey="date" stroke="rgba(236,231,219,0.35)" fontSize={11} tickLine={false} axisLine={false} minTickGap={48} />
                  <YAxis stroke="rgba(236,231,219,0.35)" fontSize={11} tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${v}%`} />
                  <Tooltip contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} itemStyle={tooltipItemStyle} formatter={(v) => `${Number(v).toFixed(2)}%`} />
                  <Area type="monotone" dataKey="dd" name="Drawdown" stroke={C.loss} strokeWidth={1.5} fill="url(#ddGrad)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className="glass rounded-2xl p-5">
              <h3 className="text-sm font-semibold text-foreground mb-4">Yearly folds &amp; cost stress</h3>
              <div className="space-y-2 mb-5">
                {data.folds.map((f) => (
                  <div key={f.name} className="flex items-center justify-between glass-table-row rounded-xl px-4 py-2.5">
                    <span className="text-xs text-muted-foreground">{f.name}</span>
                    <div className="flex items-center gap-4 text-sm font-mono">
                      <span className={f.return_pct > 0 ? "text-emerald-400" : "text-red-400"}>
                        {fmt(f.return_pct, 1, "%")}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        DD {fmt(f.dd_pct, 1, "%")} · SR {fmt(f.sharpe, 2)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground mb-2">Round-trip cost stress (full window)</p>
              <div className="space-y-2">
                {data.cost_stress.map((c) => (
                  <div key={c.label} className="flex items-center justify-between glass-table-row rounded-xl px-4 py-2.5">
                    <span className="text-xs text-muted-foreground">{c.label}</span>
                    <div className="flex items-center gap-4 text-sm font-mono">
                      <span className="text-emerald-400">{fmt(c.return_pct, 0, "%")}</span>
                      <span className="text-muted-foreground text-xs">PF {fmt(c.pf, 2)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 03 — Window comparison */}
        <section className="animate-fade-in-up opacity-0 stagger-5">
          <SectionHeading index="03 - Windows" title="Round-10 live vs previous" />
          <div className="glass rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="glass-table-header">
                    {["Window", "Config", "Return", "Max DD", "Sharpe", "PF", "Trades", "Win rate", "Avg R"].map((h) => (
                      <th key={h} className="text-left py-3 px-4 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {([
                    ["full", "Full 3 years"],
                    ["train", "Train · ≤ 2025-04"],
                    ["holdout", "Holdout · > 2025-04"],
                    ["recent", "Recent · since Jul 26"],
                  ] as const).map(([key, label]) =>
                    (["deployed", "proposal"] as const).map((s, i) => {
                      const m: BacktestWindowMetrics = data.metrics[key][s];
                      return (
                        <tr key={`${key}-${s}`} className="glass-table-row">
                          <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                            {i === 0 ? label : ""}
                          </td>
                          <td className="py-3 px-4">
                            <span className={s === "deployed" ? "text-[#d9a441] font-semibold" : "text-emerald-400 font-semibold"}>
                              {s === "deployed" ? "Previous (R9)" : "Round-10 live"}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono">
                            <span className={m.ret > 0 ? "text-emerald-400" : "text-red-400"}>
                              {fmt(m.ret, 1, "%")}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-red-400/80">{fmt(-m.dd, 1, "%")}</td>
                          <td className="py-3 px-4 font-mono">{fmt(m.sharpe, 2)}</td>
                          <td className="py-3 px-4 font-mono">{fmt(m.pf, 2)}</td>
                          <td className="py-3 px-4 font-mono text-muted-foreground">{m.trades.toLocaleString()}</td>
                          <td className="py-3 px-4 font-mono text-muted-foreground">{fmt(m.win, 1, "%")}</td>
                          <td className="py-3 px-4 font-mono text-muted-foreground">{fmt(m.avg_r, 3)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* 04 — Config + rounds */}
        <section className="animate-fade-in-up opacity-0 stagger-6">
          <SectionHeading index="04 — Research" title="Deployed configuration & rounds" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="glass rounded-2xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <CheckCircle2 className="w-4 h-4 text-[#d9a441]" />
                <h3 className="text-sm font-semibold text-foreground">Deployed configuration</h3>
              </div>
              <div className="space-y-2.5">
                {Object.entries(data.config.params).map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-4 text-xs">
                    <span className="text-muted-foreground capitalize whitespace-nowrap">{k.replace(/_/g, " ")}</span>
                    <span className="text-foreground text-right font-medium">{v}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="glass rounded-2xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <FlaskConical className="w-4 h-4 text-[#d9a441]" />
                <h3 className="text-sm font-semibold text-foreground">Research rounds — 500+ experiments</h3>
              </div>
              <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                {data.rounds.map((r) => (
                  <div key={r.round} className="glass-table-row rounded-xl px-4 py-3">
                    <div className="flex items-center gap-2 mb-1">
                      <Badge variant="outline" className="text-[10px] border-[#d9a441]/40 text-[#d9a441] bg-[#d9a441]/5">
                        {r.round}
                      </Badge>
                      <span className="text-xs font-semibold text-foreground">{r.title}</span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{r.result}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Rejected ideas */}
        <div className="glass rounded-2xl p-5 animate-fade-in-up opacity-0 stagger-6">
          <div className="flex items-center gap-2 mb-4">
            <XCircle className="w-4 h-4 text-red-400/80" />
            <h3 className="text-sm font-semibold text-foreground">
              Tested &amp; rejected — so we never re-test blind
            </h3>
          </div>
          <div className="space-y-2">
            {data.rejected.map((r) => (
              <div key={r.idea} className="flex items-start justify-between gap-4 glass-table-row rounded-xl px-4 py-2.5">
                <span className="text-xs text-foreground font-medium">{r.idea}</span>
                <span className="text-xs text-muted-foreground text-right">{r.reason}</span>
              </div>
            ))}
          </div>
        </div>

        <p className="text-center text-xs text-muted-foreground">
          Historical simulations with 0.16% round-trip costs, next-open entries, conservative
          SL-first fills and survivorship-biased universes — past performance does not guarantee
          future results.
        </p>
      </div>
    </DashboardLayout>
  );
}
