"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  Eye,
  EyeOff,
  Layers,
  LayoutGrid,
  Rows3,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { ChartModal } from "@/components/chart-modal";
import { GradeChip, SideChip, Tag } from "@/components/chips";
import { DataControls } from "@/components/data-controls";
import { DashboardLayout } from "@/components/dashboard-layout";
import { PageHeader } from "@/components/page-header";
import {
  EmptyState,
  ErrorState,
  InlineNotice,
  PageLoading,
} from "@/components/page-states";
import { Segmented } from "@/components/segmented";
import { SortHead } from "@/components/sort-head";
import { SignalCard } from "@/components/signal-card";
import { Button } from "@/components/ui/button";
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
import { useNewSignalAlert } from "@/components/use-new-signal-alert";
import {
  getMonitoredSignals,
  getSignalStats,
  getSignals,
  type Signal,
  type SignalStats,
} from "@/lib/api";
import { usePolling } from "@/lib/use-polling";
import { compareNumbers, useSortState } from "@/lib/use-sort";
import { useWatchlist } from "@/lib/use-watchlist";
import { cn, formatPrice, formatTime, formatTimestamp } from "@/lib/utils";

const ROW_STEP = 100;
const CHART_PAGE_SIZE = 48;

type Direction = "all" | "BUY" | "SELL";
type Interval = "all" | "4h" | "30m";
type SortKey = "time" | "price" | "atr" | "breadth";

/** Ascending comparators; the sort direction is applied on top. */
/** Options are declared up front: the trigger shows the label of the selected
 *  item before the popup has ever mounted. */
const DIRECTIONS: ReadonlyArray<{ value: Direction; label: string }> = [
  { value: "all", label: "All directions" },
  { value: "BUY", label: "Long only" },
  { value: "SELL", label: "Short only" },
];
const INTERVALS: ReadonlyArray<{ value: Interval; label: string }> = [
  { value: "all", label: "All intervals" },
  { value: "4h", label: "4h" },
  { value: "30m", label: "30m" },
];

const COMPARE: Record<SortKey, (a: Signal, b: Signal) => number> = {
  time: (a, b) => new Date(a.detected_at).getTime() - new Date(b.detected_at).getTime(),
  price: (a, b) => a.price - b.price,
  atr: (a, b) => a.atr_pct - b.atr_pct,
  breadth: (a, b) => compareNumbers(a.breadth, b.breadth),
};

// ─── Day grouping: a dedicated "Today" section, then prior days ─────────────

interface DayGroup {
  key: string; // local YYYY-MM-DD
  label: string;
  isToday: boolean;
  signals: Signal[];
  buys: number;
  sells: number;
}

function localDayKey(d: Date): string {
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function dayLabel(key: string, todayKey: string, yesterdayKey: string): string {
  if (key === todayKey) return "Today";
  if (key === yesterdayKey) return "Yesterday";
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function buildDayGroups(signals: Signal[]): DayGroup[] {
  const now = new Date();
  const todayKey = localDayKey(now);
  const yesterdayKey = localDayKey(new Date(now.getTime() - 86400000));

  const map = new Map<string, DayGroup>();
  // Today's section is always present, even when no signal has landed yet.
  map.set(todayKey, {
    key: todayKey,
    label: "Today",
    isToday: true,
    signals: [],
    buys: 0,
    sells: 0,
  });
  for (const sig of signals) {
    const dt = new Date(sig.detected_at);
    const key = Number.isNaN(dt.getTime()) ? todayKey : localDayKey(dt);
    let group = map.get(key);
    if (!group) {
      group = { key, label: "", isToday: false, signals: [], buys: 0, sells: 0 };
      map.set(key, group);
    }
    group.signals.push(sig);
    if (sig.direction === "BUY") group.buys++;
    else group.sells++;
  }

  const groups = Array.from(map.values()).sort((a, b) =>
    a.key < b.key ? 1 : a.key > b.key ? -1 : 0
  );
  for (const g of groups) g.label = dayLabel(g.key, todayKey, yesterdayKey);
  return groups;
}

function MiniStat({ value, label, tone }: { value: number; label: string; tone?: string }) {
  return (
    <div className="px-3 py-2">
      <p className={cn("font-mono text-sm leading-none font-medium", tone ?? "text-foreground")}>
        {value.toLocaleString()}
      </p>
      <p className="label mt-1">{label}</p>
    </div>
  );
}

export default function SignalsPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [dirFilter, setDirFilter] = useState<Direction>("all");
  const [tfFilter, setTfFilter] = useState<Interval>("all");
  const [view, setView] = useState<"table" | "charts">("table");
  const [rowLimit, setRowLimit] = useState(ROW_STEP);
  const [chartLimit, setChartLimit] = useState(CHART_PAGE_SIZE);
  const [openSignal, setOpenSignal] = useState<Signal | null>(null);
  const { sort, toggle: toggleSort, sorted } = useSortState<SortKey>({ key: "time", dir: "desc" });

  const { data, error, loading, refreshing, updatedAt, reload } = usePolling(async () => {
    const [signals, stats, monitored] = await Promise.all([
      getSignals({
        interval: tfFilter === "all" ? undefined : tfFilter,
        direction: dirFilter === "all" ? undefined : dirFilter,
        limit: 1000,
      }),
      getSignalStats().catch(() => null),
      getMonitoredSignals().catch(() => [] as Signal[]),
    ]);
    return { signals, stats, monitored: monitored.map((s) => s.id) };
  }, { enabled: autoRefresh });

  // Filters live in the fetcher's closure: a change re-queries immediately.
  useEffect(() => {
    void reload();
  }, [dirFilter, tfFilter, reload]);

  const watched = useWatchlist(data?.monitored);
  const signals = useMemo(() => data?.signals ?? [], [data]);
  const stats: SignalStats | null = data?.stats ?? null;

  // Ring when a brand-new signal lands at the top of the polled list.
  useNewSignalAlert(signals, autoRefresh);

  const groups = useMemo(() => {
    const visible = signals.slice(0, rowLimit);
    return buildDayGroups(visible).map((g) => ({
      ...g,
      signals: sorted(g.signals, COMPARE[sort.key]),
    }));
  }, [signals, rowLimit, sort.key, sorted]);

  const filtered = dirFilter !== "all" || tfFilter !== "all";

  if (loading) {
    return (
      <DashboardLayout>
        <PageLoading title="signals" layout="table" />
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

  const onToggleMonitor = (sig: Signal) => void watched.setWatched(sig.id, !watched.has(sig.id));

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <PageHeader
          title="Signals"
          description="Every detection from the scanners, newest first. Open a row to see the trade on its chart."
          actions={
            <>
              {stats && (
                <div className="flex items-center divide-x divide-border rounded-lg border border-border bg-card">
                  <MiniStat value={stats.total_signals} label="Total" />
                  <MiniStat value={stats.signals_24h} label="Last 24h" tone="text-primary" />
                  <MiniStat value={stats.buy_count} label="Long" tone="text-profit" />
                  <MiniStat value={stats.sell_count} label="Short" tone="text-loss" />
                </div>
              )}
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

        {error && (
          <InlineNotice tone="error">
            Refresh failed ({error}). The list below is from the last successful load.
          </InlineNotice>
        )}
        {watched.error && <InlineNotice tone="error">{watched.error}</InlineNotice>}

        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={DIRECTIONS}
            value={dirFilter}
            onValueChange={(v) => setDirFilter(v as Direction)}
          >
            <SelectTrigger aria-label="Direction" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIRECTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            items={INTERVALS}
            value={tfFilter}
            onValueChange={(v) => setTfFilter(v as Interval)}
          >
            <SelectTrigger aria-label="Interval" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INTERVALS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[13px] text-muted-foreground">
            {signals.length.toLocaleString()} signal{signals.length === 1 ? "" : "s"}
            {filtered && " match the filters"}
          </span>
          <Segmented
            label="View as"
            value={view}
            onChange={setView}
            className="ml-auto"
            options={[
              { value: "table", label: "Table", icon: <Rows3 className="size-3.5" /> },
              { value: "charts", label: "Charts", icon: <LayoutGrid className="size-3.5" /> },
            ]}
          />
        </div>

        {signals.length === 0 ? (
          <EmptyState
            title={filtered ? "No signals match these filters" : "No signals yet"}
            hint={
              filtered
                ? "Widen the direction or interval filter to see more."
                : "Signals land here the moment a scanner fires."
            }
          />
        ) : view === "charts" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 2xl:grid-cols-3">
              {signals.slice(0, chartLimit).map((sig) => (
                <SignalCard
                  key={sig.id}
                  signal={sig}
                  monitored={watched.has(sig.id)}
                  onOpen={setOpenSignal}
                  onToggleMonitor={onToggleMonitor}
                />
              ))}
            </div>
            {chartLimit < signals.length && (
              <div className="flex items-center justify-center gap-3">
                <span className="text-[13px] text-muted-foreground">
                  Showing {chartLimit} of {signals.length}
                </span>
                <Button
                  variant="outline"
                  onClick={() => setChartLimit((n) => n + CHART_PAGE_SIZE)}
                  className="h-8 text-[13px] font-normal"
                >
                  Load more
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="panel overflow-hidden rounded-2xl">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-10">
                    <span className="sr-only">Watched</span>
                  </TableHead>
                  <SortHead label="Detected" sortKey="time" activeKey={sort.key} dir={sort.dir} onSort={toggleSort} />
                  <TableHead>Market</TableHead>
                  <TableHead>Side</TableHead>
                  <SortHead label="Price" sortKey="price" activeKey={sort.key} dir={sort.dir} onSort={toggleSort} align="right" />
                  <TableHead className="hidden text-right sm:table-cell">Stop</TableHead>
                  <SortHead label="ATR" sortKey="atr" activeKey={sort.key} dir={sort.dir} onSort={toggleSort} align="right" />
                  <SortHead
                    label="Breadth"
                    sortKey="breadth"
                    activeKey={sort.key}
                    dir={sort.dir}
                    onSort={toggleSort}
                    align="right"
                    className="hidden md:table-cell"
                  />
                  <TableHead className="hidden md:table-cell">Quality</TableHead>
                  <TableHead className="hidden lg:table-cell">Risk</TableHead>
                  <TableHead className="hidden md:table-cell">Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={11} className="bg-muted/60 px-4 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <span className={cn("text-[13px] font-medium", group.isToday ? "text-primary" : "text-foreground")}>
                            {group.label}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {group.signals.length} signal{group.signals.length === 1 ? "" : "s"}
                            <span className="text-profit"> · {group.buys} long</span>
                            <span className="text-loss"> · {group.sells} short</span>
                          </span>
                        </div>
                      </TableCell>
                    </TableRow>

                    {group.signals.length === 0 ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={11} className="py-6 text-center text-[13px] text-muted-foreground">
                          Nothing yet today. The next scan lands here.
                        </TableCell>
                      </TableRow>
                    ) : (
                      group.signals.map((sig) => {
                        const watching = watched.has(sig.id);
                        return (
                          <TableRow
                            key={sig.id}
                            className="cursor-pointer"
                            onClick={() => setOpenSignal(sig)}
                          >
                            <TableCell>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void watched.setWatched(sig.id, !watching);
                                }}
                                aria-pressed={watching}
                                aria-label={watching ? `Stop watching ${sig.symbol}` : `Watch ${sig.symbol}`}
                                title={watching ? "Stop watching" : "Watch"}
                                className={cn(
                                  "flex size-7 items-center justify-center rounded-md transition-colors ease-soft",
                                  watching
                                    ? "bg-primary/10 text-primary"
                                    : "text-muted-foreground/60 hover:bg-accent hover:text-foreground"
                                )}
                              >
                                {watching ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                              </button>
                            </TableCell>
                            <TableCell className="font-mono text-muted-foreground" title={formatTimestamp(sig.detected_at)}>
                              {formatTime(sig.detected_at)}
                            </TableCell>
                            <TableCell>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setOpenSignal(sig);
                                }}
                                className="rounded font-medium text-foreground transition-colors ease-soft hover:text-primary"
                              >
                                {sig.symbol}
                              </button>
                            </TableCell>
                            <TableCell>
                              <SideChip side={sig.direction === "BUY" ? "BUY" : "SELL"} />
                            </TableCell>
                            <TableCell className="text-right font-mono">{formatPrice(sig.price)}</TableCell>
                            <TableCell className="hidden text-right font-mono text-muted-foreground sm:table-cell">
                              {formatPrice(sig.initial_stop ?? sig.sl ?? NaN)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-muted-foreground">
                              {sig.atr_pct.toFixed(2)}%
                            </TableCell>
                            <TableCell className="hidden text-right font-mono md:table-cell">
                              {sig.breadth != null ? (
                                <span
                                  className={cn(
                                    "inline-flex min-w-9 justify-end", // a dash and a value occupy the same room
                                    sig.breadth >= 0.5 ? "text-profit" : sig.breadth >= 0.3 ? "text-grade-c" : "text-loss"
                                  )}
                                >
                                  {(sig.breadth * 100).toFixed(0)}%
                                </span>
                              ) : (
                                "—"
                              )}
                            </TableCell>
                            <TableCell className="hidden md:table-cell">
                              {sig.quality ? <GradeChip grade={sig.quality} reason={sig.quality_reason} /> : "—"}
                            </TableCell>
                            <TableCell className="hidden lg:table-cell">
                              {sig.risk_level ? <Tag>{sig.risk_level}</Tag> : "—"}
                            </TableCell>
                            <TableCell className="hidden text-muted-foreground md:table-cell">
                              <span className="flex items-center gap-1.5">
                                {sig.source === "both" ? (
                                  <Layers className="size-3.5 opacity-70" />
                                ) : sig.source === "marketcap" ? (
                                  <TrendingUp className="size-3.5 opacity-70" />
                                ) : (
                                  <TrendingDown className="size-3.5 opacity-70" />
                                )}
                                {sig.source}
                                {sig.interval ? ` · ${sig.interval.toUpperCase()}` : ""}
                              </span>
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>

            {signals.length > rowLimit && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
                <span className="text-[13px] text-muted-foreground">
                  Showing the newest {rowLimit} of {signals.length}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setRowLimit((n) => n + ROW_STEP)}
                    className="h-8 text-[13px] font-normal"
                  >
                    Show {Math.min(ROW_STEP, signals.length - rowLimit)} more
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setRowLimit(signals.length)}
                    className="h-8 text-[13px] font-normal"
                  >
                    Show all
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {openSignal && (
        <ChartModal
          signal={openSignal}
          onClose={() => setOpenSignal(null)}
          monitored={watched.has(openSignal.id)}
          onToggleMonitor={onToggleMonitor}
        />
      )}
    </DashboardLayout>
  );
}
