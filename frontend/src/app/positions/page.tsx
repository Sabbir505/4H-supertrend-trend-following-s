"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { DataControls, RelativeTime } from "@/components/data-controls";
import { DashboardLayout } from "@/components/dashboard-layout";
import { PageHeader, SectionHeading } from "@/components/page-header";
import {
  EmptyState,
  ErrorState,
  InlineNotice,
  PageLoading,
} from "@/components/page-states";
import { SideChip, Tag } from "@/components/chips";
import { Stat } from "@/components/stat";
import { getDailyPnl, getKlines, getOpenPositions, getPnlSummary, type DailyPnl, type KlineData, type OpenPosition, type PnlSummary } from "@/lib/api";
import { usePolling } from "@/lib/use-polling";
import { Sparkline } from "@/components/sparkline";
import { cn, formatPrice, formatUsd, pnlClass } from "@/lib/utils";
import { PnlHeatmap } from "@/components/pnl-heatmap";

/** Half a year of daily P&L is offered to the heatmap, which shows as many
 *  weeks as fit the card. */
const HEATMAP_DAYS = 182;

interface PositionData {
  positions: OpenPosition[];
  summary: PnlSummary | null;
  daily: DailyPnl | null;
}

export default function PositionsPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const { data, error, loading, refreshing, updatedAt, reload } =
    usePolling<PositionData>(async () => {
      // Summary/daily failure (e.g. older backend) must not take the page
      // down; the strip falls back to open-positions-only totals.
      const [positions, summary, daily] = await Promise.all([
        getOpenPositions(),
        getPnlSummary().catch(() => null),
        getDailyPnl().catch(() => null),
      ]);
      return { positions, summary, daily };
    }, { enabled: autoRefresh });

  const positions = useMemo(() => data?.positions ?? [], [data]);
  const daily = data?.daily ?? null;

  // Sparklines for the position symbols (the entry line shows at a glance
  // whether the trade is in or out of profit). Prices also back up the mark
  // when the API's current price is missing.
  // The result is tagged with the symbol list it was fetched for, so a stale
  // set never stands in while a new one loads.
  const klineKey = useMemo(() => positions.map((p) => p.symbol).join(","), [positions]);
  const [klineState, setKlineState] = useState<{ key: string; data: Record<string, KlineData> } | null>(null);
  const klinesReady = klineState?.key === klineKey;
  const klines = klinesReady && klineState ? klineState.data : {};
  useEffect(() => {
    const symbols = Array.from(new Set(klineKey.split(",").filter(Boolean)));
    if (symbols.length === 0) return;
    let cancelled = false;
    getKlines(symbols)
      .then((data) => {
        if (!cancelled) setKlineState({ key: klineKey, data });
      })
      .catch(() => {
        if (!cancelled) setKlineState({ key: klineKey, data: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [klineKey]);

  const totals = useMemo(() => {
    let inProfit = 0;
    let underwater = 0;
    for (const p of positions) {
      if (p.pnl_usd == null) continue;
      if (p.pnl_usd >= 0) inProfit++;
      else underwater++;
    }
    return { inProfit, underwater };
  }, [positions]);

  // Header strip and heatmap both read the current UTC month's daily series.
  const month = useMemo(() => {
    const prefix = new Date().toISOString().slice(0, 7); // "YYYY-MM"
    const monthDays = (daily?.days ?? []).filter((d) => d.date.startsWith(prefix));
    const sum = (pick: (d: DailyPnl["days"][number]) => number) =>
      monthDays.reduce((acc, d) => acc + pick(d), 0);
    return {
      short: new Date(`${prefix}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
      realized: sum((d) => d.pnl_usd),
      closes: sum((d) => d.trades),
      wins: sum((d) => d.winners),
      losses: sum((d) => d.losers),
      history: (daily?.days ?? []).slice(-HEATMAP_DAYS),
    };
  }, [daily]);

  if (loading) {
    return (
      <DashboardLayout>
        <PageLoading title="positions" />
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

  const realizedAllTime = data.summary?.realized_usd ?? null;
  const unrealized = data.summary ? data.summary.unrealized_usd : totalsInUsd(positions);

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <PageHeader
          title="Positions"
          description="Open positions with the stop each one is trailing, plus the P&L they and this month's closes have produced."
          actions={
            <DataControls
              live={autoRefresh}
              onLiveChange={setAutoRefresh}
              onRefresh={() => void reload()}
              refreshing={refreshing}
              updatedAt={updatedAt}
            />
          }
        />

        {error && (
          <InlineNotice tone="error">
            Refresh failed ({error}). Positions below are from the last successful load.
          </InlineNotice>
        )}

        <div className="panel grid divide-y divide-border rounded-2xl sm:grid-cols-3 sm:divide-x sm:divide-y-0 [&>div]:p-5">
          <Stat
            label="Month and open"
            value={formatUsd(month.realized + unrealized)}
            tone={positions.length > 0 || month.closes > 0 ? pnlClass(month.realized + unrealized) : undefined}
            note={`${positions.length} open · all-time realized ${formatUsd(realizedAllTime)}`}
          />
          <Stat
            label={`Realized in ${month.short}`}
            value={formatUsd(month.realized)}
            tone={month.closes > 0 ? pnlClass(month.realized) : undefined}
            note={
              daily
                ? month.closes > 0
                  ? `${month.closes} closes · ${month.wins}W / ${month.losses}L`
                  : "No closes yet"
                : "Unavailable from the engine"
            }
          />
          <Stat
            label="Unrealized"
            value={formatUsd(unrealized)}
            tone={positions.length > 0 ? pnlClass(unrealized) : undefined}
            note={
              positions.length > 0
                ? `${totals.inProfit} in profit · ${totals.underwater} underwater`
                : "Nothing open"
            }
          />
        </div>

        <section className="space-y-4">
          <SectionHeading
            title="Daily P&L"
            description={
              <>
                Realized P&L per UTC day
                {daily?.source === "estimated" && ", valued at the fixed margin per trade"}
                {". "}
                <Link href="/history" prefetch={false} className="text-foreground underline decoration-border underline-offset-4 transition-colors ease-soft hover:decoration-foreground">
                  Every close is on the History page
                </Link>
                .
              </>
            }
          />
          <div className="panel p-5">
            {month.history.length === 0 ? (
              <EmptyState
                title="No closed positions in the last six months"
                hint="A day lights up here as soon as a monitored trade closes."
              />
            ) : (
              <PnlHeatmap days={month.history} />
            )}
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeading title="Open positions" description={`${positions.length} live on the exchange.`} />
          {positions.length === 0 ? (
            <EmptyState
              title="No open positions right now"
              hint="A card appears here the moment the trend-ride trail takes a trade."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {positions.map((pos) => (
                <PositionCard key={pos.symbol} pos={pos} kline={klines[pos.symbol]} klinesReady={klinesReady} />
              ))}
            </div>
          )}
        </section>
      </div>
    </DashboardLayout>
  );
}

/** Label-over-value pair inside a position card. */
function Field({ label, value, tone, title }: { label: string; value: string; tone?: string; title?: string }) {
  return (
    <div title={title} className="min-w-0">
      <p className="label truncate">{label}</p>
      <p className={cn("mt-0.5 truncate font-mono text-sm text-foreground", tone)}>{value}</p>
    </div>
  );
}

function PositionCard({ pos, kline, klinesReady }: { pos: OpenPosition; kline?: KlineData; klinesReady: boolean }) {
  const isBuy = pos.direction === "BUY";
  const mark = pos.current_price ?? kline?.current ?? null;
  // Prefer the API's percent; fall back to the price move from entry.
  const pnlPct =
    pos.pnl_pct ??
    (mark != null && pos.entry > 0
      ? ((isBuy ? mark - pos.entry : pos.entry - mark) / pos.entry) * 100
      : null);
  const tone = pnlClass(pnlPct);
  const stop = pos.trail_stop ?? pos.initial_stop ?? null;

  return (
    <div className="panel panel-hover rounded-2xl p-5">
      <div className="flex items-center gap-2">
        <span className="truncate text-base font-medium text-foreground">{pos.symbol}</span>
        <SideChip side={isBuy ? "BUY" : "SELL"} />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {pos.leverage != null && (
            <Tag title={pos.position_amt != null ? `Size ${pos.position_amt} ${pos.symbol.replace("USDT", "")}` : undefined}>
              {pos.leverage}×
            </Tag>
          )}
          {pos.interval && <Tag>{pos.interval.toUpperCase()}</Tag>}
        </span>
      </div>

      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="label">Mark price</p>
          <p className="mt-0.5 truncate font-mono text-2xl leading-none font-medium text-foreground">
            {mark != null ? formatPrice(mark) : "—"}
          </p>
        </div>
        <p className={cn("font-mono text-base font-medium", tone)}>
          {pnlPct != null ? `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%` : "—"}
        </p>
      </div>

      <div className="mt-3 h-10">
        {kline ? (
          <Sparkline closes={kline.closes} entry={pos.entry} positive={(pnlPct ?? 0) >= 0} className="h-full w-full" />
        ) : (
          <div className={cn("h-full w-full rounded-lg bg-muted", !klinesReady && "animate-pulse")} />
        )}
      </div>

      <div className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-4">
        <Field label="Entry" value={formatPrice(pos.entry)} />
        <Field label="Trail stop" value={stop != null ? formatPrice(stop) : "—"} tone="text-loss/90" />
        <Field
          label="Liquidation"
          value={pos.liquidation_price != null ? formatPrice(pos.liquidation_price) : "—"}
          tone="text-grade-c"
        />
      </div>

      <div className="mt-4 flex items-center justify-between gap-3 text-[13px]">
        <span className={cn("font-mono font-medium", pnlClass(pos.pnl_usd))}>
          P&L {pos.pnl_usd != null ? formatUsd(pos.pnl_usd) : "—"}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="shrink-0">Opened</span>
          {pos.entry_time ? (
            <RelativeTime at={pos.entry_time} />
          ) : pos.position_amt != null ? (
            <span className="truncate">size {pos.position_amt}</span>
          ) : (
            "—"
          )}
          {pos.trail_stop_asof && (
            <>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">trailed</span>
              <RelativeTime at={pos.trail_stop_asof} />
            </>
          )}
        </span>
      </div>
    </div>
  );
}

/** Sum of open-position P&L when the engine's summary is unavailable. */
function totalsInUsd(positions: OpenPosition[]): number {
  return positions.reduce((acc, p) => acc + (p.pnl_usd ?? 0), 0);
}
