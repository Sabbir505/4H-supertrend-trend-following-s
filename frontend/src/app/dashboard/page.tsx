"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import {
  Bar,
  BarChart,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AXIS_TICK, ChartTip } from "@/components/chart-tip";
import { SideChip, Tag } from "@/components/chips";
import { DataControls } from "@/components/data-controls";
import { DashboardLayout } from "@/components/dashboard-layout";
import { PageHeader, SectionHeading } from "@/components/page-header";
import {
  EmptyState,
  ErrorState,
  InlineNotice,
  PageLoading,
} from "@/components/page-states";
import { Stat, StatGrid } from "@/components/stat";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getAccount,
  getMonthlyPnl,
  getOpenPositions,
  getPnlCosts,
  getPnlRecords,
  getPnlSummary,
  type AccountSnapshot,
  type MonthlyPnl,
  type PnlCosts,
  type PnlRecords,
  type PnlSummary,
} from "@/lib/api";
import { usePolling } from "@/lib/use-polling";
import {
  cn,
  formatBalance,
  formatTimestamp,
  formatUsd,
  pnlClass,
} from "@/lib/utils";

type MonthRow = MonthlyPnl["months"][number];

interface DashData {
  account: AccountSnapshot | null;
  summary: PnlSummary | null;
  monthly: MonthlyPnl | null;
  records: PnlRecords | null;
  openCount: number;
  costs: PnlCosts | null;
}

const monthLabel = (ym: string, withYear = false) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    ...(withYear ? { year: "2-digit" } : {}),
    timeZone: "UTC",
  });

const signedR = (r: number) => `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`;

/** Label-over-value pair used in the denser meta rows. */
function Meta({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return (
    <div title={title} className="min-w-0">
      <dt className="label truncate">{label}</dt>
      <dd className="mt-1 truncate font-mono text-sm text-foreground">{value}</dd>
    </div>
  );
}

/**
 * Value written on the bar itself: above a gain, below a loss.
 * Bars whose index is in `unlabelled` get no text, for charts too narrow
 * to fit a label under every bar.
 */
function BarValue({
  x,
  y,
  width,
  height,
  value,
  index,
  unlabelled,
}: {
  x?: number | string;
  y?: number | string;
  width?: number | string;
  height?: number | string;
  value?: number | string;
  index?: number;
  unlabelled: ReadonlySet<number>;
}) {
  const px = Number(x);
  const py = Number(y);
  const pw = Number(width);
  const ph = Number(height);
  const v = Number(value);
  if (unlabelled.has(Number(index))) return null;
  if (![px, py, pw, ph, v].every(Number.isFinite) || v === 0) return null;
  const negative = v < 0;
  // Recharts hands negative bars a bottom-origin y and a negative height.
  const top = Math.min(py, py + ph);
  const bottom = Math.max(py, py + ph);
  return (
    <text
      x={px + pw / 2}
      y={negative ? bottom + 15 : top - 7}
      textAnchor="middle"
      fontSize={12}
      fontFamily="var(--font-geist-mono)"
      fill={negative ? "var(--loss)" : "var(--profit)"}
    >
      {formatUsd(v)}
    </text>
  );
}

/** Horizontal room a bar needs for its label to clear its neighbours. */
const LABEL_PITCH = 60;

/** One end of the month range; only months that keep a valid range are offered. */
function RangeSelect({
  label,
  value,
  options,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  options: MonthRow[];
  min?: string;
  max?: string;
  onChange: (ym: string) => void;
}) {
  const items = options
    .filter((o) => (!min || o.month >= min) && (!max || o.month <= max))
    .map((o) => ({ value: o.month, label: monthLabel(o.month, true) }));
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(v) => onChange(String(v))}
    >
      <SelectTrigger aria-label={`${label} month`} className="w-36">
        <span className="text-muted-foreground">{label}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default function DashboardPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  /** null = the full range the server reports. */
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [plotWidth, setPlotWidth] = useState(0);

  const { data, error, loading, refreshing, updatedAt, reload } =
    usePolling<DashData>(async () => {
      // Every block degrades independently: a stale account snapshot or an
      // estimated-records fallback must not blank the whole page.
      const [account, summary, monthly, records, positions, costs] =
        await Promise.all([
          getAccount().catch(() => null),
          getPnlSummary().catch(() => null),
          getMonthlyPnl().catch(() => null),
          getPnlRecords().catch(() => null),
          getOpenPositions().catch(() => []),
          getPnlCosts().catch(() => null),
        ]);
      if (!account && !summary && !monthly && !records && !costs) {
        throw new Error("The trading engine is not answering.");
      }
      return { account, summary, monthly, records, openCount: positions.length, costs };
    }, { enabled: autoRefresh });

  const allMonths = useMemo(() => data?.monthly?.months ?? [], [data]);
  const monthData = useMemo(() => {
    const lo = range?.from ?? allMonths[0]?.month ?? "";
    const hi = range?.to ?? allMonths[allMonths.length - 1]?.month ?? "";
    return allMonths.filter((m) => m.month >= lo && m.month <= hi);
  }, [allMonths, range]);
  const monthStats = useMemo(() => {
    if (monthData.length === 0) return null;
    return {
      best: monthData.reduce((a, b) => (b.pnl_usd > a.pnl_usd ? b : a)),
      worst: monthData.reduce((a, b) => (b.pnl_usd < a.pnl_usd ? b : a)),
      total: monthData.reduce((a, b) => a + b.pnl_usd, 0),
      trades: monthData.reduce((a, b) => a + b.trades, 0),
    };
  }, [monthData]);
  const recentRecords = useMemo(
    () => (data?.records?.records ?? []).slice(0, 8),
    [data]
  );

  // Bars only carry their value when there is room for one under each.
  // Otherwise the best and worst months keep theirs; the rest answer to a tap.
  const unlabelled = useMemo(() => {
    const crowded = plotWidth > 0 && plotWidth / Math.max(monthData.length, 1) < LABEL_PITCH;
    if (!crowded) return new Set<number>();
    const keep = new Set<number>();
    if (monthStats) {
      keep.add(monthData.indexOf(monthStats.best));
      keep.add(monthData.indexOf(monthStats.worst));
    }
    return new Set(monthData.map((_, i) => i).filter((i) => !keep.has(i)));
  }, [plotWidth, monthData, monthStats]);

  if (loading) {
    return (
      <DashboardLayout>
        <PageLoading title="the dashboard" />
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

  const { account, summary, monthly, records, costs, openCount } = data;
  const unrealized = account ? account.unrealized : (summary?.unrealized_usd ?? null);
  const realized = summary?.realized_usd ?? null;
  const closedCount = summary?.closed_count ?? null;
  const winRate =
    summary && summary.closed_winners + summary.closed_losers > 0
      ? (summary.closed_winners / (summary.closed_winners + summary.closed_losers)) * 100
      : null;
  const source = summary?.source ?? records?.source ?? "estimated";
  const missing = [
    !account && "account balances",
    !summary && "the P&L summary",
    !monthly && "monthly P&L",
    !records && "closed positions",
    !costs && "lifetime figures",
  ].filter(Boolean);

  return (
    <DashboardLayout>
      <div className="space-y-8">
        <PageHeader
          title="Dashboard"
          description="Live futures account running the ST 10/3.5 trend-ride strategy on 4H charts."
          actions={
            <>
              <Tag>{source === "exchange" ? "Exchange data" : "Estimated data"}</Tag>
              <DataControls
                live={autoRefresh}
                onLiveChange={setAutoRefresh}
                onRefresh={() => void reload()}
                refreshing={refreshing}
                updatedAt={updatedAt}
              />
            </>
          }
        />

        {error ? (
          <InlineNotice tone="error">
            Refresh failed ({error}). Showing figures from the last successful
            load{updatedAt ? ` at ${new Date(updatedAt).toLocaleTimeString()}` : ""}.
          </InlineNotice>
        ) : missing.length > 0 ? (
          <InlineNotice>
            The engine did not return {missing.join(", ")}. Everything else is current.
          </InlineNotice>
        ) : null}

        <section aria-label="Account" className="space-y-4">
          <SectionHeading title="Account" />
          <StatGrid>
            <Stat label="Equity" value={formatBalance(account?.equity ?? null)} />
            <Stat label="Wallet balance" value={formatBalance(account?.wallet_balance ?? null)} />
            <Stat
              label="Unrealized"
              value={formatUsd(unrealized)}
              tone={pnlClass(unrealized)}
              note={`${openCount} open position${openCount === 1 ? "" : "s"}`}
            />
            <Stat
              label="Realized, all time"
              value={formatUsd(realized)}
              tone={pnlClass(realized)}
            />
          </StatGrid>
          <dl className="panel grid grid-cols-2 gap-x-6 gap-y-4 rounded-2xl p-5 sm:grid-cols-3 xl:grid-cols-6">
            <Meta label="Closed positions" value={closedCount ?? "—"} />
            <Meta label="Win rate" value={winRate != null ? `${winRate.toFixed(1)}%` : "—"} />
            <Meta label="Available" value={formatBalance(account?.available ?? null)} />
            <Meta label="Live since" value={costs?.oldest ?? "—"} />
            <Meta
              label="Lifetime P&L"
              value={costs ? formatUsd(costs.lifetime_usd) : "—"}
              title={
                costs
                  ? `Binance-style lifetime PnL: price ${formatUsd(costs.realized_all_time_usd)}, commissions ${formatUsd(costs.commission_usd)}, funding ${formatUsd(costs.funding_usd)}. This is the number the Binance app shows.`
                  : undefined
              }
            />
            <Link
              href="/positions"
              prefetch={false}
              className="col-span-2 inline-flex items-center gap-1 self-center text-[13px] font-medium text-foreground transition-colors ease-soft hover:text-primary sm:col-span-1"
            >
              Open positions <ArrowRight className="size-3.5" />
            </Link>
          </dl>
        </section>

        <section aria-label="Realized P&L by month" className="space-y-4">
          <SectionHeading
            title="Realized P&L by month"
            description={
              monthStats
                ? `${formatUsd(monthStats.total)} over ${monthData.length} month${monthData.length === 1 ? "" : "s"} with ${monthStats.trades} closes.`
                : "Realized P&L per calendar month, UTC."
            }
            actions={
              allMonths.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <RangeSelect
                    label="From"
                    value={range?.from ?? allMonths[0].month}
                    options={allMonths}
                    max={range?.to ?? allMonths[allMonths.length - 1].month}
                    onChange={(from) =>
                      setRange({ from, to: range?.to ?? allMonths[allMonths.length - 1].month })
                    }
                  />
                  <RangeSelect
                    label="To"
                    value={range?.to ?? allMonths[allMonths.length - 1].month}
                    options={allMonths}
                    min={range?.from ?? allMonths[0].month}
                    onChange={(to) => setRange({ from: range?.from ?? allMonths[0].month, to })}
                  />
                  {range && (
                    <button
                      type="button"
                      onClick={() => setRange(null)}
                      className="h-8 rounded-lg px-2 text-[13px] font-medium text-muted-foreground transition-colors ease-soft hover:text-foreground"
                    >
                      Show all months
                    </button>
                  )}
                </div>
              )
            }
          />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="panel p-5 lg:col-span-2">
              {monthData.length === 0 ? (
                <EmptyState
                  title="No closed positions in this range"
                  hint="P&L appears here as soon as a monitored trade closes."
                />
              ) : (
                <ResponsiveContainer
                  width="100%"
                  height={260}
                  onResize={(w) => setPlotWidth(w)}
                >
                  <BarChart data={monthData} margin={{ top: 24, right: 12, bottom: 8, left: 12 }} barCategoryGap="28%">
                    <XAxis
                      dataKey="month"
                      tickFormatter={(v) => monthLabel(String(v))}
                      tick={AXIS_TICK}
                      tickLine={false}
                      axisLine={false}
                      dy={8}
                    />
                    {/* Room below the worst bar for its label; zero stays the floor above water. */}
                    <YAxis hide domain={[(min: number) => (min < 0 ? min * 1.4 - 0.5 : 0), "auto"]} />
                    <Tooltip
                      cursor={{ fill: "var(--muted)" }}
                      isAnimationActive={false}
                      content={({ active, payload }) => {
                        const row = payload?.[0]?.payload as MonthRow | undefined;
                        if (!active || !row) return null;
                        return (
                          <ChartTip
                            title={`${monthLabel(row.month, true)} · ${row.trades} closes`}
                            rows={[{ name: "Realized", value: formatUsd(row.pnl_usd), tone: pnlClass(row.pnl_usd) }]}
                          />
                        );
                      }}
                    />
                    <ReferenceLine y={0} stroke="var(--foreground)" strokeOpacity={0.28} />
                    <Bar dataKey="pnl_usd" radius={[3, 3, 0, 0]} maxBarSize={44} isAnimationActive={false}>
                      {monthData.map((m) => (
                        <Cell key={m.month} fill={m.pnl_usd >= 0 ? "var(--profit)" : "var(--loss)"} />
                      ))}
                      <LabelList dataKey="pnl_usd" content={<BarValue unlabelled={unlabelled} />} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="panel grid grid-rows-2 divide-y divide-border rounded-2xl">
              <div className="p-5">
                <p className="label">Best month</p>
                <p className="mt-1.5 font-mono text-2xl leading-none font-medium text-profit">
                  {monthStats ? formatUsd(monthStats.best.pnl_usd) : "—"}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {monthStats ? `${monthLabel(monthStats.best.month, true)} · ${monthStats.best.trades} closes` : ""}
                </p>
              </div>
              <div className="p-5">
                <p className="label">Worst month</p>
                <p className="mt-1.5 font-mono text-2xl leading-none font-medium text-loss">
                  {monthStats ? formatUsd(monthStats.worst.pnl_usd) : "—"}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {monthStats ? `${monthLabel(monthStats.worst.month, true)} · ${monthStats.worst.trades} closes` : ""}
                </p>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="Latest closed positions" className="space-y-4">
          <SectionHeading
            title="Latest closed positions"
            description="The eight most recent closes, newest first."
            actions={
              <Link
                href="/history"
                prefetch={false}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-foreground transition-colors ease-soft hover:text-primary"
              >
                Full history <ArrowRight className="size-3.5" />
              </Link>
            }
          />
          <div className="panel overflow-hidden rounded-2xl">
            {recentRecords.length === 0 ? (
              <EmptyState
                title="No closed positions yet"
                hint="Each close is recorded here the moment its stop or target fills."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Market</TableHead>
                    <TableHead className="hidden sm:table-cell">Exit reason</TableHead>
                    <TableHead>Closed</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">R multiple</TableHead>
                    <TableHead className="text-right">P&L</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentRecords.map((r) => (
                    <TableRow key={`${r.symbol}-${r.ts}`}>
                      <TableCell>
                        <span className="flex items-center gap-2 font-medium text-foreground">
                          {r.symbol}
                          {r.direction === "BUY" || r.direction === "SELL" ? (
                            <SideChip side={r.direction} />
                          ) : (
                            <Tag>Unmatched</Tag>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">
                        {r.exit_reason ?? "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {formatTimestamp(r.time)}
                      </TableCell>
                      <TableCell className="hidden text-right font-mono text-muted-foreground sm:table-cell">
                        {r.net_r != null ? signedR(r.net_r) : "—"}
                      </TableCell>
                      <TableCell
                        className={cn("text-right font-mono font-medium", pnlClass(r.pnl_usd ?? r.net_r))}
                      >
                        {r.pnl_usd != null ? formatUsd(r.pnl_usd) : r.net_r != null ? signedR(r.net_r) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </section>

        <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
          Equity, wallet and unrealized come straight from the futures account; realized sums the
          exchange&apos;s closed-position income in UTC.
          {costs && <> Lifetime P&L nets out {formatUsd(costs.commission_usd)} of commissions and {formatUsd(costs.funding_usd)} of funding.</>}
        </p>
      </div>
    </DashboardLayout>
  );
}
