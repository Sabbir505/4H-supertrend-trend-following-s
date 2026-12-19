"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Clock, Eye, EyeOff, Layers, Maximize2, TrendingDown, TrendingUp } from "lucide-react";
import { GradeChip, SideChip, Tag } from "@/components/chips";
import { TradingChart } from "@/components/trading-chart";
import { prefetchCandles } from "@/lib/candles";
import type { Signal } from "@/lib/api";
import { useIndicators } from "@/lib/indicators";
import { useSignalMarker } from "@/lib/signal-levels";
import { cn, formatPrice, formatTimestamp, pnlClass } from "@/lib/utils";

/** Short label for the signal's source strategy — the feed now carries two:
 *  the Supertrend trend-ride engine and the (signal-only) EMA cross scan. */
function strategyLabel(strategy?: string | null): string {
  if (strategy?.startsWith("ema_cross_")) {
    const parts = strategy.split("_");
    return `EMA ${parts[2]}/${parts[3]}`;
  }
  return "Supertrend";
}

interface SignalCardProps {
  signal: Signal;
  monitored?: boolean;
  onOpen: (signal: Signal) => void;
  onToggleMonitor?: (signal: Signal) => void;
  /** Chart height in px. */
  chartHeight?: number;
}

export function SignalCard({
  signal,
  monitored = false,
  onOpen,
  onToggleMonitor,
  chartHeight = 200,
}: SignalCardProps) {
  const [lastClose, setLastClose] = useState<number | null>(null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const { indicators } = useIndicators();

  // A preview pane is too short for oscillator strips — overlays only.
  const cardIndicators = indicators.filter((i) => !i.pane);

  const isBuy = signal.direction === "BUY";
  const interval = signal.interval || "4h";

  const pnlPct =
    lastClose == null || signal.price === 0
      ? null
      : ((lastClose - signal.price) / signal.price) * 100 * (isBuy ? 1 : -1);

  // The trade box is read-only on a preview — the card opens the full chart.
  const marker = useSignalMarker(signal);

  function handlePointerDown(event: ReactPointerEvent) {
    pointerStart.current = { x: event.clientX, y: event.clientY };
  }

  function handlePointerUp(event: ReactPointerEvent) {
    const start = pointerStart.current;
    pointerStart.current = null;
    if (!start) return;
    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    // A drag means the reader was panning the chart, not asking for the
    // fullscreen view.
    if (moved > 5) return;
    onOpen(signal);
  }

  return (
    <div
      onPointerEnter={() => prefetchCandles(signal.symbol, interval, 500)}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className="panel panel-hover group flex cursor-pointer flex-col gap-3 rounded-2xl p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-base font-medium text-foreground">
            {signal.symbol}
          </span>
          <SideChip side={isBuy ? "BUY" : "SELL"} />
          <Tag title={signal.ema_gap_pct != null ? `EMA separation ${signal.ema_gap_pct}%` : undefined}>
            {strategyLabel(signal.strategy)}
          </Tag>
          {signal.quality && <GradeChip grade={signal.quality} reason={signal.quality_reason} />}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {onToggleMonitor && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onToggleMonitor(signal);
              }}
              aria-pressed={monitored}
              aria-label={monitored ? `Stop watching ${signal.symbol}` : `Watch ${signal.symbol}`}
              title={monitored ? "Stop watching" : "Watch"}
              className={cn(
                "flex size-7 items-center justify-center rounded-md transition-colors ease-soft",
                monitored
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground/60 hover:bg-accent hover:text-foreground"
              )}
            >
              {monitored ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
            </button>
          )}
          <Maximize2
            aria-hidden="true"
            className="size-3.5 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100"
          />
        </div>
      </div>

      <div className="relative -mx-1 overflow-hidden rounded-lg">
        <TradingChart
          symbol={signal.symbol}
          interval={interval}
          limit={300}
          visibleBars={90}
          height={chartHeight}
          marker={marker}
          revealSignal
          compactLegend
          indicators={cardIndicators}
          onLastClose={setLastClose}
        />
        {/* The chart swallows pointer events, so this layer is what actually
            opens the fullscreen view from a preview. */}
        <button
          type="button"
          onClick={() => onOpen(signal)}
          aria-label={`Open ${signal.symbol} chart`}
          className="absolute inset-0 z-20 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        />
      </div>

      <dl className="grid grid-cols-4 gap-x-3 text-[13px]">
        <div className="min-w-0">
          <dt className="label truncate">Entry</dt>
          <dd className="mt-0.5 truncate font-mono text-foreground">{formatPrice(signal.price)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="label truncate">Now</dt>
          <dd className={cn("mt-0.5 truncate font-mono", pnlClass(pnlPct))}>
            {lastClose != null ? formatPrice(lastClose) : "—"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="label truncate">Move</dt>
          <dd className={cn("mt-0.5 truncate font-mono", pnlClass(pnlPct))}>
            {pnlPct != null ? `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%` : "—"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="label truncate">ATR</dt>
          <dd className="mt-0.5 truncate font-mono text-muted-foreground">{signal.atr_pct.toFixed(2)}%</dd>
        </div>
      </dl>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          {signal.source === "both" ? (
            <Layers className="size-3.5 shrink-0 opacity-70" />
          ) : signal.source === "marketcap" ? (
            <TrendingUp className="size-3.5 shrink-0 opacity-70" />
          ) : (
            <TrendingDown className="size-3.5 shrink-0 opacity-70" />
          )}
          <span className="truncate">
            {signal.source} · {interval.toUpperCase()}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <Clock className="size-3.5 opacity-70" />
          {formatTimestamp(signal.detected_at)}
        </span>
      </div>
    </div>
  );
}
