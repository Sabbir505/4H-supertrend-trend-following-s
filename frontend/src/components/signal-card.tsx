"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Eye,
  EyeOff,
  Layers,
  Maximize2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TradingChart } from "@/components/trading-chart";
import { prefetchCandles } from "@/lib/candles";
import type { Signal } from "@/lib/api";
import { useIndicators } from "@/lib/indicators";
import { cn, formatPrice, formatTimestamp } from "@/lib/utils";

/** Short label for the signal's source strategy — the feed now carries two:
 *  the Supertrend trend-ride engine and the (signal-only) EMA cross scan. */
function strategyLabel(strategy?: string | null): string {
  if (strategy?.startsWith("ema_cross_")) {
    const parts = strategy.split("_");
    return `EMA ${parts[2]}/${parts[3]}`;
  }
  return "ST";
}

const QUALITY_STYLES: Record<string, string> = {
  A: "border-emerald-500/30 text-emerald-400 bg-emerald-500/5",
  B: "border-sky-500/30 text-sky-400 bg-sky-500/5",
  C: "border-amber-500/30 text-amber-400 bg-amber-500/5",
  D: "border-red-500/30 text-red-400 bg-red-500/5",
};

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
  chartHeight = 280,
}: SignalCardProps) {
  const [lastClose, setLastClose] = useState<number | null>(null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const { indicators } = useIndicators();

  // A preview pane is too short for oscillator strips — overlays only.
  const cardIndicators = indicators.filter((i) => !i.pane);

  const isBuy = signal.direction === "BUY";
  const interval = signal.interval || "4h";

  const pnlPct =
    lastClose == null
      ? null
      : ((lastClose - signal.price) / signal.price) * 100 * (isBuy ? 1 : -1);

  const marker = (() => {
    const t = new Date(signal.detected_at).getTime();
    if (Number.isNaN(t)) return null;
    return { t: Math.floor(t / 1000), p: signal.price, label: "SIGNAL" };
  })();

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
      className="group glass glass-hover rounded-2xl p-3 flex flex-col gap-2 cursor-pointer overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-bold text-foreground">
            {signal.symbol}
          </span>
          <Badge
            variant="outline"
            className={cn(
              "text-[9px] font-bold",
              isBuy
                ? "border-emerald-500/30 text-emerald-400 bg-emerald-500/5"
                : "border-red-500/30 text-red-400 bg-red-500/5"
            )}
          >
            {isBuy ? (
              <ArrowUpRight className="w-2.5 h-2.5" />
            ) : (
              <ArrowDownRight className="w-2.5 h-2.5" />
            )}
            {signal.direction}
          </Badge>
          <Badge
            variant="outline"
            className={cn(
              "text-[9px] font-bold",
              signal.strategy?.startsWith("ema_cross_")
                ? "border-violet-500/30 text-violet-300 bg-violet-500/5"
                : "border-white/10 text-muted-foreground"
            )}
            title={
              signal.ema_gap_pct != null
                ? `EMA separation ${signal.ema_gap_pct}%`
                : undefined
            }
          >
            {strategyLabel(signal.strategy)}
          </Badge>
          {signal.quality && (
            <Badge
              variant="outline"
              className={cn(
                "text-[9px] font-bold",
                QUALITY_STYLES[signal.quality] ??
                  "border-white/10 text-muted-foreground"
              )}
              title={signal.quality_reason ?? undefined}
            >
              {signal.quality}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1">
          {onToggleMonitor && (
            <button
              onClick={(event) => {
                event.stopPropagation();
                onToggleMonitor(signal);
              }}
              title={monitored ? "Unmonitor" : "Monitor"}
              aria-label={monitored ? "Unmonitor" : "Monitor"}
              className={cn(
                "rounded-md p-1.5 transition-colors",
                monitored
                  ? "text-[#d9a441] bg-[#d9a441]/10"
                  : "text-muted-foreground/40 hover:text-foreground hover:bg-white/5"
              )}
            >
              {monitored ? (
                <Eye className="w-3.5 h-3.5" />
              ) : (
                <EyeOff className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <Maximize2 className="w-3.5 h-3.5 text-muted-foreground/30 transition-colors group-hover:text-[#d9a441]" />
        </div>
      </div>

      {/* Chart */}
      <div className="relative -mx-1 overflow-hidden rounded-xl">
        <TradingChart
          symbol={signal.symbol}
          interval={interval}
          limit={300}
          visibleBars={90}
          height={chartHeight}
          entry={signal.price}
          stop={signal.initial_stop ?? signal.sl ?? null}
          marker={marker}
          indicators={cardIndicators}
          onLastClose={setLastClose}
        />
        {/* The chart swallows pointer events, so this layer is what actually
            opens the fullscreen view from a preview. */}
        <button
          type="button"
          onClick={() => onOpen(signal)}
          aria-label={`Open ${signal.symbol} chart`}
          className="absolute inset-0 z-20 cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#d9a441]/60"
        />
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 gap-x-2 gap-y-1 font-mono text-[10px]">
        <div>
          <p className="eyebrow">Entry</p>
          <p className="text-foreground/90">{formatPrice(signal.price)}</p>
        </div>
        <div>
          <p className="eyebrow">Now</p>
          <p
            className={cn(
              pnlPct == null
                ? "text-foreground/90"
                : pnlPct >= 0
                  ? "text-emerald-400"
                  : "text-red-400"
            )}
          >
            {lastClose != null ? formatPrice(lastClose) : "—"}
          </p>
        </div>
        <div>
          <p className="eyebrow">P/L</p>
          <p
            className={cn(
              pnlPct == null
                ? "text-muted-foreground"
                : pnlPct >= 0
                  ? "text-emerald-400"
                  : "text-red-400"
            )}
          >
            {pnlPct == null
              ? "—"
              : `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%`}
          </p>
        </div>
        <div>
          <p className="eyebrow">ATR</p>
          <p className="text-muted-foreground">{signal.atr_pct.toFixed(2)}%</p>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between border-t border-border pt-2 text-[10px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          {signal.source === "both" ? (
            <Layers className="w-3 h-3 opacity-60" />
          ) : signal.source === "marketcap" ? (
            <TrendingUp className="w-3 h-3 opacity-60" />
          ) : (
            <TrendingDown className="w-3 h-3 opacity-60" />
          )}
          {signal.source} · {interval.toUpperCase()}
        </span>
        <span className="flex items-center gap-1.5">
          <Clock className="w-3 h-3 opacity-60" />
          {formatTimestamp(signal.detected_at)}
        </span>
      </div>
    </div>
  );
}
