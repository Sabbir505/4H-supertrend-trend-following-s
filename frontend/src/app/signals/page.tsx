"use client";

import { Fragment, useState, useEffect, useCallback, useMemo } from "react";
import { DashboardLayout } from "@/components/dashboard-layout";
import { Badge } from "@/components/ui/badge";
import { ChartModal } from "@/components/chart-modal";
import { SignalCard } from "@/components/signal-card";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowUpRight,
  ArrowDownRight,
  Activity,
  RefreshCw,
  Radio,
  Clock,
  Layers,
  TrendingUp,
  TrendingDown,
  Eye,
  EyeOff,
  CalendarDays,
  LayoutGrid,
  Rows3,
  Plus,
} from "lucide-react";
import {
  getSignals,
  getSignalStats,
  getMonitoredSignals,
  toggleMonitor,
  Signal,
  SignalStats,
} from "@/lib/api";
import { cn, formatPrice, formatTimestamp } from "@/lib/utils";
import { useNewSignalAlert } from "@/components/use-new-signal-alert";

const QUALITY_STYLES: Record<string, string> = {
  A: "border-emerald-500/30 text-emerald-400 bg-emerald-500/5",
  B: "border-sky-500/30 text-sky-400 bg-sky-500/5",
  C: "border-amber-500/30 text-amber-400 bg-amber-500/5",
  D: "border-red-500/30 text-red-400 bg-red-500/5",
};

const CHART_PAGE_SIZE = 48;

function breadthClass(b: number): string {
  if (b >= 0.5) return "text-emerald-400";
  if (b >= 0.3) return "text-amber-400";
  return "text-red-400";
}

// ─── Day grouping: a dedicated "Daily" (Today) section, then prior days ──────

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
  if (signals.length === 0) return [];

  const now = new Date();
  const todayKey = localDayKey(now);
  const yesterdayKey = localDayKey(new Date(now.getTime() - 86400000));

  const map = new Map<string, DayGroup>();
  for (const sig of signals) {
    const dt = new Date(sig.detected_at);
    const key = isNaN(dt.getTime()) ? todayKey : localDayKey(dt);
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        label: "",
        isToday: key === todayKey,
        signals: [],
        buys: 0,
        sells: 0,
      };
      map.set(key, group);
    }
    group.signals.push(sig);
    if (sig.direction === "BUY") group.buys++;
    else group.sells++;
  }

  // The Daily section is always present, even when no signal has landed yet.
  if (!map.has(todayKey)) {
    map.set(todayKey, {
      key: todayKey,
      label: "Today",
      isToday: true,
      signals: [],
      buys: 0,
      sells: 0,
    });
  }

  const groups = Array.from(map.values()).sort((a, b) =>
    a.key < b.key ? 1 : a.key > b.key ? -1 : 0
  );
  for (const g of groups) g.label = dayLabel(g.key, todayKey, yesterdayKey);
  return groups;
}

function SignalRow({
  sig,
  monitored,
  onToggle,
  onOpen,
}: {
  sig: Signal;
  monitored: boolean;
  onToggle: (id: string) => void;
  onOpen: (sig: Signal) => void;
}) {
  const isBuy = sig.direction === "BUY";
  return (
    <TableRow
      className="cursor-pointer"
      onClick={() => onOpen(sig)}
    >
      <TableCell>
        <button
          onClick={(event) => {
            event.stopPropagation();
            onToggle(sig.id);
          }}
          title={monitored ? "Unmonitor" : "Monitor"}
          className={`p-1.5 rounded-md transition-colors ${
            monitored
              ? "text-[#d9a441] bg-[#d9a441]/10"
              : "text-muted-foreground/40 hover:text-foreground hover:bg-white/5"
          }`}
        >
          {monitored ? (
            <Eye className="w-4 h-4" />
          ) : (
            <EyeOff className="w-4 h-4" />
          )}
        </button>
      </TableCell>
      <TableCell className="text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Clock className="w-3 h-3 shrink-0 opacity-60" />
          {formatTimestamp(sig.detected_at)}
        </span>
      </TableCell>
      <TableCell className="font-semibold text-foreground">
        {sig.symbol}
      </TableCell>
      <TableCell>
        <Badge
          variant="outline"
          className={`text-[10px] font-bold ${
            isBuy
              ? "border-emerald-500/30 text-emerald-400 bg-emerald-500/5"
              : "border-red-500/30 text-red-400 bg-red-500/5"
          }`}
        >
          {isBuy ? (
            <ArrowUpRight className="w-3 h-3" />
          ) : (
            <ArrowDownRight className="w-3 h-3" />
          )}
          {sig.direction}
        </Badge>
      </TableCell>
      <TableCell className="text-right font-mono">
        {formatPrice(sig.price)}
      </TableCell>
      <TableCell className="text-right font-mono text-muted-foreground">
        {sig.atr_pct.toFixed(2)}%
      </TableCell>
      <TableCell className="text-right font-mono text-red-400/80">
        {sig.initial_stop != null
          ? formatPrice(sig.initial_stop)
          : sig.sl != null
            ? formatPrice(sig.sl)
            : "—"}
      </TableCell>
      <TableCell
        className={`text-right font-mono ${
          sig.breadth != null
            ? breadthClass(sig.breadth)
            : "text-muted-foreground"
        }`}
      >
        {sig.breadth != null ? `${(sig.breadth * 100).toFixed(0)}%` : "—"}
      </TableCell>
      <TableCell>
        {sig.risk_level ? (
          <Badge
            variant="outline"
            className="text-[10px] border-white/10 text-muted-foreground"
          >
            {sig.risk_level}
          </Badge>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell>
        {sig.quality ? (
          <Badge
            variant="outline"
            className={`text-[10px] font-bold ${
              QUALITY_STYLES[sig.quality] ??
              "border-white/10 text-muted-foreground"
            }`}
            title={sig.quality_reason ?? undefined}
          >
            {sig.quality}
          </Badge>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <span className="flex items-center gap-1.5">
          {sig.source === "both" ? (
            <Layers className="w-3 h-3 shrink-0 opacity-60" />
          ) : sig.source === "marketcap" ? (
            <TrendingUp className="w-3 h-3 shrink-0 opacity-60" />
          ) : (
            <TrendingDown className="w-3 h-3 shrink-0 opacity-60" />
          )}
          {sig.source}
          {sig.interval ? ` · ${sig.interval.toUpperCase()}` : ""}
        </span>
      </TableCell>
    </TableRow>
  );
}

export default function SignalsPage() {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [stats, setStats] = useState<SignalStats | null>(null);
  const [monitoredIds, setMonitoredIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [dirFilter, setDirFilter] = useState<"all" | "BUY" | "SELL">("all");
  const [tfFilter, setTfFilter] = useState<"all" | "4h" | "30m">("all");
  const [view, setView] = useState<"charts" | "table">("table");
  const [chartLimit, setChartLimit] = useState(CHART_PAGE_SIZE);
  const [openSignal, setOpenSignal] = useState<Signal | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [data, st, mon] = await Promise.all([
        getSignals({
          interval: tfFilter === "all" ? undefined : tfFilter,
          direction: dirFilter === "all" ? undefined : dirFilter,
          limit: 1000,
        }),
        getSignalStats().catch(() => null),
        getMonitoredSignals().catch(() => [] as Signal[]),
      ]);
      setSignals(data);
      setStats(st);
      setMonitoredIds(new Set(mon.map((s) => s.id)));
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to fetch signals"
      );
    } finally {
      setLoading(false);
    }
  }, [dirFilter, tfFilter]);

  useEffect(() => {
    fetchData();
    if (!autoRefresh) return;
    const interval = setInterval(fetchData, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchData]);

  const handleToggleMonitor = async (id: string) => {
    try {
      const res = await toggleMonitor(id);
      setMonitoredIds((prev) => {
        const next = new Set(prev);
        if (res.monitored) next.add(id);
        else next.delete(id);
        return next;
      });
    } catch {
      // backend unreachable — leave state unchanged
    }
  };

  // Ring when a brand-new signal lands at the top of the polled list.
  useNewSignalAlert(signals, autoRefresh);

  const groups = useMemo(() => buildDayGroups(signals), [signals]);

  if (loading) {
    return (
      <DashboardLayout>
        <div className="space-y-6 animate-pulse">
          <div className="h-9 w-64 bg-white/5 rounded-xl" />
          <div className="glass rounded-2xl h-64" />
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
            <h3 className="text-foreground font-semibold mb-1">
              Connection Error
            </h3>
            <p className="text-sm text-muted-foreground">{error}</p>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        {/* Page header + signal stats */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 animate-fade-in-up">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Signals</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Every detection caught by the scanners, grouped by day — newest
              first
            </p>
          </div>
          <div className="flex items-center gap-3">
            {stats && (
              <div className="glass rounded-xl px-4 py-2.5 flex items-center gap-4">
                <div className="text-right">
                  <p className="font-mono text-sm font-bold text-foreground">
                    {stats.total_signals}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                    Total
                  </p>
                </div>
                <div className="w-px h-9 bg-white/10" />
                <div className="text-right">
                  <p className="font-mono text-sm font-bold text-[#d9a441]">
                    {stats.signals_24h}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                    Last 24h
                  </p>
                </div>
                <div className="w-px h-9 bg-white/10" />
                <div className="text-right">
                  <p className="font-mono text-sm font-bold text-emerald-400">
                    {stats.buy_count}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                    Buys
                  </p>
                </div>
                <div className="w-px h-9 bg-white/10" />
                <div className="text-right">
                  <p className="font-mono text-sm font-bold text-red-400">
                    {stats.sell_count}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                    Sells
                  </p>
                </div>
              </div>
            )}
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

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3 animate-fade-in-up">
          <Select
            value={dirFilter}
            onValueChange={(v) => setDirFilter(v as "all" | "BUY" | "SELL")}
          >
            <SelectTrigger className="w-[150px]">
              <SelectValue placeholder="Direction" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All directions</SelectItem>
              <SelectItem value="BUY">BUY only</SelectItem>
              <SelectItem value="SELL">SELL only</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={tfFilter}
            onValueChange={(v) => setTfFilter(v as "all" | "4h" | "30m")}
          >
            <SelectTrigger className="w-[130px]">
              <SelectValue placeholder="Interval" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All intervals</SelectItem>
              <SelectItem value="4h">4h</SelectItem>
              <SelectItem value="30m">30m</SelectItem>
            </SelectContent>
          </Select>
          <Badge
            variant="outline"
            className="text-[10px] border-white/10 text-muted-foreground"
          >
            {signals.length} signal{signals.length === 1 ? "" : "s"}
            {dirFilter !== "all" || tfFilter !== "all" ? " (filtered)" : ""}
          </Badge>

          <div className="ml-auto flex items-center gap-1 rounded-lg glass p-1">
            <button
              onClick={() => setView("charts")}
              title="Chart grid"
              aria-label="Chart grid"
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition-colors",
                view === "charts"
                  ? "bg-[#d9a441]/15 text-[#d9a441]"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Charts
            </button>
            <button
              onClick={() => setView("table")}
              title="Signal table"
              aria-label="Signal table"
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition-colors",
                view === "table"
                  ? "bg-[#d9a441]/15 text-[#d9a441]"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Rows3 className="w-3.5 h-3.5" />
              Table
            </button>
          </div>
        </div>

        {/* Signals — chart grid by default, dense table on request */}
        {signals.length === 0 ? (
          <div className="glass rounded-2xl">
            <div className="flex flex-col items-center justify-center h-52 text-muted-foreground">
              <Radio className="w-8 h-8 mb-2 opacity-30" />
              <p className="text-sm">
                {dirFilter !== "all" || tfFilter !== "all"
                  ? "No signals match the current filters"
                  : "No signals caught yet"}
              </p>
            </div>
          </div>
        ) : view === "charts" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3 animate-fade-in-up">
              {signals.slice(0, chartLimit).map((sig) => (
                <SignalCard
                  key={sig.id}
                  signal={sig}
                  monitored={monitoredIds.has(sig.id)}
                  onOpen={setOpenSignal}
                  onToggleMonitor={(s) => handleToggleMonitor(s.id)}
                />
              ))}
            </div>
            {chartLimit < signals.length && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <span className="text-[11px] text-muted-foreground">
                  Showing {Math.min(chartLimit, signals.length)} of{" "}
                  {signals.length} signals
                </span>
                <button
                  onClick={() =>
                    setChartLimit((n) => n + CHART_PAGE_SIZE)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg glass px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Load more
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="glass rounded-2xl overflow-hidden animate-fade-in-up">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Watch</TableHead>
                  <TableHead>Detected</TableHead>
                  <TableHead>Symbol</TableHead>
                  <TableHead>Dir</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead className="text-right">ATR %</TableHead>
                  <TableHead className="text-right">Stop</TableHead>
                  <TableHead className="text-right">Breadth</TableHead>
                  <TableHead>Risk</TableHead>
                  <TableHead>Quality</TableHead>
                  <TableHead>Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    {/* Day divider / section header */}
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={11} className="p-0">
                        <div
                          className={cn(
                            "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5",
                            group.isToday ? "bg-[#d9a441]/5" : "bg-white/[0.02]"
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <CalendarDays
                              className={cn(
                                "w-3.5 h-3.5",
                                group.isToday
                                  ? "text-[#d9a441]"
                                  : "text-muted-foreground/70"
                              )}
                            />
                            <span
                              className={cn(
                                "text-sm font-semibold",
                                group.isToday
                                  ? "text-[#d9a441]"
                                  : "text-foreground/90"
                              )}
                            >
                              {group.label}
                            </span>
                            {group.isToday && (
                              <span className="text-[10px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded-full border border-[#d9a441]/30 text-[#d9a441] bg-[#d9a441]/5">
                                Daily
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-[11px]">
                            <span className="text-muted-foreground">
                              {group.signals.length} signal
                              {group.signals.length === 1 ? "" : "s"}
                            </span>
                            <span className="text-emerald-400/80">
                              {group.buys} buy{group.buys === 1 ? "" : "s"}
                            </span>
                            <span className="text-red-400/80">
                              {group.sells} sell
                              {group.sells === 1 ? "" : "s"}
                            </span>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>

                    {group.signals.length === 0 ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell
                          colSpan={11}
                          className="py-6 text-center text-sm text-muted-foreground"
                        >
                          No signals yet today — the next scan lands here.
                        </TableCell>
                      </TableRow>
                    ) : (
                      group.signals.map((sig) => (
                        <SignalRow
                          key={sig.id}
                          sig={sig}
                          monitored={monitoredIds.has(sig.id)}
                          onToggle={handleToggleMonitor}
                          onOpen={setOpenSignal}
                        />
                      ))
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {openSignal && (
        <ChartModal
          signal={openSignal}
          onClose={() => setOpenSignal(null)}
          monitored={monitoredIds.has(openSignal.id)}
          onToggleMonitor={(s) => handleToggleMonitor(s.id)}
        />
      )}
    </DashboardLayout>
  );
}
