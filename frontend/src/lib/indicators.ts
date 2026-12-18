"use client";

import { useCallback, useSyncExternalStore } from "react";

// ─── Math ────────────────────────────────────────────────────────────────────

/** Exponential moving average. Nulls until the first full window closes. */
export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;

  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Simple moving average. */
export function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Wilder's RSI. Nulls until the first window closes. */
export function rsi(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length <= period) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = values[i] - values[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }

  let avgGain = gain / period;
  let avgLoss = loss / period;
  const push = (i: number) => {
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  };
  push(period);

  for (let i = period + 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    const g = delta > 0 ? delta : 0;
    const l = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    push(i);
  }
  return out;
}

/** Population standard deviation over a rolling window, aligned to `sma`. */
function rollingStd(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    sumSq += values[i] * values[i];
    if (i >= period) {
      const dropped = values[i - period];
      sum -= dropped;
      sumSq -= dropped * dropped;
    }
    if (i >= period - 1) {
      const mean = sum / period;
      const variance = Math.max(0, sumSq / period - mean * mean);
      out[i] = Math.sqrt(variance);
    }
  }
  return out;
}

/** Bollinger Bands: mid is an SMA, bands sit `mult` standard deviations away. */
export function bollinger(
  values: number[],
  period = 20,
  mult = 2
): { upper: (number | null)[]; mid: (number | null)[]; lower: (number | null)[] } {
  const mid = sma(values, period);
  const std = rollingStd(values, period);
  const upper: (number | null)[] = new Array(values.length).fill(null);
  const lower: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i++) {
    if (mid[i] == null || std[i] == null) continue;
    upper[i] = mid[i]! + mult * std[i]!;
    lower[i] = mid[i]! - mult * std[i]!;
  }
  return { upper, mid, lower };
}

/** EMA over a series that may start with nulls (e.g. the MACD line). */
function emaSparse(values: (number | null)[], period: number): (number | null)[] {
  const compact: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v != null) {
      compact.push(v);
      index.push(i);
    }
  }
  const smoothed = ema(compact, period);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < index.length; i++) out[index[i]] = smoothed[i];
  return out;
}

/** MACD (12/26/9): line, signal, histogram. Nulls until the signal warms up. */
export function macd(
  values: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9
): { macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[] } {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const line: (number | null)[] = values.map((_, i) =>
    fastEma[i] == null || slowEma[i] == null ? null : fastEma[i]! - slowEma[i]!
  );
  const signal = emaSparse(line, signalPeriod);
  const hist: (number | null)[] = values.map((_, i) =>
    line[i] == null || signal[i] == null ? null : line[i]! - signal[i]!
  );
  return { macd: line, signal, hist };
}

/** Wilder's smoothing (RMA) — the ATR average. */
function rma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;

  for (let i = period; i < values.length; i++) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** True Range series — needs the full bars, not just closes. */
export function trueRange(
  bars: Array<{ high: number; low: number; close: number }>
): number[] {
  const out: number[] = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    const hl = bars[i].high - bars[i].low;
    if (i === 0) {
      out[i] = hl;
      continue;
    }
    const prevClose = bars[i - 1].close;
    out[i] = Math.max(hl, Math.abs(bars[i].high - prevClose), Math.abs(bars[i].low - prevClose));
  }
  return out;
}

/** Average True Range (Wilder). Nulls until the first window closes. */
export function atr(
  bars: Array<{ high: number; low: number; close: number }>,
  period = 14
): (number | null)[] {
  if (period <= 0 || bars.length < period) {
    return new Array(bars.length).fill(null);
  }
  return rma(trueRange(bars), period);
}

/**
 * Supertrend (ATR period, multiplier) — mirrors the strategy's
 * `scanner.compute_supertrend` exactly: pandas-style ewm ATR (seeded on the
 * first bar, alpha = 1/period), the previous-close band clamp and the same
 * flip state machine, so the 4H line matches the levels the bot trades.
 * direction: 1 = bullish (line below price), -1 = bearish (line above).
 */
export function supertrend(
  bars: Array<{ high: number; low: number; close: number }>,
  period = 10,
  multiplier = 3.5
): { line: (number | null)[]; direction: (number | null)[] } {
  const n = bars.length;
  const line: (number | null)[] = new Array(n).fill(null);
  const direction: (number | null)[] = new Array(n).fill(null);
  if (period <= 0 || n === 0) return { line, direction };

  // ATR as TR.ewm(com=period-1, adjust=False) — scanner.compute_atr.
  const tr = trueRange(bars);
  const atrVals: number[] = new Array(n);
  const alpha = 1 / period;
  atrVals[0] = tr[0];
  for (let i = 1; i < n; i++) {
    atrVals[i] = alpha * tr[i] + (1 - alpha) * atrVals[i - 1];
  }

  const basicUpper: number[] = new Array(n);
  const basicLower: number[] = new Array(n);
  const finalUpper: number[] = new Array(n);
  const finalLower: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const hl2 = (bars[i].high + bars[i].low) / 2;
    basicUpper[i] = hl2 + multiplier * atrVals[i];
    basicLower[i] = hl2 - multiplier * atrVals[i];
    finalUpper[i] = basicUpper[i];
    finalLower[i] = basicLower[i];
  }
  for (let i = 1; i < n; i++) {
    const prevClose = bars[i - 1].close;
    if (basicUpper[i] <= finalLower[i - 1] || prevClose > finalUpper[i - 1]) {
      finalUpper[i] = basicUpper[i];
    } else {
      finalUpper[i] =
        basicUpper[i] < finalUpper[i - 1] ? basicUpper[i] : finalUpper[i - 1];
    }
    if (basicLower[i] >= finalUpper[i - 1] || prevClose < finalLower[i - 1]) {
      finalLower[i] = basicLower[i];
    } else {
      finalLower[i] =
        basicLower[i] > finalLower[i - 1] ? basicLower[i] : finalLower[i - 1];
    }
  }

  let dir: 1 | -1 = bars[0].close >= finalUpper[0] ? 1 : -1;
  let st = dir === 1 ? finalLower[0] : finalUpper[0];
  line[0] = st;
  direction[0] = dir;
  for (let i = 1; i < n; i++) {
    const close = bars[i].close;
    if (dir === 1 && close < st) {
      dir = -1;
      st = finalUpper[i];
    } else if (dir === -1 && close > st) {
      dir = 1;
      st = finalLower[i];
    } else {
      st = dir === -1 ? finalUpper[i] : finalLower[i];
    }
    line[i] = st;
    direction[i] = dir;
  }
  return { line, direction };
}

/**
 * Stochastic (14, 3, 3): %K smoothed over `kSmooth`, %D an SMA of %K over
 * `dPeriod`. Returns both aligned to the input bars.
 */
export function stochastic(
  bars: Array<{ high: number; low: number; close: number }>,
  kPeriod = 14,
  kSmooth = 3,
  dPeriod = 3
): { k: (number | null)[]; d: (number | null)[] } {
  const n = bars.length;
  const raw: (number | null)[] = new Array(n).fill(null);
  if (kPeriod > 0 && n >= kPeriod) {
    for (let i = kPeriod - 1; i < n; i++) {
      let hh = -Infinity;
      let ll = Infinity;
      for (let j = i - kPeriod + 1; j <= i; j++) {
        if (bars[j].high > hh) hh = bars[j].high;
        if (bars[j].low < ll) ll = bars[j].low;
      }
      raw[i] = hh === ll ? 50 : ((bars[i].close - ll) / (hh - ll)) * 100;
    }
  }
  const k = smaSparseNull(raw, kSmooth);
  const d = smaSparseNull(k, dPeriod);
  return { k, d };
}

/** SMA over a series that may start with nulls. */
function smaSparseNull(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0) return values.slice();
  let start = 0;
  while (start < values.length && values[start] == null) start++;
  let sum = 0;
  let count = 0;
  for (let i = start; i < values.length; i++) {
    sum += values[i] as number;
    count += 1;
    if (count > period) {
      sum -= values[i - period] as number;
      count -= 1;
    }
    if (count === period) out[i] = sum / period;
  }
  return out;
}

/** Linearly weighted moving average — recent bars weigh more. */
export function wma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  const denom = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - period + 1 + j] * (j + 1);
    out[i] = sum / denom;
  }
  return out;
}

export interface VolumeBar {
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Volume Weighted Average Price, cumulative over the loaded window. */
export function vwap(bars: VolumeBar[]): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const typical = (bars[i].high + bars[i].low + bars[i].close) / 3;
    pv += typical * bars[i].volume;
    vol += bars[i].volume;
    out[i] = vol > 0 ? pv / vol : null;
  }
  return out;
}

/** On-Balance Volume, cumulative over the loaded window. */
export function obv(bars: VolumeBar[]): number[] {
  const out: number[] = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const delta = bars[i].close > bars[i - 1].close
      ? bars[i].volume
      : bars[i].close < bars[i - 1].close
        ? -bars[i].volume
        : 0;
    out[i] = out[i - 1] + delta;
  }
  return out;
}

/** Money Flow Index (Wilder-style volume RSI). Nulls until warm-up ends. */
export function mfi(bars: VolumeBar[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (period <= 0 || bars.length <= period) return out;

  const flow = (i: number) => {
    const typical = (bars[i].high + bars[i].low + bars[i].close) / 3;
    return typical * bars[i].volume;
  };

  let pos = 0;
  let neg = 0;
  for (let i = 1; i <= period; i++) {
    if (bars[i].close > bars[i - 1].close) pos += flow(i);
    else if (bars[i].close < bars[i - 1].close) neg += flow(i);
  }
  const push = (i: number) => {
    out[i] = neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
  };
  push(period);

  for (let i = period + 1; i < bars.length; i++) {
    if (bars[i].close > bars[i - 1].close) {
      pos += flow(i);
      if (bars[i - period].close > bars[i - period - 1].close) {
        pos -= flow(i - period);
      } else if (bars[i - period].close < bars[i - period - 1].close) {
        neg -= flow(i - period);
      }
    } else if (bars[i].close < bars[i - 1].close) {
      neg += flow(i);
      if (bars[i - period].close > bars[i - period - 1].close) {
        pos -= flow(i - period);
      } else if (bars[i - period].close < bars[i - period - 1].close) {
        neg -= flow(i - period);
      }
    }
    push(i);
  }
  return out;
}

// ─── Configuration ───────────────────────────────────────────────────────────

export type IndicatorKind =
  | "ema"
  | "sma"
  | "wma"
  | "bb"
  | "vwap"
  | "rsi"
  | "stoch"
  | "atr"
  | "mfi"
  | "obv"
  | "macd"
  | "supertrend"
  | "volume";

export interface IndicatorConfig {
  id: string;
  kind: IndicatorKind;
  /** Lookback for ema/sma/bb/rsi/supertrend. Ignored by volume/macd. */
  period: number;
  color: string;
  /** Supertrend ATR multiplier (ignored by other kinds). Default 3.5. */
  multiplier?: number;
  /** RSI/MACD render in their own pane; everything else overlays the price pane. */
  pane?: boolean;
}

export const INDICATOR_PALETTE = [
  "#7dd3fc",
  "#c084fc",
  "#fbbf24",
  "#34d399",
  "#f472b6",
  "#fb923c",
  "#60a5fa",
  "#a3e635",
];

const SUPERTREND_DEFAULT: IndicatorConfig = {
  id: "supertrend-10",
  kind: "supertrend",
  period: 10,
  multiplier: 3.5,
  color: "#34d399",
};

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
  { id: "ema-22", kind: "ema", period: 22, color: "#7dd3fc" },
  { id: "ema-200", kind: "ema", period: 200, color: "#c084fc" },
  SUPERTREND_DEFAULT,
  { id: "volume", kind: "volume", period: 0, color: "#8f887a" },
  { id: "rsi-14", kind: "rsi", period: 14, color: "#38bdf8", pane: true },
];

function formatMultiplier(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

export function indicatorLabel(ind: IndicatorConfig): string {
  if (ind.kind === "volume") return "Volume";
  if (ind.kind === "bb") return `BB ${ind.period}, 2`;
  if (ind.kind === "macd") return "MACD 12, 26, 9";
  if (ind.kind === "stoch") return `Stoch ${ind.period}, 3, 3`;
  if (ind.kind === "atr") return `ATR ${ind.period}`;
  if (ind.kind === "mfi") return `MFI ${ind.period}`;
  if (ind.kind === "vwap") return "VWAP";
  if (ind.kind === "obv") return "OBV";
  if (ind.kind === "supertrend")
    return `Supertrend ${ind.period}, ${formatMultiplier(ind.multiplier ?? 3.5)}`;
  return `${ind.kind.toUpperCase()} ${ind.period}`;
}

export function newIndicator(kind: IndicatorKind, existing: IndicatorConfig[]): IndicatorConfig {
  const used = new Set(existing.map((i) => i.color));
  const color =
    INDICATOR_PALETTE.find((c) => !used.has(c)) ??
    INDICATOR_PALETTE[existing.length % INDICATOR_PALETTE.length];

  if (kind === "volume") {
    return { id: `volume-${Date.now().toString(36)}`, kind, period: 0, color };
  }
  if (kind === "supertrend") {
    return {
      id: `supertrend-${Date.now().toString(36)}`,
      kind,
      period: 10,
      multiplier: 3.5,
      color,
    };
  }
  if (kind === "macd") {
    return { id: `macd-${Date.now().toString(36)}`, kind, period: 0, color, pane: true };
  }
  if (kind === "stoch" || kind === "atr" || kind === "mfi") {
    return { id: `${kind}-${Date.now().toString(36)}`, kind, period: 14, color, pane: true };
  }
  if (kind === "obv" || kind === "vwap") {
    return { id: `${kind}-${Date.now().toString(36)}`, kind, period: 0, color, pane: kind === "obv" };
  }
  const period = kind === "rsi" ? 14 : kind === "bb" ? 20 : 50;
  return {
    id: `${kind}-${period}-${Date.now().toString(36)}`,
    kind,
    period,
    color,
    pane: kind === "rsi",
  };
}

// ─── Store ───────────────────────────────────────────────────────────────────
// Global, not per-symbol: a trader picks their indicator set once and expects
// every chart to honour it.

const STORAGE_KEY = "tradeedge.indicators.v2";
const LEGACY_STORAGE_KEY = "tradeedge.indicators.v1";
const listeners = new Set<() => void>();
let snapshot: IndicatorConfig[] | null = null;
let snapshotRaw: string | null = null;

function isConfig(value: unknown): value is IndicatorConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<IndicatorConfig>;
  return (
    typeof c.id === "string" &&
    (c.kind === "ema" ||
      c.kind === "sma" ||
      c.kind === "wma" ||
      c.kind === "bb" ||
      c.kind === "vwap" ||
      c.kind === "rsi" ||
      c.kind === "stoch" ||
      c.kind === "atr" ||
      c.kind === "mfi" ||
      c.kind === "obv" ||
      c.kind === "macd" ||
      c.kind === "supertrend" ||
      c.kind === "volume") &&
    typeof c.period === "number" &&
    typeof c.color === "string" &&
    (c.multiplier === undefined || typeof c.multiplier === "number")
  );
}

function emit() {
  listeners.forEach((fn) => fn());
}

function read(): IndicatorConfig[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw == null) {
      // One-time v1 → v2 migration: keep the trader's set and append the
      // Supertrend the strategy follows if it is not already there.
      const legacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacy) {
        const value = JSON.parse(legacy);
        if (Array.isArray(value)) {
          const migrated = value.filter(isConfig);
          if (!migrated.some((c) => c.kind === "supertrend")) {
            migrated.push({ ...SUPERTREND_DEFAULT });
          }
          raw = JSON.stringify(migrated);
          try {
            window.localStorage.setItem(STORAGE_KEY, raw);
          } catch {
            // Keep the migrated set in memory for this session.
          }
        }
      }
    }
  } catch {
    // Storage disabled — defaults still render.
  }
  if (snapshot && raw === snapshotRaw) return snapshot;

  let parsed: IndicatorConfig[] = DEFAULT_INDICATORS;
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) parsed = value.filter(isConfig);
    } catch {
      parsed = DEFAULT_INDICATORS;
    }
  }
  snapshot = parsed;
  snapshotRaw = raw;
  return parsed;
}

function readServer(): IndicatorConfig[] {
  return DEFAULT_INDICATORS;
}

function write(next: IndicatorConfig[]) {
  const raw = JSON.stringify(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Quota — keep the in-memory snapshot so the session still works.
  }
  snapshot = next;
  snapshotRaw = raw;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  function onStorage(event: StorageEvent) {
    if (
      event.key !== null &&
      event.key !== STORAGE_KEY &&
      event.key !== LEGACY_STORAGE_KEY
    ) {
      return;
    }
    snapshot = null;
    snapshotRaw = null;
    listener();
  }
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useIndicators() {
  const indicators = useSyncExternalStore(subscribe, read, readServer);

  const add = useCallback(
    (ind: IndicatorConfig) => write([...read(), ind]),
    []
  );
  const remove = useCallback(
    (id: string) => write(read().filter((i) => i.id !== id)),
    []
  );
  const update = useCallback(
    (id: string, patch: Partial<IndicatorConfig>) =>
      write(read().map((i) => (i.id === id ? { ...i, ...patch } : i))),
    []
  );
  const reset = useCallback(() => write(DEFAULT_INDICATORS), []);

  return { indicators, add, remove, update, reset };
}
