import { useMemo } from "react";
import type { Signal } from "@/lib/api";

/** The three levels of a signal's trade box on the chart. */
export interface SignalLevels {
  entry: number;
  stop: number;
  target: number;
}

/**
 * A signal's trade box as the chart draws it: its levels plus the moment it
 * fired.
 */
export interface ChartMarker {
  /** Signal time, epoch seconds. */
  t: number;
  side: "long" | "short";
  /** Entry price. */
  p: number;
  /** Stop-loss level. */
  stop: number;
  /** Take-profit level. */
  target: number;
}

type LevelSource = Pick<
  Signal,
  "price" | "direction" | "initial_stop" | "sl" | "tp"
>;

/**
 * The levels a signal opens with: its own stop and target when they sit on
 * the right side of the entry, else the chart's position-tool defaults — a
 * stop 1% away and a target at 2R.
 */
export function signalLevels(signal: LevelSource): SignalLevels {
  const entry = signal.price;
  // Longs risk below the entry and profit above it; shorts the other way.
  const dir = signal.direction === "SELL" ? -1 : 1;
  const usable = (
    level: number | null | undefined,
    sign: number
  ): level is number =>
    level != null && Number.isFinite(level) && (level - entry) * sign > 0;

  const stop = [signal.initial_stop, signal.sl].find((level) =>
    usable(level, -dir)
  );
  const risk =
    stop != null ? Math.abs(entry - stop) : Math.abs(entry) * 0.01 || 0.01;
  return {
    entry,
    stop: stop ?? entry - dir * risk,
    target: usable(signal.tp, dir)
      ? signal.tp
      : entry + dir * risk * 2,
  };
}

/** Trade-box marker for a signal at these levels; null if its time is unreadable. */
export function signalMarker(
  direction: Signal["direction"],
  detectedAt: string,
  levels: SignalLevels
): ChartMarker | null {
  const t = new Date(detectedAt).getTime();
  if (Number.isNaN(t)) return null;
  return {
    t: Math.floor(t / 1000),
    side: direction === "SELL" ? "short" : "long",
    p: levels.entry,
    stop: levels.stop,
    target: levels.target,
  };
}

/** The signal's trade box, memoised for the chart's `marker` prop. */
export function useSignalMarker(signal: Signal): ChartMarker | null {
  const { price, direction, initial_stop, sl, tp, detected_at } = signal;
  return useMemo(
    () => signalMarker(direction, detected_at, signalLevels({ price, direction, initial_stop, sl, tp })),
    [price, direction, initial_stop, sl, tp, detected_at]
  );
}
