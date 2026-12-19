"use client";

import {
  Area,
  AreaChart,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AXIS_TICK, ChartTip, type TipRow } from "@/components/chart-tip";
import { Tag } from "@/components/chips";
import { RefreshButton } from "@/components/data-controls";
import { DashboardLayout } from "@/components/dashboard-layout";
import { PageHeader, SectionHeading } from "@/components/page-header";
import { EmptyState, ErrorState, PageLoading } from "@/components/page-states";
import { Stat, StatGrid } from "@/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getBacktestResults,
  type BacktestWindowMetrics,
} from "@/lib/api";
import { useMediaQuery } from "@/lib/use-media-query";
import { usePolling } from "@/lib/use-polling";
import { cn } from "@/lib/utils";

const fmt = (v?: number | null, digits = 1, suffix = "") =>
  v === undefined || v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}${suffix}`;

const pct = (v?: number | null, digits = 1) => fmt(v, digits, "%");

const axisDate = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  const month = date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `${month} ’${String(date.getUTCFullYear()).slice(2)}`;
};

/** Series of the equity curve, named at the end of each line. */
const SERIES = [
  { key: "deployed", name: "Previous (round 9)", color: "var(--primary)" },
  { key: "proposal", name: "Round-10 live", color: "var(--profit)" },
  { key: "btc_hold", name: "BTC buy & hold", color: "var(--muted-foreground)" },
] as const;

/** Name written beside the last point of a line. */
function EndLabel({
  x,
  y,
  index,
  last,
  text,
  color,
}: {
  x?: number | string;
  y?: number | string;
  index?: number;
  last: number;
  text: string;
  color: string;
}) {
  if (index !== last) return null;
  return (
    <text
      x={Number(x) + 8}
      y={Number(y)}
      dominantBaseline="middle"
      fontSize={12}
      fill={color}
    >
      {text}
    </text>
  );
}

const WINDOWS = [
  ["full", "Full 3 years"],
  ["train", "Train, to Apr 2025"],
  ["holdout", "Holdout, after Apr 2025"],
  ["recent", "Recent, since 26 Jul"],
] as const;

export default function BacktestPage() {
  const { data, error, loading, refreshing, reload } = usePolling(
    getBacktestResults,
    // A research artefact: refreshed by hand, never polled.
    { enabled: false }
  );
  const wide = useMediaQuery("(min-width: 640px)");

  if (loading) {
    return (
      <DashboardLayout>
        <PageLoading title="the backtest" />
      </DashboardLayout>
    );
  }

  if (!data) {
    return (
      <DashboardLayout>
        <ErrorState message={error} onRetry={() => void reload()} />
      </DashboardLayout>
    );
  }

  const full = data.headline.full;
  const hold = data.headline.holdout;
  const last = data.equity.length - 1;
  // The series stores drawdown as a positive depth; plotted below zero it
  // reads as the hole the account was in.
  const drawdown = data.drawdown.map((d) => ({ date: d.date, dd: -Math.abs(d.dd) }));

  const headline = [
    {
      label: "Return, 3 years out-of-sample",
      value: pct(full.ret, 0),
      tone: full.ret > 0 ? "text-profit" : "text-loss",
      note: `Holdout ${pct(hold?.ret, 0)} · at double costs ${pct(data.cost_stress?.[1]?.return_pct, 0)}`,
    },
    { label: "Sharpe ratio", value: fmt(full.sharpe, 2), note: `Holdout ${fmt(hold?.sharpe, 2)}` },
    {
      label: "Max drawdown",
      value: pct(-full.dd, 1),
      tone: "text-loss",
      note: `${full.trades.toLocaleString()} trades · win rate ${pct(full.win, 1)}`,
    },
    { label: "Profit factor", value: fmt(full.pf, 2), note: `${fmt(full.avg_r, 3)}R per trade on average` },
  ];

  return (
    <DashboardLayout>
      <div className="space-y-8">
        <PageHeader
          title="Backtest"
          description={`${data.config.name}, Oct 2023 to today across about 166 symbols with 0.5% risk per trade.`}
          actions={
            <>
              <Tag>Refreshed {new Date(data.generated_at).toLocaleDateString()}</Tag>
              <RefreshButton onClick={() => void reload()} loading={refreshing} />
            </>
          }
        />

        <StatGrid cols={4}>
          {headline.map((item) => (
            <Stat key={item.label} label={item.label} value={item.value} tone={item.tone} note={item.note} />
          ))}
        </StatGrid>

        <section className="space-y-4">
          <SectionHeading
            title="Equity curve"
            description="Previous is the round-9 configuration; Round-10 live adds short ATR and momentum filters plus a 10% disaster cap. Series are indexed to 100."
          />
          <div className="panel p-5">
            {data.equity.length === 0 ? (
              <EmptyState title="No equity data" hint="Run the backtest to produce the curve." />
            ) : (
              <ResponsiveContainer width="100%" height={340}>
                <LineChart data={data.equity} margin={{ top: 8, right: wide ? 150 : 12, bottom: 0, left: 0 }}>
                  <XAxis
                    dataKey="date"
                    tickFormatter={axisDate}
                    tick={AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={48}
                  />
                  <YAxis
                    tick={AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    width={52}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <Tooltip
                    isAnimationActive={false}
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const rows: TipRow[] = SERIES.map((s) => ({
                        name: s.name,
                        swatch: s.color,
                        value: `${fmt(payload.find((p) => p.dataKey === s.key)?.value as number, 1)}%`,
                      }));
                      return <ChartTip title={String(label)} rows={rows} />;
                    }}
                  />
                  <ReferenceLine y={0} stroke="var(--foreground)" strokeOpacity={0.28} />
                  {SERIES.map((s) => (
                    <Line
                      key={s.key}
                      type="monotone"
                      dataKey={s.key}
                      stroke={s.color}
                      strokeWidth={s.key === "proposal" ? 2 : 1.5}
                      strokeDasharray={s.key === "btc_hold" ? "4 4" : undefined}
                      dot={false}
                      isAnimationActive={false}
                    >
                      {wide && (
                        <LabelList
                          dataKey={s.key}
                          content={<EndLabel last={last} text={s.name} color={s.color} />}
                        />
                      )}
                    </Line>
                  ))}
                </LineChart>
              </ResponsiveContainer>
            )}
            {/* Narrow screens have no room for end labels */}
            {!wide && (
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {SERIES.map((s) => (
                  <li key={s.key} className="flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full" style={{ background: s.color }} />
                    {s.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeading title="Risk" description="Drawdown over time, how each year held up, and what higher trading costs would do." />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="panel p-5">
              <h3 className="text-sm font-medium text-foreground">Round-10 live drawdown</h3>
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={drawdown} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                  <XAxis
                    dataKey="date"
                    tickFormatter={axisDate}
                    tick={AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={48}
                  />
                  <YAxis
                    tick={AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    width={52}
                    domain={[(min: number) => Math.floor(min), 0]}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <Tooltip
                    isAnimationActive={false}
                    content={({ active, payload, label }) => {
                      const value = payload?.[0]?.value as number | undefined;
                      if (!active || value === undefined) return null;
                      return <ChartTip title={String(label)} rows={[{ name: "Drawdown", value: `${Math.abs(value).toFixed(2)}%`, tone: "text-loss" }]} />;
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="dd"
                    stroke="var(--loss)"
                    strokeWidth={1.5}
                    fill="var(--loss)"
                    fillOpacity={0.08}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className="panel space-y-6 p-5">
              <div>
                <h3 className="mb-2 text-sm font-medium text-foreground">Yearly folds</h3>
                <ul className="divide-y divide-border/60">
                  {data.folds.map((f) => (
                    <li key={f.name} className="flex items-center justify-between gap-4 py-2 text-[13px]">
                      <span className="text-muted-foreground">{f.name}</span>
                      <span className="flex items-center gap-4 font-mono">
                        <span className={f.return_pct > 0 ? "text-profit" : "text-loss"}>{pct(f.return_pct)}</span>
                        <span className="text-xs text-muted-foreground">
                          DD {pct(f.dd_pct)} · SR {fmt(f.sharpe, 2)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium text-foreground">Cost stress</h3>
                <ul className="divide-y divide-border/60">
                  {data.cost_stress.map((c) => (
                    <li key={c.label} className="flex items-center justify-between gap-4 py-2 text-[13px]">
                      <span className="truncate text-muted-foreground">{c.label}</span>
                      <span className="flex items-center gap-4 font-mono">
                        <span className={c.return_pct >= 0 ? "text-profit" : "text-loss"}>{pct(c.return_pct, 0)}</span>
                        <span className="text-xs text-muted-foreground">PF {fmt(c.pf, 2)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeading title="Windows" description="Round-10 live against the previous configuration, per evaluation window." />
          <div className="panel overflow-hidden rounded-2xl">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Window</TableHead>
                  <TableHead>Configuration</TableHead>
                  <TableHead className="text-right">Return</TableHead>
                  <TableHead className="text-right">Max DD</TableHead>
                  <TableHead className="text-right">Sharpe</TableHead>
                  <TableHead className="text-right">PF</TableHead>
                  <TableHead className="text-right">Trades</TableHead>
                  <TableHead className="text-right">Win rate</TableHead>
                  <TableHead className="text-right">Avg R</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {WINDOWS.flatMap(([key, label]) =>
                  (["deployed", "proposal"] as const).map((s, i) => {
                    const m: BacktestWindowMetrics = data.metrics[key][s];
                    return (
                      <TableRow key={`${key}-${s}`}>
                        {i === 0 && (
                          <TableCell rowSpan={2} className="font-medium text-foreground">
                            {label}
                          </TableCell>
                        )}
                        <TableCell>
                          <span
                            className="inline-flex items-center gap-1.5 font-medium"
                            style={{ color: s === "deployed" ? "var(--primary)" : "var(--profit)" }}
                          >
                            <span
                              aria-hidden="true"
                              className="size-2 rounded-full"
                              style={{ background: "currentColor" }}
                            />
                            {s === "deployed" ? "Previous (R9)" : "Round-10 live"}
                          </span>
                        </TableCell>
                        <TableCell className={cn("text-right font-mono", m.ret > 0 ? "text-profit" : "text-loss")}>
                          {pct(m.ret)}
                        </TableCell>
                        <TableCell className="text-right font-mono text-loss/90">{pct(-m.dd)}</TableCell>
                        <TableCell className="text-right font-mono">{fmt(m.sharpe, 2)}</TableCell>
                        <TableCell className="text-right font-mono">{fmt(m.pf, 2)}</TableCell>
                        <TableCell className="text-right font-mono text-muted-foreground">{m.trades.toLocaleString()}</TableCell>
                        <TableCell className="text-right font-mono text-muted-foreground">{pct(m.win)}</TableCell>
                        <TableCell className="text-right font-mono text-muted-foreground">{fmt(m.avg_r, 3)}</TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="panel p-5">
            <SectionHeading title="Deployed configuration" description="Parameters the live bot runs." />
            <dl className="mt-4 divide-y divide-border/60">
              {Object.entries(data.config.params).map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-4 py-2 text-[13px]">
                  <dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt>
                  <dd className="font-mono text-foreground">{String(v)}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="panel p-5">
            <SectionHeading title="Research rounds" description={`${data.rounds.length} rounds and more than 500 experiments.`} />
            <ol className="mt-4 space-y-4">
              {data.rounds.map((r) => (
                <li key={r.round} className="flex gap-3">
                  <span className="w-8 shrink-0 pt-0.5 font-mono text-xs font-medium text-primary">{r.round}</span>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-foreground">{r.title}</p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{r.result}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeading title="Tested and rejected" description="Kept so no idea is re-tested blind." />
          <div className="panel p-5">
            <ul className="divide-y divide-border/60">
              {data.rejected.map((r) => (
                <li key={r.idea} className="grid grid-cols-1 gap-x-8 gap-y-0.5 py-2.5 text-[13px] sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                  <span className="font-medium text-foreground">{r.idea}</span>
                  <span className="text-muted-foreground">{r.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
          Historical simulation with 0.16% round-trip costs, next-open entries, conservative
          stop-first fills and a survivorship-biased universe. Past performance does not predict
          future results.
        </p>
      </div>
    </DashboardLayout>
  );
}
