"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react";
import type {
  IChartApi,
  IPriceLine,
  ISeriesApi,
  Logical,
  SeriesType,
  UTCTimestamp,
} from "lightweight-charts";
import { bustCandles, fetchCandles } from "@/lib/candles";
import {
  defaultFibLevels,
  useDrawings,
  type Drawing,
  type DrawingPoint,
  type DrawingType,
  type FibLevel,
  type StrokeStyle,
} from "@/lib/drawings";
import { IconEye, IconEyeOff } from "@/components/chart-icons";
import {
  atr as atrCalc,
  bollinger,
  ema,
  indicatorLabel,
  macd as macdCalc,
  mfi as mfiCalc,
  obv as obvCalc,
  rsi,
  sma,
  stochastic,
  supertrend as supertrendCalc,
  vwap as vwapCalc,
  wma as wmaCalc,
  type IndicatorConfig,
} from "@/lib/indicators";
import type { PriceAlert } from "@/lib/alerts";
import { API_BASE_URL, apiHeaders } from "@/lib/api";
import type { ChartMarker, SignalLevels } from "@/lib/signal-levels";
import { cn, formatCompact, formatPrice, priceDecimals } from "@/lib/utils";

/** Nulls are gaps, not zeros — the line series skips them. */
function linePoints(bars: Array<{ time: number }>, values: (number | null)[]) {
  const out: { time: UTCTimestamp; value: number }[] = [];
  for (let i = 0; i < bars.length; i++) {
    const value = values[i];
    if (value == null) continue;
    out.push({ time: bars[i].time as UTCTimestamp, value });
  }
  return out;
}

/** Last non-null entry of a series, or null when it never has one. */
function lastValue(values: readonly (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const value = values[i];
    if (value != null) return value;
  }
  return null;
}

export type DrawingTool = "cursor" | DrawingType | "alert" | "measure";

/** Display style of the price series, in the spirit of TradingView's toolbar. */
export type ChartType = "candles" | "heikin" | "hollow" | "bars" | "line" | "area";

/** Price scale mode — TradingView's auto / log / % switches. */
export type PriceScaleMode = "normal" | "log" | "percent";

export interface CrosshairReading {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartHandle {
  removeDrawing: (id: string) => void;
  updateDrawing: (id: string, patch: Partial<Omit<Drawing, "id">>) => void;
  duplicateDrawing: (id: string) => void;
  clearDrawings: () => void;
  undo: () => void;
  redo: () => void;
  /** Download the current chart as a PNG snapshot. */
  exportImage: () => void;
  /** Zoom the time scale around its centre; >1 zooms in, <1 out. */
  zoom: (factor: number) => void;
  /** Reset pan/zoom to the default view. */
  resetView: () => void;
  /** Replay mode: enter, step ±n bars, seek to a bar index, exit. */
  replayEnter: () => void;
  replayStep: (delta: number) => void;
  replaySeek: (index: number) => void;
  replayExit: () => void;
}

interface TradingChartProps {
  symbol: string;
  interval?: string;
  /** Candle count requested from the backend. */
  limit?: number;
  /** Skip the shared request queue — the focused chart renders first. */
  priority?: boolean;
  /** How many of the newest bars stay in view. */
  visibleBars?: number;
  /** Chart height in px, or "full" to fill the parent. */
  height?: number | "full";
  /** The signal's trade box, drawn from the candle that fired it. */
  marker?: ChartMarker | null;
  /**
   * Open on the signal's candle when it would otherwise sit outside the
   * default view. Meant for previews of a signal; a live monitor keeps the
   * newest bars in view instead.
   */
  revealSignal?: boolean;
  /**
   * Show only the symbol and the bar's OHLC, without the per-indicator lines.
   * Meant for small previews, where the full readout would cover the chart.
   */
  compactLegend?: boolean;
  /**
   * An alert line was dragged to a new price. Providing it makes the alert
   * lines draggable; without it they only render.
   */
  onAlertChange?: (id: string, price: number) => void;
  /** Indicators to render. Empty means candles only. */
  indicators?: IndicatorConfig[];
  /** How the price series is drawn. */
  chartType?: ChartType;
  /** Price scale mode, like TradingView's auto/log/% switches. */
  priceScaleMode?: PriceScaleMode;
  /** Indicator config ids hidden via their legend eye toggles. */
  hiddenIndicatorIds?: string[];
  /** An indicator legend eye was toggled. */
  onToggleIndicator?: (id: string) => void;
  /** Snap drawing anchors to the nearest OHLC value of the touched bar. */
  magnet?: boolean;
  /** Temporarily hide all saved drawings (the eye toggle). */
  hideDrawings?: boolean;
  /** Show the background grid lines. */
  gridVisible?: boolean;
  /** Price levels for this symbol, drawn as alert lines. */
  alerts?: PriceAlert[];
  tool?: DrawingTool;
  /** Stroke colour used for new drawings. */
  color?: string;
  /** Stroke width used for new drawings. */
  lineWidth?: number;
  /** Stroke style used for new drawings. */
  lineStyle?: StrokeStyle;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  onDrawingsChange?: (drawings: Drawing[]) => void;
  /** Fires after a drawing commits, so the parent can drop back to pan mode. */
  onToolChange?: (tool: DrawingTool) => void;
  /** The alert tool was clicked at this price. */
  onAlertCreate?: (price: number) => void;
  onLastClose?: (price: number) => void;
  onCrosshair?: (reading: CrosshairReading | null) => void;
  /** Right-click on the chart with the pointer's price/time, if any. */
  onContextMenu?: (pos: { x: number; y: number; price: number | null }) => void;
  /** A drawing was double-clicked — parent opens its editor. */
  onEditDrawing?: (id: string) => void;
  /** Replay position changed (null = replay off). */
  onReplayState?: (state: { index: number; total: number } | null) => void;
  /** Controlled replay head — survives chart remounts when the parent holds it. */
  replayIndex?: number | null;
  /** Crosshair time broadcast from a sibling chart (multi-chart sync). */
  syncTime?: number | null;
  /** This chart's crosshair moved — report the time for cross-chart sync. */
  onCrosshairSync?: (time: number | null) => void;
  handleRef?: Ref<ChartHandle>;
  /** Wait until the chart scrolls into view before building it. */
  lazy?: boolean;
  className?: string;
}

const UP = "#34d399";
const DOWN = "#f87171";
const BRASS = "#d9a441";

/** Signal-box width as a share of the visible bars — the position tool's. */
const SIGNAL_BOX_BARS = 0.25;

/** Rough width of the right price scale, before it has been measured. */
const PRICE_SCALE_WIDTH = 72;

/**
 * Empty slots appended after the newest candle. Without them the time scale
 * ends at the last bar and there is nowhere to draw a projection — every
 * drawing would snap onto existing candles.
 */
const FUTURE_BARS = 60;

const INTERVAL_SECONDS: Record<string, number> = {
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "6h": 21600,
  "8h": 28800,
  "12h": 43200,
  "1d": 86400,
  "1w": 604800,
};

interface OhlcBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Heikin-Ashi transform of an OHLC series. */
function heikinAshi(bars: OhlcBar[]): OhlcBar[] {
  const out: OhlcBar[] = [];
  let prevOpen = 0;
  let prevClose = 0;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = i === 0 ? (bar.open + bar.close) / 2 : (prevOpen + prevClose) / 2;
    prevOpen = open;
    prevClose = close;
    out.push({
      time: bar.time,
      open,
      close,
      high: Math.max(bar.high, open, close),
      low: Math.min(bar.low, open, close),
    });
  }
  return out;
}

/** One legend row for an indicator, aligned with the rendered bars. */
interface LegendSeries {
  id: string;
  label: string;
  color: string;
  /** Value arrays; multiple render joined with " / " (MACD line, signal, hist). */
  values: (number | null)[][];
}

interface LegendData {
  bars: OhlcBar[];
  entries: LegendSeries[];
}

/** Height an axis value pill takes; two pills closer than this overlap. */
const AXIS_LABEL_GAP = 18;

interface ChartTheme {
  text: string;
  axis: string;
  grid: string;
  /** Card surface — handle fills and chips stay readable on both themes. */
  surface: string;
  profit: string;
  loss: string;
}

/**
 * Axis text, rules and grid take their colours from the active theme so the
 * chart reads on both the ink and the paper ledger.
 */
function chartTheme(): ChartTheme {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    text: token("--muted-foreground", "#9a9383"),
    axis: token("--border", "rgba(236,231,219,0.12)"),
    grid: token("--muted", "rgba(236,231,219,0.05)"),
    surface: token("--card", "#13110c"),
    profit: token("--profit", UP),
    loss: token("--loss", DOWN),
  };
}

const FALLBACK_THEME: ChartTheme = {
  text: "#9a9383",
  axis: "rgba(236,231,219,0.12)",
  grid: "rgba(236,231,219,0.05)",
  surface: "#13110c",
  profit: UP,
  loss: DOWN,
};

interface PendingShape {
  type: DrawingType;
  start: DrawingPoint;
  current: DrawingPoint;
  startPx: { x: number; y: number };
  currentPx: { x: number; y: number };
}

interface SupertrendDraw {
  id: string;
  color: string;
  times: number[];
  line: (number | null)[];
  direction: (number | null)[];
}

interface OverlayParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  drawings: Drawing[];
  selectedId: string | null;
  /** Annotation under the pointer in pan mode (dimmed grips). */
  hoverId: string | null;
  /** Pointer is over the signal's trade box — its numbers show only then. */
  signalHover?: boolean;
  theme: ChartTheme;
  marker: ChartMarker | null;
  /** Width of the signal box, in bars. */
  boxBars: number;
  pending: PendingShape | null;
  brush: DrawingPoint[] | null;
  alerts: PriceAlert[];
  drag: { id: string; points: DrawingPoint[] } | null;
  /** Live measure-tool readout, before or after release. */
  measure: { start: DrawingPoint; current: DrawingPoint } | null;
  /** Eye toggle — render nothing from the drawing store. */
  hideDrawings: boolean;
  /** Ascending bar times for the series currently on screen. */
  barTimes?: readonly number[];
  /** Supertrend lines drawn on the canvas (per-run colour, no gap bridges). */
  supertrends: SupertrendDraw[];
  /** Indicator ids hidden via their legend eye toggles. */
  hiddenIndicatorIds: Set<string>;
}

/** A price alert mid-drag: the level it left, and its live one. */
interface AlertDrag {
  id: string;
  /** Price under the pointer when it was grabbed. */
  start: number;
  /** Pointer y at grab time, to tell a drag from a trembling click. */
  startY: number;
  price: number;
  moved: boolean;
  prevCursor: string;
}

/**
 * Pixel x for an epoch-second anchor.
 *
 * `timeToCoordinate` only resolves timestamps that are bars of the current
 * series, so a mark drawn on the 4H chart would silently vanish on 1D (where
 * 08:00 is not a bar). Interpolating over the neighbouring bars keeps every
 * timeframe anchored to the same wall-clock moment.
 */
function timeToX(
  chart: IChartApi,
  time: number,
  barTimes?: readonly number[]
): number | null {
  const direct = chart.timeScale().timeToCoordinate(time as UTCTimestamp);
  if (direct != null) return direct as number;
  if (!barTimes || barTimes.length === 0) return null;

  const first = barTimes[0];
  const lastIndex = barTimes.length - 1;
  const last = barTimes[lastIndex];
  if (time <= first || time >= last) {
    const edge = chart.timeScale().timeToCoordinate(
      (time <= first ? first : last) as UTCTimestamp
    );
    return edge == null ? null : (edge as number);
  }

  let lo = 0;
  let hi = lastIndex;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] <= time) lo = mid;
    else hi = mid;
  }
  const span = barTimes[hi] - barTimes[lo];
  const frac = span === 0 ? 0 : (time - barTimes[lo]) / span;
  // `logicalToCoordinate` only maps whole bar indexes — a fractional one comes
  // back as 0, parking the anchor at the left edge — so interpolate in pixels
  // between the two bars the moment falls in.
  const loX = chart.timeScale().logicalToCoordinate(lo as Logical);
  const hiX = chart.timeScale().logicalToCoordinate(hi as Logical);
  if (loX == null) return null;
  if (hiX == null) {
    return (loX as number) + frac * chart.timeScale().options().barSpacing;
  }
  return (loX as number) + frac * ((hiX as number) - (loX as number));
}

/** Index of the bar whose open is the latest one at or before `time`. */
function barIndexAt(barTimes: readonly number[], time: number): number {
  let lo = 0;
  let hi = barTimes.length - 1;
  if (time <= barTimes[0]) return 0;
  if (time >= barTimes[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] <= time) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Last timestamp a projection can anchor to — the end of the future whitespace
 * slots appended after the newest bar. Null when the series has no bars.
 */
function futureHorizon(barTimes: readonly number[] | undefined): number | null {
  if (!barTimes || barTimes.length === 0) return null;
  const last = barTimes[barTimes.length - 1];
  if (barTimes.length < 2) return last;
  const step = last - barTimes[barTimes.length - 2];
  return step > 0 ? last + step * FUTURE_BARS : last;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Hex colour (#rrggbb) at an alpha — for shape fills. */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

function monoFont(size: number, weight = 600): string {
  return `${weight} ${size}px ${MONO_FONT}`;
}

/** The ink or paper text colour with the stronger contrast on `bg`. */
function contrastText(bg: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(bg.trim());
  if (!m) return "#141310";
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * lin((n >> 16) & 255) +
    0.7152 * lin((n >> 8) & 255) +
    0.0722 * lin(n & 255);
  return luminance > 0.2 ? "#141310" : "#fffdf8";
}

interface ChipOptions {
  fg?: string;
  align?: "left" | "center";
  height?: number;
  fontSize?: number;
  /** Right edge to stay inside (usually the plot edge). */
  maxX?: number;
  alpha?: number;
}

/**
 * Rounded price/tool tag on the overlay canvas. Background comes from the
 * series colour, text picks whichever theme ink contrasts best.
 */
function drawChip(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  bg: string,
  opts: ChipOptions = {}
) {
  const fontSize = opts.fontSize ?? 11;
  const height = opts.height ?? 16;
  ctx.save();
  ctx.font = monoFont(fontSize);
  const w = ctx.measureText(text).width + 10;
  let bx = opts.align === "center" ? x - w / 2 : x;
  if (opts.maxX != null) bx = Math.min(bx, opts.maxX - w);
  bx = Math.max(2, bx);
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.fillStyle = bg;
  roundRect(ctx, bx, y - height / 2, w, height, 3.5);
  ctx.fill();
  ctx.fillStyle = opts.fg ?? contrastText(bg);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, bx + 5, y + 0.5);
  ctx.restore();
}

function drawLockGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  roundRect(ctx, x, y + 2, 7, 5, 1.2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 3.5, y + 2, 2.2, Math.PI, 0);
  ctx.stroke();
  ctx.restore();
}

/** Selection grips. Squares read as "edit me" better than dots. */
function drawHandles(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  color: string,
  theme: ChartTheme,
  ghost = false
) {
  const half = ghost ? 3 : 4;
  for (const pt of points) {
    ctx.save();
    ctx.globalAlpha = ghost ? 0.65 : 1;
    ctx.fillStyle = theme.surface;
    ctx.strokeStyle = color;
    ctx.lineWidth = ghost ? 1.25 : 1.6;
    ctx.beginPath();
    ctx.rect(pt.x - half, pt.y - half, half * 2, half * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawPolyline(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  color: string,
  width: number,
  dashed = false
) {
  if (points.length === 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (dashed) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
  ctx.restore();
}

/** Fib retracement levels between two anchors, TradingView style. */
interface FibOptions {
  color: string;
  selected: boolean;
  /** Plot width — needed when levels extend to the right edge. */
  width: number;
  theme: ChartTheme;
  /** Dimmed grips while hovering (not yet selected). */
  ghost?: boolean;
  levels?: FibLevel[];
  showFills?: boolean;
  extendRight?: boolean;
  fillOpacity?: number;
}

function drawFib(
  ctx: CanvasRenderingContext2D,
  a: DrawingPoint,
  b: DrawingPoint,
  toX: (t: number) => number | null,
  toY: (p: number) => number | null,
  opts: FibOptions
) {
  const { color, selected } = opts;
  const x1 = toX(a.t);
  const x2 = toX(b.t);
  if (x1 == null || x2 == null) return;
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const lineEnd = opts.extendRight ? opts.width : right;

  const ratios = (opts.levels ?? defaultFibLevels())
    .filter((lv) => lv.visible)
    .map((lv) => lv.ratio);
  const fillAlpha = opts.fillOpacity ?? 0.14;

  // Bands between consecutive visible levels, alternating a whisper of fill
  // like TV's — skipped entirely when fills are turned off.
  if (opts.showFills !== false) {
    for (let i = 0; i < ratios.length - 1; i++) {
      const yTop = toY(b.p + (a.p - b.p) * ratios[i]);
      const yBottom = toY(b.p + (a.p - b.p) * ratios[i + 1]);
      if (yTop == null || yBottom == null) continue;
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = fillAlpha * (i % 2 === 0 ? 1 : 0.45);
      ctx.fillRect(left, Math.min(yTop, yBottom), Math.max(0, lineEnd - left), Math.abs(yBottom - yTop));
      ctx.restore();
    }
  }

  for (const level of ratios) {
    const price = b.p + (a.p - b.p) * level;
    const y = toY(price);
    if (y == null) continue;
    const isEdge = level === 0 || level === 1;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = isEdge ? 0.9 : 0.55;
    ctx.lineWidth = isEdge ? 1.4 : 1;
    ctx.setLineDash(isEdge ? [] : [4, 3]);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(lineEnd, y);
    ctx.stroke();
    ctx.restore();

    const label = `${Number(level.toFixed(3))}  ${formatPrice(price)}`;
    drawChip(ctx, label, Math.max(4, left + 2), y, color, {
      height: 14,
      fontSize: 10,
      maxX: opts.width - 4,
    });
  }

  if (selected) {
    const ay = toY(a.p);
    const by = toY(b.p);
    if (ay != null && by != null) {
      drawHandles(
        ctx,
        [
          { x: x1, y: ay },
          { x: x2, y: by },
        ],
        color,
        opts.theme,
        opts.ghost
      );
    }
  }
}

/** Bars between two anchor times — estimates future slots past the last loaded bar. */
function barsBetween(
  startT: number,
  endT: number,
  barTimes: readonly number[] | undefined
): number {
  if (!barTimes || barTimes.length === 0) return 0;
  const first = barTimes[0];
  const last = barTimes[barTimes.length - 1];
  const bothLoaded =
    startT >= first && startT <= last && endT >= first && endT <= last;
  if (bothLoaded) {
    return Math.abs(barIndexAt(barTimes, endT) - barIndexAt(barTimes, startT));
  }
  if (barTimes.length > 1) {
    const step = barTimes[barTimes.length - 1] - barTimes[barTimes.length - 2];
    if (step > 0) return Math.round(Math.abs(endT - startT) / step);
  }
  return Math.abs(barIndexAt(barTimes, endT) - barIndexAt(barTimes, startT));
}

/** TradingView-style measure readout: dashed box with Δ% and bar count. */
function drawMeasure(
  ctx: CanvasRenderingContext2D,
  start: DrawingPoint,
  current: DrawingPoint,
  toX: (t: number) => number | null,
  toY: (p: number) => number | null,
  barTimes: readonly number[] | undefined,
  plotWidth: number,
  plotHeight: number,
  theme: ChartTheme
) {
  const x1 = toX(start.t);
  const y1 = toY(start.p);
  const x2 = toX(current.t);
  const y2 = toY(current.p);
  if (x1 == null || y1 == null || x2 == null || y2 == null) return;

  const delta = current.p - start.p;
  const changePct = start.p !== 0 ? (delta / start.p) * 100 : 0;
  const color = delta >= 0 ? theme.profit : theme.loss;

  const bars = barsBetween(start.t, current.t, barTimes);

  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);

  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.1;
  ctx.fillRect(left, top, w, h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(left, top, w, h);
  ctx.restore();

  const pctSign = changePct > 0 ? "+" : changePct < 0 ? "-" : "";
  const deltaSign = delta > 0 ? "+" : delta < 0 ? "-" : "";
  const label = `${pctSign}${Math.abs(changePct).toFixed(2)}%  ·  ${deltaSign}${formatPrice(
    Math.abs(delta)
  )}  ·  ${bars} ${bars === 1 ? "bar" : "bars"}`;
  // Above the box for an up move, below for a down move, kept inside the plot.
  let chipY = delta >= 0 ? top - 13 : top + h + 13;
  if (chipY < 12) chipY = top + h + 13;
  if (chipY > plotHeight - 12) chipY = top - 13;
  drawChip(ctx, label, left + w / 2, chipY, color, {
    align: "center",
    height: 18,
    fontSize: 11,
    maxX: plotWidth - 4,
  });
}

/** Pixel frame of a position box: its time span and three level lines. */
interface PositionBox {
  left: number;
  right: number;
  entryY: number;
  stopY: number;
  targetY: number;
}

/**
 * TradingView's long/short position tool: profit zone tinted green, loss zone
 * red, a labelled line per level. Risk is the stop distance, so the stop is
 * always -1R and the target reads as its multiple.
 */
function drawPositionBox(
  ctx: CanvasRenderingContext2D,
  box: PositionBox,
  levels: SignalLevels,
  opts: {
    stroke: string;
    handles: false | "hover" | "selected";
    /** Small side tag on the box's top-left corner. */
    caption?: { text: string; color: string };
    theme: ChartTheme;
    /** Right edge for the label chips, clear of the price scale. */
    maxX?: number;
    /** Price / R-multiple chips sit in the middle of the box; off until asked for. */
    showLabels?: boolean;
  }
) {
  const { left, right, entryY, stopY, targetY } = box;
  const { theme } = opts;
  const boxW = right - left;
  const risk = Math.abs(levels.entry - levels.stop);
  const reward = Math.abs(levels.target - levels.entry);
  const rr = risk > 0 ? reward / risk : 0;

  ctx.save();
  ctx.fillStyle = withAlpha(theme.profit, 0.16);
  ctx.fillRect(left, Math.min(entryY, targetY), boxW, Math.abs(targetY - entryY));
  ctx.fillStyle = withAlpha(theme.loss, 0.16);
  ctx.fillRect(left, Math.min(entryY, stopY), boxW, Math.abs(stopY - entryY));
  ctx.restore();

  const rows: Array<[number, string, string, boolean]> = [
    [targetY, theme.profit, `+${rr.toFixed(1)}R  ${formatPrice(levels.target)}`, true],
    [entryY, opts.stroke, formatPrice(levels.entry), false],
    [stopY, theme.loss, `-1R  ${formatPrice(levels.stop)}`, true],
  ];
  for (const [y, color, label, dashed] of rows) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.restore();
    if (opts.showLabels !== false) {
      drawChip(ctx, label, left + boxW / 2, y, color, {
        align: "center",
        maxX: opts.maxX,
      });
    }
  }
  if (opts.caption) {
    const top = Math.min(entryY, stopY, targetY);
    // Above the box, or just inside it when the box touches the top.
    const tagY = top >= 24 ? top - 13 : top + 13;
    drawChip(ctx, opts.caption.text, left, tagY, opts.caption.color, {
      maxX: opts.maxX,
    });
  }
  if (opts.handles) {
    drawHandles(
      ctx,
      [
        { x: right, y: entryY },
        { x: right, y: stopY },
        { x: right, y: targetY },
      ],
      opts.stroke,
      theme,
      opts.handles === "hover"
    );
  }
}

function drawOverlay(params: OverlayParams) {
  const {
    ctx,
    width,
    height,
    chart,
    series,
    drawings,
    selectedId,
    hoverId,
    signalHover = false,
    theme,
    marker,
    boxBars,
    pending,
    brush,
    alerts,
    drag,
    measure,
    hideDrawings,
    barTimes,
    supertrends,
    hiddenIndicatorIds,
  } = params;

  ctx.clearRect(0, 0, width, height);
  if (width <= 0 || height <= 0) return;

  const toX = (t: number): number | null => timeToX(chart, t, barTimes);
  // timeToX clamps anchors outside the series to the first/last bar, so a
  // shape drawn on 1D and viewed on 4H (a 6x shorter wall-clock window) would
  // collapse onto the left edge. Shapes anchored entirely before the loaded
  // history — or past the future slots — are skipped rather than parked on an
  // edge; anchors in the future whitespace stay valid projections.
  const firstBar = barTimes && barTimes.length > 0 ? barTimes[0] : null;
  const horizon = futureHorizon(barTimes);
  const inLoadedRange = (t: number): boolean =>
    firstBar == null || (t >= firstBar && (horizon == null || t <= horizon));
  // Horizontal shapes are anchored to a price, not a bar, so they stay valid
  // at any zoom level and must never be dropped by the range check.
  const needsTime = (d: Drawing): boolean => d.type !== "hline" && d.type !== "hray";
  const toY = (p: number): number | null => {
    const c = series.priceToCoordinate(p);
    return c == null ? null : (c as number);
  };
  // Label chips stay clear of the price scale painted over the plot's right edge.
  const safeRight = Math.max(24, width - chart.priceScale("right").width() - 4);

  // ── Supertrend overlays ──────────────────────────────────────────────────
  // Drawn on the canvas rather than as LineSeries: the line jumps from one
  // band to the opposite band at a flip, and a series would either draw a
  // diagonal connector across that gap or bridge the other-direction stretch
  // between two runs of the same colour. Each contiguous direction run is
  // its own polyline, so flips break cleanly with no connector.
  for (const st of supertrends) {
    if (hiddenIndicatorIds.has(st.id)) continue;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    let runDir: number | null = null;
    let open = false;
    for (let i = 0; i < st.line.length; i++) {
      const value = st.line[i];
      const dir = st.direction[i];
      const x = toX(st.times[i]);
      const y = value == null ? null : toY(value);
      if (value == null || dir == null || x == null || y == null) {
        if (open) {
          ctx.stroke();
          open = false;
          runDir = null;
        }
        continue;
      }
      if (!open || dir !== runDir) {
        if (open) ctx.stroke();
        ctx.beginPath();
        ctx.strokeStyle = dir === 1 ? st.color : "#f87171";
        ctx.moveTo(x, y);
        open = true;
        runDir = dir;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (open) ctx.stroke();
    ctx.restore();
  }

  // ── Signal box ───────────────────────────────────────────────────────────
  // The signal's trade as a long/short position box, opening on the candle
  // that fired it. The moment itself stays marked down the full height.
  if (marker) {
    const box = signalBoxGeometry(marker, boxBars, width, chart, series, barTimes);
    if (box) {
      ctx.save();
      ctx.strokeStyle = "rgba(217,164,65,0.65)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(box.anchor, 0);
      ctx.lineTo(box.anchor, height);
      ctx.stroke();
      ctx.restore();

      drawPositionBox(
        ctx,
        box,
        { entry: marker.p, stop: marker.stop, target: marker.target },
        {
          stroke: BRASS,
          handles: false,
          caption: {
            text: marker.side === "long" ? "LONG" : "SHORT",
            color: marker.side === "long" ? theme.profit : theme.loss,
          },
          theme,
          maxX: safeRight,
          showLabels: signalHover,
        }
      );
    }
  }

  // ── Alert levels ─────────────────────────────────────────────────────────
  for (const alert of alerts) {
    const y = toY(alert.price);
    if (y == null || y < -4 || y > height + 4) continue;
    const fired = !!alert.triggeredAt;

    ctx.save();
    ctx.strokeStyle = fired ? "rgba(143,136,122,0.45)" : "rgba(217,164,65,0.7)";
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
    ctx.restore();

    const label = formatPrice(alert.price);
    ctx.save();
    ctx.font = monoFont(10);
    const textWidth = ctx.measureText(label).width;
    const boxWidth = textWidth + 20;
    const boxHeight = 15;
    // The price scale is painted over the plot's right edge — keep the tag
    // clear of its labels.
    const boxX = Math.max(0, width - chart.priceScale("right").width() - boxWidth - 6);
    const boxY = Math.min(Math.max(y - boxHeight - 2, 0), height - boxHeight);
    ctx.fillStyle = fired ? "rgba(120,113,108,0.9)" : "rgba(217,164,65,0.95)";
    roundRect(ctx, boxX, boxY, boxWidth, boxHeight, 3.5);
    ctx.fill();
    ctx.fillStyle = fired ? "#fffdf8" : "#141310";
    ctx.beginPath();
    ctx.arc(boxX + 7, boxY + boxHeight / 2, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, boxX + 13, boxY + boxHeight / 2 + 0.5);
    ctx.restore();
  }

  // ── Saved drawings ───────────────────────────────────────────────────────
  // While a drawing is being dragged its live geometry wins over the store,
  // so the shape follows the pointer without a localStorage write per frame.
  if (!hideDrawings) {
    const live = drag
      ? drawings.map((d) => (d.id === drag.id ? { ...d, points: drag.points } : d))
      : drawings;

    for (const d of live) {
      // Anchored before the loaded history — nothing sensible to draw.
      if (needsTime(d) && !d.points.some((point) => inLoadedRange(point.t))) continue;
      const selected = d.id === selectedId;
      const hovered = d.id === hoverId && !selected;
      const stroke = d.color;
      // Honour the drawn width exactly - a 1px line must stay thin even while
      // selected; selection emphasis comes from the grip handles instead.
      const weight = d.width + (selected ? 0.4 : hovered ? 0.35 : 0.2);
      const dash: number[] =
        d.style === "dashed" ? [6, 4] : d.style === "dotted" ? [1.5, 3] : [];
      /** Grips on the selected mark, or dimmed grips while hovering it. */
      const showGrips = !d.locked && (selected || hovered);
      const ghost = hovered && !selected;

      if (d.type === "hline") {
        const pt = d.points[0];
        if (!pt) continue;
        const y = toY(pt.p);
        if (y == null) continue;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        ctx.restore();
        drawChip(ctx, formatPrice(pt.p), 5, y > 26 ? y - 13 : y + 13, stroke, {
          maxX: safeRight,
        });
        if (showGrips) {
          drawHandles(ctx, [{ x: width / 2, y }], stroke, theme, ghost);
        }
        if (d.locked) {
          drawLockGlyph(ctx, Math.max(8, safeRight - 7), y > 20 ? y - 18 : y + 4, theme.text);
        }
        continue;
      }

      if (d.type === "rect") {
        const [a, b] = d.points;
        if (!a || !b) continue;
        const x1 = toX(a.t);
        const y1 = toY(a.p);
        const x2 = toX(b.t);
        const y2 = toY(b.p);
        if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2);
        const w = Math.abs(x2 - x1);
        const h = Math.abs(y2 - y1);
        ctx.save();
        ctx.fillStyle = withAlpha(d.fillColor ?? stroke, d.fillOpacity ?? 0.18);
        ctx.fillRect(left, top, w, h);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.strokeRect(left, top, w, h);
        ctx.restore();
        if (showGrips) {
          drawHandles(
            ctx,
            [
              { x: x1, y: y1 },
              { x: x2, y: y2 },
            ],
            stroke,
            theme,
            ghost
          );
        }
        continue;
      }

      if (d.type === "arrow") {
        const pts = d.points
          .map((p) => ({ x: toX(p.t), y: toY(p.p) }))
          .filter((p): p is { x: number; y: number } => p.x != null && p.y != null);
        if (pts.length < 2) continue;
        const a = pts[0];
        const b = pts[pts.length - 1];
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const head = 7 + weight * 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - head * Math.cos(angle - 0.42), b.y - head * Math.sin(angle - 0.42));
        ctx.lineTo(b.x - head * Math.cos(angle + 0.42), b.y - head * Math.sin(angle + 0.42));
        ctx.closePath();
        ctx.fillStyle = stroke;
        ctx.fill();
        ctx.restore();
        if (showGrips) drawHandles(ctx, [a, b], stroke, theme, ghost);
        continue;
      }

      if (d.type === "ellipse") {
        const [a, b] = d.points;
        if (!a || !b) continue;
        const x1 = toX(a.t);
        const y1 = toY(a.p);
        const x2 = toX(b.t);
        const y2 = toY(b.p);
        if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(d.fillColor ?? stroke, d.fillOpacity ?? 0.18);
        ctx.fill();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.stroke();
        ctx.restore();
        if (showGrips) {
          drawHandles(
            ctx,
            [
              { x: x1, y: y1 },
              { x: x2, y: y2 },
            ],
            stroke,
            theme,
            ghost
          );
        }
        continue;
      }

      if (d.type === "crossline") {
        const pt = d.points[0];
        if (!pt) continue;
        const px = toX(pt.t);
        const py = toY(pt.p);
        if (px == null || py == null) continue;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.moveTo(0, py);
        ctx.lineTo(width, py);
        ctx.stroke();
        ctx.restore();
        if (showGrips) drawHandles(ctx, [{ x: px, y: py }], stroke, theme, ghost);
        continue;
      }

      if (d.type === "note") {
        const pt = d.points[0];
        if (!pt) continue;
        const x = toX(pt.t);
        const y = toY(pt.p);
        if (x == null || y == null) continue;
        const label = d.text?.trim() || "Note";
        const size = d.fontSize ?? 12;
        ctx.save();
        ctx.font = `600 ${size}px ui-sans-serif, system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        const boxW = tw + 16;
        const boxH = size + 10;
        ctx.fillStyle = withAlpha(d.fillColor ?? stroke, d.fillOpacity ?? 0.3);
        roundRect(ctx, x, y - boxH - 6, boxW, boxH, 4);
        ctx.fill();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        roundRect(ctx, x, y - boxH - 6, boxW, boxH, 4);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + 8, y - 6);
        ctx.lineTo(x + 8, y - boxH - 6);
        ctx.stroke();
        ctx.fillStyle = stroke;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + 8, y - boxH / 2 - 6);
        ctx.restore();
        if (showGrips) drawHandles(ctx, [{ x, y }], stroke, theme, ghost);
        continue;
      }

      if (d.type === "longpos" || d.type === "shortpos") {
        const [entryPt, stopPt, targetPt] = d.points;
        if (!entryPt || !stopPt || !targetPt) continue;
        const x1 = toX(entryPt.t);
        const x2 = toX(stopPt.t);
        const entryY = toY(entryPt.p);
        const stopY = toY(stopPt.p);
        const targetY = toY(targetPt.p);
        if (x1 == null || x2 == null || entryY == null || stopY == null || targetY == null) continue;
        drawPositionBox(
          ctx,
          { left: Math.min(x1, x2), right: Math.max(x1, x2), entryY, stopY, targetY },
          { entry: entryPt.p, stop: stopPt.p, target: targetPt.p },
          {
            stroke,
            handles: showGrips ? (ghost ? "hover" : "selected") : false,
            theme,
            maxX: safeRight,
            showLabels: selected || hovered || drag?.id === d.id,
          }
        );
        continue;
      }

      if (d.type === "text") {
        const pt = d.points[0];
        if (!pt) continue;
        const x = toX(pt.t);
        const y = toY(pt.p);
        if (x == null || y == null) continue;
        const label = d.text?.trim() || "Text";
        const size = d.fontSize ?? 11 + Math.max(d.width, 1) * 1.5;
        ctx.save();
        ctx.font = `600 ${size}px ui-sans-serif, system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(10,10,10,0.55)";
        roundRect(ctx, x - 4, y - size - 2, tw + 8, size + 8, 3);
        ctx.fill();
        ctx.fillStyle = stroke;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(label, x, y);
        ctx.restore();
        if (showGrips) drawHandles(ctx, [{ x, y }], stroke, theme, ghost);
        continue;
      }

      if (d.type === "vline") {
        const px = toX(d.points[0]?.t ?? 0);
        if (px == null) continue;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
        ctx.stroke();
        ctx.restore();
        if (showGrips) drawHandles(ctx, [{ x: px, y: 12 }], stroke, theme, ghost);
        if (d.locked) {
          drawLockGlyph(ctx, Math.min(px + 6, safeRight - 7), height - 16, theme.text);
        }
        continue;
      }

      if (d.type === "hray") {
        const pt = d.points[0];
        if (!pt) continue;
        const px = toX(pt.t);
        const py = toY(pt.p);
        if (px == null || py == null) continue;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(width, py);
        ctx.stroke();
        ctx.restore();
        drawChip(ctx, formatPrice(pt.p), Math.max(4, px + 5), py > 26 ? py - 13 : py + 13, stroke, {
          maxX: safeRight,
        });
        if (showGrips) drawHandles(ctx, [{ x: px, y: py }], stroke, theme, ghost);
        continue;
      }

      if (d.type === "extline") {
        const [a, b] = d.points;
        if (!a || !b) continue;
        const x1 = toX(a.t);
        const y1 = toY(a.p);
        const x2 = toX(b.t);
        const y2 = toY(b.p);
        if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const length = Math.hypot(dx, dy);
        if (length < 0.5) continue;
        const scale = ((width + height) * 2) / length;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(x1 - dx * scale, y1 - dy * scale);
        ctx.lineTo(x1 + dx * scale, y1 + dy * scale);
        ctx.stroke();
        ctx.restore();
        if (showGrips) {
          drawHandles(
            ctx,
            [
              { x: x1, y: y1 },
              { x: x2, y: y2 },
            ],
            stroke,
            theme,
            ghost
          );
        }
        continue;
      }

      if (d.type === "fib") {
        const [a, b] = d.points;
        if (!a || !b) continue;
        drawFib(ctx, a, b, toX, toY, {
          color: stroke,
          selected: showGrips,
          width,
          theme,
          ghost,
          levels: d.levels,
          showFills: d.showFills,
          extendRight: d.extendRight,
          fillOpacity: d.fillOpacity,
        });
        continue;
      }

      if (d.type === "ray") {
        const [a, b] = d.points;
        if (!a || !b) continue;
        const x1 = toX(a.t);
        const y1 = toY(a.p);
        const x2 = toX(b.t);
        const y2 = toY(b.p);
        if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const length = Math.hypot(dx, dy);
        if (length < 0.5) continue;
        const scale = ((width + height) * 2) / length;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 + dx * scale, y1 + dy * scale);
        ctx.stroke();
        ctx.restore();
        if (showGrips) {
          drawHandles(
            ctx,
            [
              { x: x1, y: y1 },
              { x: x2, y: y2 },
            ],
            stroke,
            theme,
            ghost
          );
        }
        continue;
      }

      const points = d.points
        .map((p) => ({ x: toX(p.t), y: toY(p.p) }))
        .filter((p): p is { x: number; y: number } => p.x != null && p.y != null);
      if (points.length === 0) continue;

      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = weight;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
      ctx.restore();

      if (showGrips && d.type === "trendline" && points.length >= 2) {
        drawHandles(ctx, [points[0], points[points.length - 1]], stroke, theme, ghost);
      }
    }
  }

  // ── Live preview while drawing ───────────────────────────────────────────
  // Kept outside the eye toggle: hiding saved marks must not hide the shape
  // currently under the pointer.
  if (pending) {
    const x1 = toX(pending.start.t);
    const y1 = toY(pending.start.p);
    const x2 = toX(pending.current.t);
    const y2 = toY(pending.current.p);
    if (x1 != null && y1 != null && x2 != null && y2 != null) {
      if (pending.type === "fib") {
        drawFib(ctx, pending.start, pending.current, toX, toY, {
          color: BRASS,
          selected: false,
          width,
          theme,
        });
        ctx.save();
        ctx.fillStyle = BRASS;
        dot(ctx, x1, y1, 3);
        dot(ctx, x2, y2, 3);
        ctx.restore();
      } else {
        ctx.save();
        ctx.strokeStyle = BRASS;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        if (pending.type === "rect") {
          ctx.strokeRect(
            Math.min(x1, x2),
            Math.min(y1, y2),
            Math.abs(x2 - x1),
            Math.abs(y2 - y1)
          );
        } else {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.fillStyle = BRASS;
        dot(ctx, x1, y1, 3);
        ctx.restore();
      }
    }
  }

  if (brush && brush.length > 1) {
    const points = brush
      .map((p) => ({ x: toX(p.t), y: toY(p.p) }))
      .filter((p): p is { x: number; y: number } => p.x != null && p.y != null);
    drawPolyline(ctx, points, BRASS, 1.8);
  }

  // ── Measure readout — ephemeral, unaffected by the eye toggle ───────────
  if (measure) {
    drawMeasure(
      ctx,
      measure.start,
      measure.current,
      toX,
      toY,
      barTimes,
      width,
      height,
      theme
    );
  }
}

export function TradingChart({
  symbol,
  interval = "4h",
  limit = 300,
  priority = false,
  visibleBars = 90,
  height = 180,
  marker = null,
  revealSignal = false,
  onAlertChange,
  indicators = [],
  chartType = "candles",
  priceScaleMode = "normal",
  hiddenIndicatorIds = [],
  onToggleIndicator,
  magnet = false,
  hideDrawings = false,
  compactLegend = false,
  gridVisible = true,
  alerts = [],
  tool = "cursor",
  color = BRASS,
  lineWidth = 2,
  lineStyle = "solid",
  selectedId = null,
  onSelect,
  onDrawingsChange,
  onToolChange,
  onAlertCreate,
  onLastClose,
  onCrosshair,
  onContextMenu,
  onEditDrawing,
  onReplayState,
  replayIndex = null,
  syncTime = null,
  onCrosshairSync,
  handleRef,
  lazy = true,
  className,
}: TradingChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const priceLineRef = useRef<IPriceLine | null>(null);
  const lwcRef = useRef<typeof import("lightweight-charts") | null>(null);
  const drawRef = useRef<() => void>(() => {});
  /** Bar timestamps of the loaded series, ascending — used to place anchors. */
  const barTimesRef = useRef<number[]>([]);
  const pendingRef = useRef<PendingShape | null>(null);
  const brushRef = useRef<DrawingPoint[] | null>(null);
  const toolRef = useRef<DrawingTool>(tool);
  const selectedRef = useRef<string | null>(selectedId);
  /** Drawing under the pointer in pan mode — gives selectable marks a hover cue. */
  const hoverIdRef = useRef<string | null>(null);
  /** Pointer sits on the signal's trade box (its level chips follow this). */
  const signalHoverRef = useRef(false);
  const themeRef = useRef<ChartTheme>(FALLBACK_THEME);
  const markerRef = useRef<ChartMarker | null>(marker);
  /** Live price while an alert line is being dragged. */
  const alertDragRef = useRef<AlertDrag | null>(null);
  const onAlertChangeRef = useRef(onAlertChange);
  const colorRef = useRef<string>(BRASS);
  const widthRef = useRef<number>(lineWidth);
  const styleRef = useRef<StrokeStyle>(lineStyle);
  const alertsRef = useRef<PriceAlert[]>(alerts);
  const indicatorsRef = useRef<IndicatorConfig[]>(indicators);
  const onToolChangeRef = useRef(onToolChange);
  const onAlertCreateRef = useRef(onAlertCreate);
  const onToggleIndicatorRef = useRef(onToggleIndicator);
  const onContextMenuRef = useRef(onContextMenu);
  const onEditDrawingRef = useRef(onEditDrawing);
  const onReplayStateRef = useRef(onReplayState);
  const onCrosshairSyncRef = useRef(onCrosshairSync);
  /** The time this chart last broadcast — echoes of it are ignored. */
  const selfSyncRef = useRef<number | null>(null);
  /** Detaches the chart's contextmenu listener — set once start() runs. */
  const contextCleanupRef = useRef<(() => void) | null>(null);
  const gridRef = useRef(gridVisible);
  const updateDrawingRef = useRef<
    ((id: string, patch: Partial<Omit<Drawing, "id">>) => void) | null
  >(null);
  /** Live geometry while a saved drawing is being dragged. */
  const dragRef = useRef<{
    id: string;
    type: DrawingType;
    pointIndex: number;
    originPoints: DrawingPoint[];
    points: DrawingPoint[];
    start: DrawingPoint;
    moved: boolean;
  } | null>(null);
  /** Rendered bars + per-indicator value arrays for the on-chart legend. */
  const legendRef = useRef<LegendData | null>(null);
  const barsRef = useRef<OhlcBar[]>([]);
  const timeIndexRef = useRef<Map<number, number>>(new Map());
  /** Magnet mode — snap new anchors to the touched bar's OHLC. */
  const magnetRef = useRef(magnet);
  const hideDrawingsRef = useRef(hideDrawings);
  /** Measure tool: active drag, then the frozen readout until cleared. */
  const measureRef = useRef<{ start: DrawingPoint; current: DrawingPoint } | null>(null);
  const measureResultRef = useRef<{ start: DrawingPoint; current: DrawingPoint } | null>(null);
  const countdownRef = useRef<HTMLDivElement>(null);
  /** Every indicator series created for the current chart, by config id. */
  const indicatorSeriesRef = useRef<Array<{ id: string; series: ISeriesApi<SeriesType> }>>([]);
  /** Series groups + raw data, kept so replay can re-slice without a reload. */
  const rawBarsRef = useRef<OhlcBar[]>([]);
  const volumesRef = useRef<number[]>([]);
  const futureRef = useRef<Array<{ time: UTCTimestamp }>>([]);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const overlaysRef = useRef<Array<{ config: IndicatorConfig; series: ISeriesApi<"Line"> }>>([]);
  const bbGroupsRef = useRef<Array<{ config: IndicatorConfig; upper: ISeriesApi<"Line">; mid: ISeriesApi<"Line">; lower: ISeriesApi<"Line"> }>>([]);
  /** Supertrend lines for the overlay canvas, refreshed with the chart data. */
  const stDrawRef = useRef<SupertrendDraw[]>([]);
  /** Legend-eye hidden indicator ids, readable from the canvas draw loop. */
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const paneGroupsRef = useRef<Array<{ config: IndicatorConfig; lines: ISeriesApi<"Line">[]; hist: ISeriesApi<"Histogram"> | null }>>([]);
  const replayIndexRef = useRef<number | null>(null);
  const applyChartDataRef = useRef<((count: number | null, preserveView?: boolean) => void) | null>(null);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);

  const [status, setStatus] = useState<"loading" | "ready" | "error" | "empty">("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** Bumped by Retry to rebuild the chart after a failed load. */
  const [attempt, setAttempt] = useState(0);
  /** The price's latest close — where its axis label sits. */
  const lastPriceRef = useRef<number | null>(null);
  /** Bar index under the crosshair; null falls the legend back to the last bar. */
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  /** The legend's data as renderable state; the chart effect owns the source. */
  const [legendView, setLegendView] = useState<LegendData | null>(null);
  /** Bumped on every live tick so the legend re-renders with the new price. */
  const [, setTickNonce] = useState(0);

  // The chart is rebuilt when the indicator set changes, so the effect keys off
  // a stable signature rather than array identity (a new array every render).
  const indicatorKey = indicators
    .map((i) => `${i.id}:${i.kind}:${i.period}:${i.multiplier ?? ""}:${i.color}`)
    .join("|");

  /** Signal-box width — a quarter of the view, like a clicked position tool. */
  const boxBars = Math.max(5, Math.round(visibleBars * SIGNAL_BOX_BARS));

  const { drawings, addDrawing, updateDrawing, removeDrawing, clearDrawings, undo, redo } =
    useDrawings(symbol);

  const drawingsRef = useRef<Drawing[]>(drawings);
  const onSelectRef = useRef(onSelect);
  const onDrawingsChangeRef = useRef(onDrawingsChange);
  const onCrosshairRef = useRef(onCrosshair);
  const onLastCloseRef = useRef(onLastClose);

  useEffect(() => {
    drawingsRef.current = drawings;
    if (
      hoverIdRef.current &&
      !drawings.some((d) => d.id === hoverIdRef.current)
    ) {
      hoverIdRef.current = null;
    }
    drawRef.current();
    onDrawingsChangeRef.current?.(drawings);
  }, [drawings]);

  useEffect(() => {
    toolRef.current = tool;
    // Switching tools mid-shape shouldn't leave half a shape stuck on screen.
    pendingRef.current = null;
    brushRef.current = null;
    measureRef.current = null;
    measureResultRef.current = null;
    hoverIdRef.current = null;
    drawRef.current();
  }, [tool]);

  useEffect(() => {
    colorRef.current = color;
    widthRef.current = lineWidth;
    styleRef.current = lineStyle;
  }, [color, lineWidth, lineStyle]);

  useEffect(() => {
    magnetRef.current = magnet;
  }, [magnet]);

  useEffect(() => {
    hideDrawingsRef.current = hideDrawings;
    hoverIdRef.current = null;
    drawRef.current();
  }, [hideDrawings]);

  useEffect(() => {
    gridRef.current = gridVisible;
    chartRef.current?.applyOptions({
      grid: {
        vertLines: { visible: gridVisible },
        horzLines: { visible: gridVisible },
      },
    });
  }, [gridVisible, status]);

  useEffect(() => {
    alertsRef.current = alerts;
    drawRef.current();
  }, [alerts]);

  useEffect(() => {
    indicatorsRef.current = indicators;
  }, [indicators]);

  useEffect(() => {
    onToolChangeRef.current = onToolChange;
    onAlertCreateRef.current = onAlertCreate;
    onToggleIndicatorRef.current = onToggleIndicator;
    onContextMenuRef.current = onContextMenu;
    onEditDrawingRef.current = onEditDrawing;
    onReplayStateRef.current = onReplayState;
    onCrosshairSyncRef.current = onCrosshairSync;
  }, [onToolChange, onAlertCreate, onToggleIndicator, onContextMenu, onEditDrawing, onReplayState, onCrosshairSync]);


  // Price scale mode — applied live so toggling doesn't reload candles.
  useEffect(() => {
    const chart = chartRef.current;
    const lwc = lwcRef.current;
    if (!chart || !lwc) return;
    chart.priceScale("right").applyOptions({
      mode:
        priceScaleMode === "log"
          ? lwc.PriceScaleMode.Logarithmic
          : priceScaleMode === "percent"
            ? lwc.PriceScaleMode.Percentage
            : lwc.PriceScaleMode.Normal,
    });
  }, [priceScaleMode, status]);

  // Live-price heartbeat: re-fetch and re-render every 30s. Frozen while a
  // replay is active — the point of replay is a frozen past.
  const liveKey = `${symbol}:${interval}:${limit}`;
  useEffect(() => {
    if (status !== "ready" || replayIndex != null) return;
    const id = setInterval(() => {
      void refreshRef.current?.();
    }, 30000);
    return () => clearInterval(id);
  }, [status, liveKey, replayIndex]);

  // 1-second ticker: folds the live price into the forming bar and the
  // legend without refetching the whole series. Heikin-Ashi is skipped —
  // its last bar is a smoothed average, a raw tick would corrupt it.
  useEffect(() => {
    if (status !== "ready" || replayIndex != null || chartType === "heikin") {
      return;
    }
    let stopped = false;
    const beat = async () => {
      try {
        const resp = await fetch(
          `${API_BASE_URL}/api/ticker?symbol=${encodeURIComponent(symbol)}`,
          { headers: apiHeaders() }
        );
        if (stopped || !resp.ok) return;
        const payload = (await resp.json()) as { price?: number };
        const price = payload.price;
        if (typeof price !== "number" || !Number.isFinite(price)) return;
        const bars = barsRef.current;
        const last = bars[bars.length - 1];
        if (!last) return;
        const updated: OhlcBar = {
          ...last,
          close: price,
          high: Math.max(last.high, price),
          low: Math.min(last.low, price),
        };
        barsRef.current = [...bars.slice(0, -1), updated];
        const legend = legendRef.current;
        if (legend && legend.bars.length > 0) {
          legend.bars[legend.bars.length - 1] = updated;
          // A fresh array, or React would see the same object and skip the render.
          setLegendView({ bars: legend.bars.slice(), entries: legend.entries });
        }
        // series.update() would throw here — the series tail is future
        // whitespace slots, so the forming bar isn't its last point. Re-set
        // the data instead; lightweight-charts keeps the viewport.
        const s = seriesRef.current;
        if (s) {
          if (chartType === "line" || chartType === "area") {
            (s as ISeriesApi<"Line">).setData([
              ...barsRef.current.map((b) => ({
                time: b.time as UTCTimestamp,
                value: b.close,
              })),
              ...futureRef.current,
            ]);
          } else {
            (s as ISeriesApi<"Candlestick" | "Bar">).setData([
              ...barsRef.current.map((b) => ({
                ...b,
                time: b.time as UTCTimestamp,
              })),
              ...futureRef.current,
            ]);
          }
        }
        onLastCloseRef.current?.(price);
        lastPriceRef.current = price;
        setTickNonce((n) => n + 1);
      } catch {
        // Backend hiccup — the next tick retries.
      }
    };
    // One tick at a time, and none while the tab is hidden: a desk of charts
    // must not hammer the engine for a price nobody is looking at.
    let timer: number | null = null;
    const schedule = () => {
      timer = window.setTimeout(() => {
        timer = null;
        void beat().then(schedule);
      }, 1000);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (timer != null) window.clearTimeout(timer);
        timer = null;
      } else if (timer == null) {
        void beat();
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState !== "hidden") schedule();
    return () => {
      stopped = true;
      if (timer != null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [status, symbol, chartType, replayIndex]);

  // Controlled replay head — applied whenever the parent moves it, and once
  // the chart is ready so a remount mid-replay restores the frozen view.
  useEffect(() => {
    if (status !== "ready") return;
    const target = replayIndex ?? null;
    if (replayIndexRef.current === target) return;
    replayIndexRef.current = target;
    applyChartDataRef.current?.(target);
  }, [replayIndex, status]);

  // Cross-chart sync: mirror the sibling's crosshair at the same bar time.
  useEffect(() => {
    if (status !== "ready") return;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    if (syncTime === selfSyncRef.current) return;
    if (syncTime == null) {
      chart.clearCrosshairPosition();
      return;
    }
    const index = timeIndexRef.current.get(syncTime);
    const bar = index == null ? undefined : barsRef.current[index];
    if (!bar) {
      chart.clearCrosshairPosition();
      return;
    }
    selfSyncRef.current = syncTime;
    chart.setCrosshairPosition(bar.close, bar.time as UTCTimestamp, series);
    // setCrosshairPosition doesn't fire the crosshair event — drive the
    // legend and OHLC readout directly.
    setHoverIndex(index ?? null);
  }, [syncTime, status]);

  // Legend eye toggles — hide individual indicators without a rebuild.
  const hiddenKey = hiddenIndicatorIds.join("|");
  useEffect(() => {
    const hidden = new Set(hiddenKey ? hiddenKey.split("|") : []);
    hiddenIdsRef.current = hidden;
    for (const { id, series } of indicatorSeriesRef.current) {
      series.applyOptions({ visible: !hidden.has(id) });
    }
    drawRef.current();
  }, [hiddenKey, status]);

  // Bar-close countdown, TV-style: a tag on the price scale just below the
  // last-price label, ticking towards the next bar boundary in wall-clock.
  useEffect(() => {
    if (status !== "ready") return;
    const el = countdownRef.current;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!el || !chart || !series) return;

    const step = INTERVAL_SECONDS[interval] ?? 14400;
    const tick = () => {
      const bars = barsRef.current;
      const last = bars[bars.length - 1];
      if (!last || replayIndexRef.current != null) {
        el.style.display = "none";
        return;
      }
      const nowSec = Date.now() / 1000;
      const remaining = Math.max(0, (Math.floor(nowSec / step) + 1) * step - nowSec);
      const h = Math.floor(remaining / 3600);
      const m = Math.floor((remaining % 3600) / 60);
      const s = Math.floor(remaining % 60);
      el.textContent =
        h > 0
          ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
          : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

      const y = series.priceToCoordinate(last.close);
      if (y == null) {
        el.style.display = "none";
        return;
      }
      el.style.display = "block";
      el.style.top = `${(y as number) + 11}px`;
      el.style.right = "0";
      el.style.backgroundColor = last.close >= last.open ? UP : DOWN;
    };

    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [status, interval]);

  useEffect(() => {
    selectedRef.current = selectedId;
    drawRef.current();
  }, [selectedId]);

  useEffect(() => {
    markerRef.current = marker;
    signalHoverRef.current = false;
    drawRef.current();
  }, [marker]);

  useEffect(() => {
    onAlertChangeRef.current = onAlertChange;
  }, [onAlertChange]);

  useEffect(() => {
    onSelectRef.current = onSelect;
    onDrawingsChangeRef.current = onDrawingsChange;
    onCrosshairRef.current = onCrosshair;
    onLastCloseRef.current = onLastClose;
    updateDrawingRef.current = updateDrawing;
  }, [onSelect, onDrawingsChange, onCrosshair, onLastClose, updateDrawing]);

  /** Copy a drawing, nudged so the clone is visible rather than hidden behind. */
  const duplicateDrawing = useCallback(
    (id: string) => {
      const source = drawingsRef.current.find((d) => d.id === id);
      if (!source) return;
      // Nudge the clone by a slice of its own height so it is visibly separate.
      const prices = source.points.map((p) => p.p);
      const span = Math.max(...prices) - Math.min(...prices);
      const offset = (span > 0 ? span * 0.18 : prices[0] * 0.004) || 0.01;
      const id2 = addDrawing({
        type: source.type,
        points: source.points.map((p) => ({ t: p.t, p: p.p + offset })),
        color: source.color,
        width: source.width,
        style: source.style,
        locked: source.locked,
        text: source.text,
        fillColor: source.fillColor,
        fillOpacity: source.fillOpacity,
        showFills: source.showFills,
        extendRight: source.extendRight,
        levels: source.levels?.map((lv) => ({ ...lv })),
        fontSize: source.fontSize,
      });
      onSelectRef.current?.(id2);
    },
    [addDrawing]
  );

  /** Download the chart as a PNG — TradingView's camera button. */
  const exportImage = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const canvas = chart.takeScreenshot();
      const link = document.createElement("a");
      link.download = `${symbol}_${interval}_${new Date().toISOString().slice(0, 10)}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
    } catch {
      // Screenshot is best-effort.
    }
  }, [symbol, interval]);

  /** Zoom the time scale around its centre; >1 in, <1 out. */
  const zoom = useCallback((factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const centre = (range.from + range.to) / 2;
    const next = span / factor;
    chart.timeScale().setVisibleLogicalRange({
      from: centre - next / 2,
      to: centre + next / 2,
    });
  }, []);

  const resetView = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.timeScale().resetTimeScale();
    chart.priceScale("right").applyOptions({ autoScale: true });
  }, []);

  /** Notify the parent where the replay head is (null = replay off). */
  const notifyReplay = useCallback(() => {
    const total = barsRef.current.length;
    const index = replayIndexRef.current;
    onReplayStateRef.current?.(
      index == null || total === 0 ? null : { index, total }
    );
  }, []);

  const applyReplay = useCallback((count: number | null) => {
    applyChartDataRef.current?.(count);
  }, []);

  const replayEnter = useCallback(() => {
    const total = barsRef.current.length;
    if (!seriesRef.current || total === 0) return;
    // Start with room to play forward — 80% of the cached bars.
    replayIndexRef.current = Math.max(2, Math.floor(total * 0.8));
    applyReplay(replayIndexRef.current);
    notifyReplay();
  }, [applyReplay, notifyReplay]);

  const replayStep = useCallback(
    (delta: number) => {
      const total = barsRef.current.length;
      const current = replayIndexRef.current;
      if (!seriesRef.current || total === 0 || current == null) return;
      replayIndexRef.current = Math.max(1, Math.min(total, current + delta));
      applyReplay(replayIndexRef.current);
      notifyReplay();
    },
    [applyReplay, notifyReplay]
  );

  const replaySeek = useCallback(
    (index: number) => {
      const total = barsRef.current.length;
      if (!seriesRef.current || total === 0) return;
      replayIndexRef.current = Math.max(1, Math.min(total, index));
      applyReplay(replayIndexRef.current);
      notifyReplay();
    },
    [applyReplay, notifyReplay]
  );

  const replayExit = useCallback(() => {
    if (replayIndexRef.current == null) return;
    replayIndexRef.current = null;
    applyReplay(null);
    notifyReplay();
  }, [applyReplay, notifyReplay]);

  useImperativeHandle(
    handleRef,
    () => ({
      removeDrawing,
      updateDrawing,
      duplicateDrawing,
      clearDrawings,
      undo,
      redo,
      exportImage,
      zoom,
      resetView,
      replayEnter,
      replayStep,
      replaySeek,
      replayExit,
    }),
    [removeDrawing, updateDrawing, duplicateDrawing, clearDrawings, undo, redo, exportImage, zoom, resetView, replayEnter, replayStep, replaySeek, replayExit]
  );

  // ── Chart lifecycle ──────────────────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let chart: IChartApi | null = null;
    let observer: IntersectionObserver | null = null;
    let leaveHost: HTMLElement | null = null;
    let onLeave: (() => void) | null = null;

    const start = async () => {
      const lwc = await import("lightweight-charts");
      if (disposed || !container) return;
      lwcRef.current = lwc;

      const theme = chartTheme();
      themeRef.current = theme;
      const chartApi = lwc.createChart(container, {
        autoSize: true,
        layout: {
          background: { type: lwc.ColorType.Solid, color: "transparent" },
          textColor: theme.text,
          fontSize: 11,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: theme.grid },
          horzLines: { color: theme.grid },
        },
        rightPriceScale: {
          borderColor: theme.axis,
          scaleMargins: { top: 0.18, bottom: 0.12 },
        },
        timeScale: {
          borderColor: theme.axis,
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 4,
        },
        crosshair: {
          mode: lwc.CrosshairMode.Normal,
          vertLine: { color: "rgba(217,164,65,0.4)", width: 1, style: 3 },
          horzLine: { color: "rgba(217,164,65,0.4)", width: 1, style: 3 },
        },
        localization: { locale: "en-US" },
        handleScale: {
          axisPressedMouseMove: { time: true, price: true },
          mouseWheel: true,
          pinch: true,
        },
      });
      chart = chartApi;

      // Series shape follows the selected chart type.
      let series: ISeriesApi<SeriesType>;
      if (chartType === "bars") {
        series = chartApi.addSeries(lwc.BarSeries, {
          upColor: UP,
          downColor: DOWN,
          thinBars: false,
          priceLineVisible: false,
        });
      } else if (chartType === "line") {
        series = chartApi.addSeries(lwc.LineSeries, {
          color: BRASS,
          lineWidth: 2,
          priceLineVisible: false,
        });
      } else if (chartType === "area") {
        series = chartApi.addSeries(lwc.AreaSeries, {
          lineColor: BRASS,
          topColor: "rgba(217,164,65,0.22)",
          bottomColor: "rgba(217,164,65,0.02)",
          lineWidth: 2,
          priceLineVisible: false,
        });
      } else if (chartType === "hollow") {
        // Hollow candles: rising bars are outlined, falling bars filled.
        series = chartApi.addSeries(lwc.CandlestickSeries, {
          upColor: "rgba(0,0,0,0)",
          downColor: DOWN,
          borderUpColor: UP,
          borderDownColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          borderVisible: true,
          priceLineVisible: false,
        });
      } else {
        series = chartApi.addSeries(lwc.CandlestickSeries, {
          upColor: UP,
          downColor: DOWN,
          borderUpColor: UP,
          borderDownColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          borderVisible: false,
          priceLineVisible: false,
        });
      }

      chartRef.current = chartApi;
      seriesRef.current = series;

      // ── Indicators ──────────────────────────────────────────────────────
      // Fully user-configured: any number of EMAs/SMAs at any period, Bollinger
      // Bands, any RSI period, MACD, volume on its own scale. A rejection here
      // must never abort the candles, so the whole block is guarded.
      let volumeSeries: ISeriesApi<"Histogram"> | null = null;
      const overlays: Array<{ config: IndicatorConfig; series: ISeriesApi<"Line"> }> =
        [];
      const bbGroups: Array<{
        config: IndicatorConfig;
        upper: ISeriesApi<"Line">;
        mid: ISeriesApi<"Line">;
        lower: ISeriesApi<"Line">;
      }> = [];
      const paneGroups: Array<{
        config: IndicatorConfig;
        lines: ISeriesApi<"Line">[];
        hist: ISeriesApi<"Histogram"> | null;
      }> = [];
      let nextPane = 1;
      const createdSeries: Array<{ id: string; series: ISeriesApi<SeriesType> }> = [];

      try {
        for (const config of indicatorsRef.current) {
          // Supertrend is painted on the overlay canvas (applyChartData
          // computes it into stDrawRef) so flips never draw a connector.
          if (config.kind === "supertrend") continue;

          if (config.kind === "volume") {
            volumeSeries = chartApi.addSeries(lwc.HistogramSeries, {
              priceScaleId: "volume",
              priceFormat: { type: "volume" },
              priceLineVisible: false,
              lastValueVisible: false,
            });
            volumeSeries.priceScale().applyOptions({
              scaleMargins: { top: 0.8, bottom: 0 },
              visible: true,
            });
            createdSeries.push({ id: "volume", series: volumeSeries });
            continue;
          }

          if (
            config.kind === "rsi" ||
            config.kind === "macd" ||
            config.kind === "stoch" ||
            config.kind === "atr" ||
            config.kind === "mfi" ||
            config.kind === "obv"
          ) {
            const paneIndex = nextPane++;
            const lines: ISeriesApi<"Line">[] = [];
            let hist: ISeriesApi<"Histogram"> | null = null;

            if (config.kind === "mfi") {
              lines.push(
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: config.color,
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                )
              );
              for (const level of [20, 80]) {
                lines[0].createPriceLine({
                  price: level,
                  color: "rgba(236,231,219,0.16)",
                  lineWidth: 1,
                  lineStyle: lwc.LineStyle.Dotted,
                  axisLabelVisible: false,
                  title: "",
                });
              }
            } else if (config.kind === "obv") {
              lines.push(
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: config.color,
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                )
              );
            } else if (config.kind === "stoch") {
              const mkLine = (alpha: number) =>
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: withAlpha(config.color, alpha),
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                );
              lines.push(mkLine(1));
              lines.push(mkLine(0.55));
              // 20/80 oversold/overbought guides, like RSI's 30/70.
              for (const level of [20, 80]) {
                lines[0].createPriceLine({
                  price: level,
                  color: "rgba(236,231,219,0.16)",
                  lineWidth: 1,
                  lineStyle: lwc.LineStyle.Dotted,
                  axisLabelVisible: false,
                  title: "",
                });
              }
            } else if (config.kind === "atr") {
              lines.push(
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: config.color,
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                )
              );
            } else if (config.kind === "macd") {
              hist = chartApi.addSeries(
                lwc.HistogramSeries,
                { priceLineVisible: false, lastValueVisible: false },
                paneIndex
              );
              hist.createPriceLine({
                price: 0,
                color: "rgba(236,231,219,0.16)",
                lineWidth: 1,
                lineStyle: lwc.LineStyle.Dotted,
                axisLabelVisible: false,
                title: "",
              });
              lines.push(
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: config.color,
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                )
              );
              lines.push(
                chartApi.addSeries(
                  lwc.LineSeries,
                  {
                    color: "rgba(236,231,219,0.65)",
                    lineWidth: 1,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                  },
                  paneIndex
                )
              );
            } else {
              const rsiSeries = chartApi.addSeries(
                lwc.LineSeries,
                {
                  color: config.color,
                  lineWidth: 1,
                  priceLineVisible: false,
                  lastValueVisible: false,
                  crosshairMarkerVisible: false,
                },
                paneIndex
              );
              // 30/70 guides belong to the pane, not to a single indicator.
              for (const level of [30, 70]) {
                rsiSeries.createPriceLine({
                  price: level,
                  color: "rgba(236,231,219,0.16)",
                  lineWidth: 1,
                  lineStyle: lwc.LineStyle.Dotted,
                  axisLabelVisible: false,
                  title: "",
                });
              }
              lines.push(rsiSeries);
            }
            chartApi.panes()[paneIndex]?.setStretchFactor(0.22);
            for (const s of lines) createdSeries.push({ id: config.id, series: s });
            if (hist) createdSeries.push({ id: config.id, series: hist });
            paneGroups.push({ config, lines, hist });
            continue;
          }

          if (config.kind === "bb") {
            const base = {
              color: config.color,
              lineWidth: 1 as const,
              priceLineVisible: false,
              lastValueVisible: false,
              crosshairMarkerVisible: false,
            };
            const group = {
              config,
              upper: chartApi.addSeries(lwc.LineSeries, base),
              mid: chartApi.addSeries(lwc.LineSeries, {
                ...base,
                lineStyle: lwc.LineStyle.Dashed,
              }),
              lower: chartApi.addSeries(lwc.LineSeries, base),
            };
            createdSeries.push({ id: config.id, series: group.upper });
            createdSeries.push({ id: config.id, series: group.mid });
            createdSeries.push({ id: config.id, series: group.lower });
            bbGroups.push(group);
            continue;
          }

          const series = chartApi.addSeries(lwc.LineSeries, {
            color: config.color,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          });
          createdSeries.push({ id: config.id, series });
          overlays.push({ config, series });
        }
      } catch {
        // Chart stays usable without the optional overlays.
      }
      indicatorSeriesRef.current = createdSeries;
      // Current-value pills on the axis for every indicator (TV-style);
      // volume lives on a hidden scale so a label would dangle in space.
      for (const { id, series: s } of createdSeries) {
        const cfg = indicatorsRef.current.find((c) => c.id === id);
        if (cfg?.kind === "supertrend") continue;
        s.applyOptions({ lastValueVisible: true });
      }
      volumeSeriesRef.current = volumeSeries;
      overlaysRef.current = overlays;
      bbGroupsRef.current = bbGroups;
      paneGroupsRef.current = paneGroups;

      /**
       * Overlay pills share the price axis with the price's own label. Where
       * two would land within one pill's height of each other only the higher
       * one stays on the axis; the legend lists every value regardless.
       * Returns whether any pill changed, so the caller can re-check once the
       * scale has settled.
       */
      const pillShown = new Map<ISeriesApi<"Line">, boolean>();
      /** Latest value of each pill-bearing line. */
      const pillPrice = new Map<ISeriesApi<"Line">, number>();
      const reconcileAxisLabels = () => {
        const kept: number[] = [];
        const main = lastPriceRef.current;
        if (main != null) {
          const y = seriesRef.current?.priceToCoordinate(main);
          // The bar-close countdown sits one pill below the price label.
          if (y != null) kept.push(y, y + AXIS_LABEL_GAP);
        }
        const hidden = hiddenIdsRef.current;
        const lines: ISeriesApi<"Line">[] = [
          ...overlaysRef.current.filter((o) => !hidden.has(o.config.id)).map((o) => o.series),
          ...bbGroupsRef
            .current.filter((g) => !hidden.has(g.config.id))
            .flatMap((g) => [g.upper, g.mid, g.lower]),
        ];
        const pills: Array<{ line: ISeriesApi<"Line">; y: number }> = [];
        for (const line of lines) {
          const price = pillPrice.get(line);
          const y = price === undefined ? null : line.priceToCoordinate(price);
          if (y != null) pills.push({ line, y });
        }
        pills.sort((a, b) => a.y - b.y);
        let changed = false;
        for (const { line, y } of pills) {
          const show = kept.every((k) => Math.abs(k - y) >= AXIS_LABEL_GAP);
          if (show) kept.push(y);
          if (pillShown.get(line) !== show) {
            pillShown.set(line, show);
            line.applyOptions({ lastValueVisible: show });
            changed = true;
          }
        }
        return changed;
      };

      // ── Overlay canvas (drawing layer) ──────────────────────────────────
      const canvas = canvasRef.current;
      const draw = () => {
        // A frame scheduled before a timeframe switch can land after this
        // chart was torn down — its panes are gone by then.
        if (!canvas || chartRef.current !== chartApi) return;
        // A pill toggled here moves the scale's paint, so look once more on
        // the next frame with the scale settled.
        if (reconcileAxisLabels()) requestAnimationFrame(draw);
        // Pane 0 only — an RSI pane below it must not stretch the overlay.
        const pane = chartApi.paneSize(0);
        const plotWidth = Math.max(
          0,
          pane.width || container.clientWidth - chartApi.priceScale("right").width()
        );
        const plotHeight = Math.max(
          0,
          pane.height || container.clientHeight - chartApi.timeScale().height()
        );
        if (plotWidth === 0 || plotHeight === 0) return;

        const dpr = window.devicePixelRatio || 1;
        canvas.style.width = `${plotWidth}px`;
        canvas.style.height = `${plotHeight}px`;
        canvas.width = Math.round(plotWidth * dpr);
        canvas.height = Math.round(plotHeight * dpr);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // An alert being dragged follows the pointer from its live price — the
        // committed one only arrives through props once it is released.
        const alertDrag = alertDragRef.current;

        drawOverlay({
          ctx,
          width: plotWidth,
          height: plotHeight,
          chart: chartApi,
          series,
          drawings: drawingsRef.current,
          selectedId: selectedRef.current,
          hoverId: hoverIdRef.current,
          signalHover: signalHoverRef.current,
          theme: themeRef.current,
          marker: markerRef.current,
          boxBars,
          pending: pendingRef.current,
          brush: brushRef.current,
          alerts: alertDrag
            ? alertsRef.current.map((alert) =>
                alert.id === alertDrag.id
                  ? { ...alert, price: alertDrag.price }
                  : alert
              )
            : alertsRef.current,
          drag: dragRef.current,
          measure: measureRef.current ?? measureResultRef.current,
          hideDrawings: hideDrawingsRef.current,
          barTimes: barTimesRef.current,
          supertrends: stDrawRef.current,
          hiddenIndicatorIds: hiddenIdsRef.current,
        });
      };
      drawRef.current = draw;

      const scheduleDraw = () => {
        requestAnimationFrame(draw);
      };

      chartApi.timeScale().subscribeVisibleLogicalRangeChange(scheduleDraw);

      // Leaving the whole chart clears transient hover states (signal-box
      // labels, dimmed grips): the library stops reporting moves once the
      // pointer crosses the chart edge, so they would otherwise stay on.
      leaveHost = wrapperRef.current ?? container;
      onLeave = () => {
        let changed = false;
        if (signalHoverRef.current) {
          signalHoverRef.current = false;
          changed = true;
        }
        if (hoverIdRef.current) {
          hoverIdRef.current = null;
          changed = true;
        }
        if (changed) drawRef.current();
      };
      leaveHost.addEventListener("pointerleave", onLeave);

      // A draggable alert line shows its grab cursor while the pointer is on it.
      const grabCursor = (on: boolean) => {
        if (on) container.setAttribute("data-chart-grab", "");
        else container.removeAttribute("data-chart-grab");
      };
      /** Is the pointer on an alert line this chart lets the trader move? */
      const overAlertGrab = (param: {
        point?: { x: number; y: number };
        paneIndex?: number;
      }): boolean => {
        // Mid-drag the line may have moved out from under the pointer.
        if (alertDragRef.current) return true;
        if (
          !onAlertChangeRef.current ||
          !param.point ||
          (param.paneIndex ?? 0) !== 0
        ) {
          return false;
        }
        return (
          alertAtPrice(
            alertsRef.current,
            param.point.x,
            param.point.y,
            series,
            chartApi.paneSize(0).width -
              chartApi.priceScale("right").width() -
              120
          ) != null
        );
      };

      const onCrosshairMove = (param: {
        time?: unknown;
        point?: { x: number; y: number };
        paneIndex?: number;
      }) => {
        grabCursor(overAlertGrab(param));
        // Hover affordance: the mark under the pointer shows dimmed grips in
        // pan mode. Skip while dragging, drawing, or when marks are hidden.
        let nextHover: string | null = null;
        if (
          toolRef.current === "cursor" &&
          !hideDrawingsRef.current &&
          !dragRef.current &&
          param.point &&
          (param.paneIndex ?? 0) === 0
        ) {
          const pane = chartApi.paneSize(0);
          nextHover = hitTest(
            drawingsRef.current,
            param.point.x,
            param.point.y,
            pane.width,
            pane.height,
            chartApi,
            series,
            barTimesRef.current
          );
        }
        if (nextHover !== hoverIdRef.current) {
          hoverIdRef.current = nextHover;
          drawRef.current();
        }
        // The signal box keeps only its LONG/SHORT caption on screen; the
        // level numbers appear while the pointer is over the box itself.
        let nextSignalHover = false;
        const signalBox =
          markerRef.current && param.point && (param.paneIndex ?? 0) === 0 && !dragRef.current
            ? signalBoxGeometry(
                markerRef.current,
                boxBars,
                chartApi.paneSize(0).width,
                chartApi,
                series,
                barTimesRef.current
              )
            : null;
        if (signalBox && param.point) {
          const top = Math.min(signalBox.entryY, signalBox.stopY, signalBox.targetY);
          const bottom = Math.max(signalBox.entryY, signalBox.stopY, signalBox.targetY);
          nextSignalHover =
            param.point.x >= signalBox.left &&
            param.point.x <= signalBox.right &&
            param.point.y >= top &&
            param.point.y <= bottom;
        }
        if (nextSignalHover !== signalHoverRef.current) {
          signalHoverRef.current = nextSignalHover;
          drawRef.current();
        }
        const t = typeof param.time === "number" ? param.time : null;
        if (t !== selfSyncRef.current) {
          selfSyncRef.current = null;
          onCrosshairSyncRef.current?.(t);
        }
        const index = t == null ? null : (timeIndexRef.current.get(t) ?? null);
        setHoverIndex(index);
        const cb = onCrosshairRef.current;
        if (!cb) return;
        const bar = index == null ? undefined : barsRef.current[index];
        if (!bar) {
          cb(null);
          return;
        }
        cb({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        });
      };
      chartApi.subscribeCrosshairMove(onCrosshairMove);

      // Click-to-select in cursor mode.
      const onChartClick = (param: { point?: { x: number; y: number } }) => {
        if (toolRef.current !== "cursor") return;
        if (!param.point) {
          onSelectRef.current?.(null);
          return;
        }
        if (hideDrawingsRef.current) {
          onSelectRef.current?.(null);
          return;
        }
        const pane = chartApi.paneSize(0);
        const hit = hitTest(
          drawingsRef.current,
          param.point.x,
          param.point.y,
          pane.width,
          pane.height,
          chartApi,
          series,
          barTimesRef.current
        );
        onSelectRef.current?.(hit);
      };
      chartApi.subscribeClick(onChartClick);

      // Double-click a drawing → select it and open its editor.
      const onChartDblClick = (param: { point?: { x: number; y: number } }) => {
        if (!param.point || hideDrawingsRef.current) return;
        const pane = chartApi.paneSize(0);
        const hit = hitTest(
          drawingsRef.current,
          param.point.x,
          param.point.y,
          pane.width,
          pane.height,
          chartApi,
          series,
          barTimesRef.current
        );
        if (!hit) return;
        onSelectRef.current?.(hit);
        onEditDrawingRef.current?.(hit);
      };
      chartApi.subscribeDblClick(onChartDblClick);

      // Right-click → hand the position to the parent's context menu.
      // With a drawing tool armed, right-click also cancels it back to pan
      // (TradingView behaviour) so nothing draws by accident afterwards.
      const onChartContext = (event: MouseEvent) => {
        event.preventDefault();
        if (toolRef.current !== "cursor") {
          onToolChangeRef.current?.("cursor");
        }
        const rect = container.getBoundingClientRect();
        const price = series.coordinateToPrice(event.clientY - rect.top);
        onContextMenuRef.current?.({
          x: event.clientX,
          y: event.clientY,
          price: price == null ? null : (price as number),
        });
      };
      const menuHost = wrapperRef.current ?? container;
      menuHost.addEventListener("contextmenu", onChartContext);
      contextCleanupRef.current = () =>
        menuHost.removeEventListener("contextmenu", onChartContext);

      const resizeObserver = new ResizeObserver(scheduleDraw);
      resizeObserver.observe(container);

      // ── Data ─────────────────────────────────────────────────────────────
      try {
        const data = await fetchCandles(symbol, interval, limit, { priority });
        if (disposed) return;
        const rawBars: OhlcBar[] = data.candles.map((c) => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }));
        const bars = chartType === "heikin" ? heikinAshi(rawBars) : rawBars;
        // Empty future slots so projections can be drawn past the last candle.
        const step = INTERVAL_SECONDS[interval] ?? 14400;
        const lastTime = bars.length
          ? bars[bars.length - 1].time
          : Math.floor(Date.now() / 1000);
        futureRef.current = Array.from({ length: FUTURE_BARS }, (_, i) => ({
          time: (lastTime + step * (i + 1)) as UTCTimestamp,
        }));
        barsRef.current = bars;
        barTimesRef.current = bars.map((bar) => bar.time);
        timeIndexRef.current = new Map(bars.map((bar, i) => [bar.time, i]));
        rawBarsRef.current = rawBars;
        volumesRef.current = data.candles.map((c) => c.volume ?? 0);
        // The controlled replay prop (if any) is applied once the chart is ready.
        replayIndexRef.current = null;

        /** Render the series for the first `count` bars (null = all of them).
         *  Replay drives this with a moving count; the load path calls it once.
         *  `preserveView` (live refreshes) leaves the pan/zoom alone. */
        const applyChartData = (count: number | null, preserveView = false) => {
          const allBars = barsRef.current;
          const total = allBars.length;
          const visible = allBars.slice(0, count ?? total);
          const visibleRaw = rawBarsRef.current.slice(0, count ?? total);
          const volumes = volumesRef.current.slice(0, count ?? total);
          const future = futureRef.current;
          // Axis precision follows the coin's price magnitude, so PEPE-class
          // tokens get their significant digits instead of rounding to zero.
          const lastRaw = rawBarsRef.current[rawBarsRef.current.length - 1];
          const absPrice = Math.abs(lastRaw?.close ?? 1);
          const precision =
            absPrice >= 1 ? 2 : absPrice >= 0.01 ? 4 : absPrice >= 0.0001 ? 6 : 8;
          series.applyOptions({
            priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
          });

          const closes = visible.map((b) => b.close);
          const legendEntries: LegendSeries[] = [];

          if (chartType === "line" || chartType === "area") {
            (series as ISeriesApi<"Line">).setData([
              ...visible.map((b) => ({ time: b.time as UTCTimestamp, value: b.close })),
              ...future,
            ]);
          } else if (chartType === "bars") {
            (series as ISeriesApi<"Bar">).setData([
              ...visible.map((b) => ({ ...b, time: b.time as UTCTimestamp })),
              ...future,
            ]);
          } else {
            (series as ISeriesApi<"Candlestick">).setData([
              ...visible.map((b) => ({ ...b, time: b.time as UTCTimestamp })),
              ...future,
            ]);
          }

          if (volumeSeriesRef.current) {
            volumeSeriesRef.current.setData(
              visibleRaw.map((c, i) => ({
                time: c.time as UTCTimestamp,
                value: volumes[i],
                color:
                  c.close >= c.open
                    ? "rgba(52,211,153,0.3)"
                    : "rgba(248,113,113,0.3)",
              }))
            );
            legendEntries.push({
              id: "volume",
              label: "Vol",
              color: chartTheme().text,
              values: [visibleRaw.map((_, i) => volumes[i] ?? null)],
            });
          }

          for (const { config, series: overlay } of overlaysRef.current) {
            let values: (number | null)[];
            let label: string;
            if (config.kind === "sma") {
              values = sma(closes, config.period);
              label = `SMA ${config.period}`;
            } else if (config.kind === "wma") {
              values = wmaCalc(closes, config.period);
              label = `WMA ${config.period}`;
            } else if (config.kind === "vwap") {
              values = vwapCalc(
                visible.map((b, i) => ({ ...b, volume: volumes[i] ?? 0 }))
              );
              label = "VWAP";
            } else {
              values = ema(closes, config.period);
              label = `EMA ${config.period}`;
            }
            const points = linePoints(visible, values);
            overlay.setData(points);
            const latest = lastValue(values);
            if (latest != null) pillPrice.set(overlay, latest);
            legendEntries.push({
              id: config.id,
              label,
              color: config.color,
              values: [values],
            });
          }

          for (const { config, upper, mid, lower } of bbGroupsRef.current) {
            const bands = bollinger(closes, config.period, 2);
            upper.setData(linePoints(visible, bands.upper));
            mid.setData(linePoints(visible, bands.mid));
            lower.setData(linePoints(visible, bands.lower));
            const bandsLast = [bands.upper, bands.mid, bands.lower].map(lastValue);
            [upper, mid, lower].forEach((line, i) => {
              const latest = bandsLast[i];
              if (latest != null) pillPrice.set(line, latest);
            });
            legendEntries.push({
              id: config.id,
              label: `BB ${config.period}`,
              color: config.color,
              values: [bands.upper, bands.mid, bands.lower],
            });
          }

          const stDraw: SupertrendDraw[] = [];
          for (const config of indicatorsRef.current) {
            if (config.kind !== "supertrend") continue;
            const mult = config.multiplier ?? 3.5;
            const st = supertrendCalc(visible, config.period, mult);
            stDraw.push({
              id: config.id,
              color: config.color,
              times: visible.map((b) => b.time),
              line: st.line,
              direction: st.direction,
            });
            legendEntries.push({
              id: config.id,
              label: indicatorLabel(config),
              color: config.color,
              values: [st.line],
            });
          }
          stDrawRef.current = stDraw;

          for (const { config, lines, hist } of paneGroupsRef.current) {
            if (config.kind === "mfi") {
              const values = mfiCalc(
                visible.map((b, i) => ({ ...b, volume: volumes[i] ?? 0 })),
                config.period
              );
              lines[0]?.setData(linePoints(visible, values));
              legendEntries.push({
                id: config.id,
                label: `MFI ${config.period}`,
                color: config.color,
                values: [values],
              });
            } else if (config.kind === "obv") {
              const values = obvCalc(
                visible.map((b, i) => ({ ...b, volume: volumes[i] ?? 0 }))
              );
              lines[0]?.setData(linePoints(visible, values));
              legendEntries.push({
                id: config.id,
                label: "OBV",
                color: config.color,
                values: [values],
              });
            } else if (config.kind === "stoch") {
              const out = stochastic(visible, config.period, 3, 3);
              lines[0]?.setData(linePoints(visible, out.k));
              lines[1]?.setData(linePoints(visible, out.d));
              legendEntries.push({
                id: config.id,
                label: `Stoch ${config.period}`,
                color: config.color,
                values: [out.k, out.d],
              });
            } else if (config.kind === "atr") {
              const values = atrCalc(visible, config.period);
              lines[0]?.setData(linePoints(visible, values));
              legendEntries.push({
                id: config.id,
                label: `ATR ${config.period}`,
                color: config.color,
                values: [values],
              });
            } else if (config.kind === "macd") {
              const out = macdCalc(closes);
              lines[0]?.setData(linePoints(visible, out.macd));
              lines[1]?.setData(linePoints(visible, out.signal));
              hist?.setData(
                visible
                  .map((bar, i) => ({
                    time: bar.time as UTCTimestamp,
                    value: out.hist[i],
                    color:
                      (out.hist[i] ?? 0) >= 0
                        ? "rgba(52,211,153,0.55)"
                        : "rgba(248,113,113,0.55)",
                  }))
                  .filter((d): d is { time: UTCTimestamp; value: number; color: string } => d.value != null)
              );
              legendEntries.push({
                id: config.id,
                label: "MACD",
                color: config.color,
                values: [out.macd, out.signal, out.hist],
              });
            } else {
              const values = rsi(closes, config.period);
              lines[0]?.setData(linePoints(visible, values));
              legendEntries.push({
                id: config.id,
                label: `RSI ${config.period}`,
                color: config.color,
                values: [values],
              });
            }
          }

          legendRef.current = { bars: visible, entries: legendEntries };
          setLegendView(legendRef.current);

          // The overlay canvas paints Supertrend; keep it in sync on live
          // refreshes too (preserveView returns before the viewport reset).
          scheduleDraw();
          if (preserveView) return;
          if (count == null) {
            let from = Math.max(0, total - visibleBars);
            // A preview of a signal opens on the candle that fired it when
            // the default view would leave its box off-screen to the left.
            const firedAt = markerRef.current;
            if (revealSignal && firedAt) {
              const signalIndex = barIndexAt(barTimesRef.current, firedAt.t);
              if (signalIndex < from + boxBars + 2) {
                from = Math.max(0, signalIndex - Math.round(visibleBars * 0.45));
              }
            }
            chartApi.timeScale().setVisibleLogicalRange({
              from,
              to: from + visibleBars + defaultViewRoom(chartApi, container, visibleBars, boxBars, markerRef.current != null),
            });
          } else {
            // Keep the replay bar near the right edge of the view.
            chartApi.timeScale().setVisibleLogicalRange({
              from: Math.max(0, count - visibleBars),
              to: count + Math.min(FUTURE_BARS, 14),
            });
          }

          const last = visible[visible.length - 1];
          lastPriceRef.current = last?.close ?? null;
          if (last) onLastCloseRef.current?.(last.close);
          setHoverIndex(null);
          scheduleDraw();
        };
        applyChartDataRef.current = (count, preserveView) =>
          applyChartData(count, preserveView);

        /** Re-fetch the series (cache busted) and re-render in place — the
         *  live-price heartbeat. Pan/zoom and replay state are preserved. */
        const refreshData = async () => {
          try {
            bustCandles(symbol, interval);
            const fresh = await fetchCandles(symbol, interval, limit, { priority });
            if (disposed) return;
            rawBarsRef.current = fresh.candles.map((c) => ({
              time: c.time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
            }));
            volumesRef.current = fresh.candles.map((c) => c.volume ?? 0);
            barsRef.current =
              chartType === "heikin"
                ? heikinAshi(rawBarsRef.current)
                : rawBarsRef.current;
            barTimesRef.current = barsRef.current.map((bar) => bar.time);
            timeIndexRef.current = new Map(
              barsRef.current.map((bar, i) => [bar.time, i])
            );
            applyChartData(replayIndexRef.current, true);
          } catch {
            // Backend hiccup — the next tick retries.
          }
        };
        refreshRef.current = refreshData;

        if (barsRef.current.length === 0) {
          setStatus("empty");
          return;
        }
        applyChartData(null);

        setStatus("ready");
      } catch (err) {
        if (!disposed) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
          setStatus("error");
        }
      }
    };

    // A grid of cards can hold dozens of charts — only spin up the ones the
    // reader can actually see.
    if (lazy) {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer?.disconnect();
          observer = null;
          void start();
        },
        { rootMargin: "400px" }
      );
      observer.observe(container);
    } else {
      void start();
    }

    return () => {
      disposed = true;
      if (leaveHost && onLeave) leaveHost.removeEventListener("pointerleave", onLeave);
      contextCleanupRef.current?.();
      observer?.disconnect();
      chartRef.current = null;
      seriesRef.current = null;
      priceLineRef.current = null;
      drawRef.current = () => {};
      chart?.remove();
    };
  }, [
    symbol,
    interval,
    limit,
    visibleBars,
    boxBars,
    lazy,
    chartType,
    indicatorKey,
    attempt,
    priority,
    revealSignal,
  ]);

  // ── Drawing interactions ─────────────────────────────────────────────────
  /** Magnet mode — snap a price to the nearest OHLC of the bar at `seconds`. */
  const snapToOhlc = useCallback((seconds: number, price: number): number => {
    if (!magnetRef.current) return price;
    const index = timeIndexRef.current.get(seconds);
    const bar = index == null ? undefined : barsRef.current[index];
    if (!bar) return price;
    let best = bar.open;
    for (const level of [bar.high, bar.low, bar.close]) {
      if (Math.abs(level - price) < Math.abs(best - price)) best = level;
    }
    return best;
  }, []);

  /**
   * Time under a plot x. Past the edges, `coordinateToTime` gives nothing —
   * pin to the first loaded bar or the last future slot so drags keep tracking.
   */
  const timeFromX = useCallback((chart: IChartApi, x: number): number | null => {
    const time = chart.timeScale().coordinateToTime(x);
    if (time != null) {
      if (typeof time === "number") return time;
      if (typeof time === "string") {
        const ms = Date.parse(time);
        return Number.isNaN(ms) ? null : ms / 1000;
      }
      return null;
    }
    const times = barTimesRef.current;
    if (times.length === 0) return null;
    const lastFuture = futureRef.current[futureRef.current.length - 1];
    return x <= 0 ? times[0] : (lastFuture?.time ?? times[times.length - 1]);
  }, []);

  const pointFromEvent = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>): DrawingPoint | null => {
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!chart || !series || !canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const rawX = event.clientX - rect.left;
      const y = Math.max(0, Math.min(rect.height - 1, event.clientY - rect.top));
      const seconds = timeFromX(chart, rawX);
      const rawPrice = series.coordinateToPrice(y);
      if (seconds == null || rawPrice == null) return null;
      return { t: seconds, p: snapToOhlc(seconds, rawPrice) };
    },
    [snapToOhlc, timeFromX]
  );

  /** Persist a shape and drop back to pan mode. */
  const commit = useCallback(
    (type: DrawingType, points: DrawingPoint[], text?: string): string | null => {
      // Two anchors on the same spot would store an invisible shape.
      const twoPoint =
        type === "trendline" ||
        type === "ray" ||
        type === "extline" ||
        type === "rect" ||
        type === "fib" ||
        type === "arrow" ||
        type === "ellipse" ||
        type === "longpos" ||
        type === "shortpos";
      if (
        twoPoint &&
        points.length >= 2 &&
        points[0] &&
        points[1] &&
        points[0].t === points[1].t &&
        points[0].p === points[1].p
      ) {
        return null;
      }
      let finalPoints = points;
      if (type === "longpos" || type === "shortpos") {
        // TV's position tool: entry where drawn, stop 1% away, target 2R,
        // spanning the dragged time range. A click (no drag) still gets a
        // usable box — default to 15 bars wide.
        const [start, end] = points;
        const dir = type === "longpos" ? 1 : -1;
        const risk = Math.abs(start.p) * 0.01 || 0.01;
        const step = INTERVAL_SECONDS[interval] ?? 14400;
        const t1 = Math.min(start.t, end.t);
        const dragged = end.t - start.t > step / 2;
        // A click gets a box spanning a quarter of the visible range, so it
        // reads at any zoom level.
        const t2 = dragged
          ? Math.max(start.t, end.t)
          : t1 + Math.max(5, Math.round(visibleBars * 0.25)) * step;
        finalPoints = [
          { t: t1, p: start.p },
          { t: t2, p: start.p - dir * risk },
          { t: t2, p: start.p + dir * risk * 2 },
        ];
      }
      const id = addDrawing({
        type,
        points: finalPoints,
        color: colorRef.current,
        width: widthRef.current,
        style: styleRef.current,
        text,
      });
      onToolChangeRef.current?.("cursor");
      return id;
    },
    [addDrawing, interval, visibleBars]
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const active = toolRef.current;
      if (active === "cursor") return;
      const point = pointFromEvent(event);
      if (!point) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const rect = event.currentTarget.getBoundingClientRect();
      const px = { x: event.clientX - rect.left, y: event.clientY - rect.top };

      if (active === "alert") {
        onAlertCreateRef.current?.(point.p);
        onToolChangeRef.current?.("cursor");
        return;
      }

      if (
        active === "hline" ||
        active === "vline" ||
        active === "hray" ||
        active === "crossline"
      ) {
        commit(active, [point]);
        onSelectRef.current?.(null);
        return;
      }

      if (active === "text") {
        const id = commit("text", [point], "Note");
        if (id) onSelectRef.current?.(id);
        return;
      }

      if (active === "note") {
        const id = commit("note", [point], "Note");
        if (id) onSelectRef.current?.(id);
        return;
      }

      if (active === "brush") {
        brushRef.current = [point];
        drawRef.current();
        return;
      }

      if (active === "measure") {
        measureResultRef.current = null;
        measureRef.current = { start: point, current: point };
        drawRef.current();
        return;
      }

      const pending = pendingRef.current;
      if (!pending) {
        pendingRef.current = {
          type: active,
          start: point,
          current: point,
          startPx: px,
          currentPx: px,
        };
        drawRef.current();
        return;
      }

      if (pending.type === active) {
        commit(active, [pending.start, point]);
        pendingRef.current = null;
        onSelectRef.current?.(null);
        drawRef.current();
      }
    },
    [commit, pointFromEvent]
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (toolRef.current === "cursor") return;
      const point = pointFromEvent(event);
      if (!point) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const px = { x: event.clientX - rect.left, y: event.clientY - rect.top };

      // The drawing canvas swallows pointer events while a tool is armed, so
      // lightweight-charts never sees the move — drive its crosshair here.
      const liveChart = chartRef.current;
      const liveSeries = seriesRef.current;
      if (liveChart && liveSeries) {
        liveChart.setCrosshairPosition(point.p, point.t as UTCTimestamp, liveSeries);
      }
      const hovered = timeIndexRef.current.get(point.t);
      setHoverIndex(hovered ?? null);

      if (brushRef.current) {
        const last = brushRef.current[brushRef.current.length - 1];
        if (!last || last.t !== point.t || last.p !== point.p) {
          brushRef.current = [...brushRef.current, point];
        }
        drawRef.current();
        return;
      }

      if (measureRef.current) {
        measureRef.current = { ...measureRef.current, current: point };
        drawRef.current();
        return;
      }

      const pending = pendingRef.current;
      if (pending) {
        pendingRef.current = { ...pending, current: point, currentPx: px };
        drawRef.current();
      }
    },
    [pointFromEvent]
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (brushRef.current && brushRef.current.length > 1) {
        commit("brush", brushRef.current);
      }
      brushRef.current = null;

      // The measure readout freezes on release and stays until the next
      // click or tool switch — TradingView behaviour.
      if (measureRef.current) {
        const m = measureRef.current;
        measureRef.current = null;
        const moved =
          Math.abs(m.current.t - m.start.t) > 0 || Math.abs(m.current.p - m.start.p) > 0;
        if (moved) measureResultRef.current = m;
      }

      // A drag commits on release; a stationary click leaves the shape pending
      // so a second click can finish it.
      const pending = pendingRef.current;
      if (pending) {
        const moved = Math.hypot(
          pending.currentPx.x - pending.startPx.x,
          pending.currentPx.y - pending.startPx.y
        );
        if (moved > 4) {
          commit(pending.type, [pending.start, pending.current]);
          pendingRef.current = null;
          onSelectRef.current?.(null);
        }
      }
      drawRef.current();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [commit]
  );

  /**
   * Capture-phase pointerdown on the wrapper.
   *
   * lightweight-charts swallows pointer events on its own canvas, so a
   * listener there would never see a click on a drawing. Running in the capture
   * phase lets us claim the gesture before the chart starts panning — and only
   * when something is actually hit, so empty-space drags still pan.
   */
  const handleOverlayPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (toolRef.current !== "cursor") return;
      // Any click in pan mode dismisses a frozen measure readout.
      if (measureResultRef.current) {
        measureResultRef.current = null;
        drawRef.current();
      }
      if (hoverIdRef.current) {
        hoverIdRef.current = null;
        drawRef.current();
      }
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!chart || !series || !canvas) return;

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

      const paneSize = chart.paneSize(0);
      // Hidden marks must not be selectable or draggable behind the eye toggle;
      // price alert lines are independent of that toggle and stay live.
      const hitId = hideDrawingsRef.current
        ? null
        : hitTest(
            drawingsRef.current,
            x,
            y,
            paneSize.width,
            paneSize.height,
            chart,
            series,
            barTimesRef.current
          );
      if (!hitId) {
        // No annotation under the pointer — a price alert line is next, on
        // charts that let the trader move it.
        if (!onAlertChangeRef.current) return;
        const alert = alertAtPrice(
          alertsRef.current,
          x,
          y,
          series,
          rect.width - chart.priceScale("right").width() - 120
        );
        if (!alert) return;

        event.stopPropagation();
        event.preventDefault();
        const price = series.coordinateToPrice(y);
        if (price == null) return;
        alertDragRef.current = {
          id: alert.id,
          start: price,
          startY: y,
          price: alert.price,
          moved: false,
          prevCursor: document.body.style.cursor,
        };
        // The pointer can leave the chart mid-drag; keep the grab cursor on.
        document.body.style.cursor = "ns-resize";
        drawRef.current();
        return;
      }
      const drawing = drawingsRef.current.find((d) => d.id === hitId);
      if (!drawing) return;

      event.stopPropagation();
      event.preventDefault();
      onSelectRef.current?.(hitId);

      if (drawing.locked) return;

      const time = chart.timeScale().coordinateToTime(x);
      const price = series.coordinateToPrice(y);
      const seconds =
        typeof time === "number"
          ? time
          : typeof time === "string"
            ? Date.parse(time) / 1000
            : null;
      if (seconds == null || price == null) return;

      dragRef.current = {
        id: drawing.id,
        type: drawing.type,
        pointIndex: hitHandle(drawing, x, y, chart, series, barTimesRef.current),
        originPoints: drawing.points.map((p) => ({ ...p })),
        points: drawing.points.map((p) => ({ ...p })),
        start: { t: seconds, p: price },
        moved: false,
      };
      drawRef.current();
    },
    []
  );

  // Drag tracking runs on window so the pointer can leave the canvas.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      const alertDrag = alertDragRef.current;
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!(drag || alertDrag) || !chart || !series || !canvas) return;

      const rect = canvas.getBoundingClientRect();
      const rawX = event.clientX - rect.left;
      const y = Math.max(0, Math.min(rect.height - 1, event.clientY - rect.top));
      // An alert line moves in price only — no time lookup needed for it.
      if (alertDrag) {
        const price = series.coordinateToPrice(y);
        if (price == null) return;
        alertDrag.price = price;
        // A click that merely trembles leaves the alert where it was.
        alertDrag.moved ||= Math.abs(y - alertDrag.startY) >= 2;
        drawRef.current();
        return;
      }
      if (!drag) return;
      const seconds = timeFromX(chart, rawX);
      const price = series.coordinateToPrice(y);
      if (seconds == null || price == null) return;

      if (drag.pointIndex >= 0) {
        const snapped = snapToOhlc(seconds, price);
        drag.points = drag.points.map((pt, i) =>
          i === drag.pointIndex ? { t: seconds, p: snapped } : pt
        );
      } else {
        const dt = seconds - drag.start.t;
        const dp = price - drag.start.p;
        drag.points = drag.originPoints.map((pt) => ({
          t: pt.t + dt,
          p: pt.p + dp,
        }));
      }
      drag.moved = true;
      drawRef.current();
    };

    const onUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.moved) updateDrawingRef.current?.(drag.id, { points: drag.points });
      // The alert commits its price on release; the parent hands it back
      // through `alerts`.
      const alertDrag = alertDragRef.current;
      alertDragRef.current = null;
      if (alertDrag) {
        document.body.style.cursor = alertDrag.prevCursor;
        if (alertDrag.moved) {
          onAlertChangeRef.current?.(alertDrag.id, roundPrice(alertDrag.price));
        }
      }
      drawRef.current();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [snapToOhlc, timeFromX]);

  // Follow the theme: axis text, rules and grid come from the active tokens,
  // and the overlay repaints with them.
  useEffect(() => {
    const apply = () => {
      const theme = chartTheme();
      themeRef.current = theme;
      chartRef.current?.applyOptions({
        layout: { textColor: theme.text },
        grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
        rightPriceScale: { borderColor: theme.axis },
        timeScale: { borderColor: theme.axis },
      });
      drawRef.current();
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, [status]);

  const toggleIndicator = (id: string) => onToggleIndicatorRef.current?.(id);

  const interactive = tool !== "cursor";

  return (
    <div
      ref={wrapperRef}
      className={cn("relative w-full select-none", className)}
      style={{ height: height === "full" ? "100%" : height }}
      onPointerDownCapture={handleOverlayPointerDown}
    >
      <div ref={containerRef} className="absolute inset-0" />
      <div
        ref={countdownRef}
        aria-hidden="true"
        className="pointer-events-none absolute z-20 hidden rounded-bl px-1.5 font-mono text-xs font-medium leading-[18px] text-primary-foreground"
      />
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label={`${symbol} drawing layer`}
        className={cn(
          "absolute left-0 top-0 z-10 touch-none",
          interactive ? "cursor-crosshair" : "pointer-events-none"
        )}
      />
      {status === "ready" && legendView && legendView.bars.length > 0 && (
        <ChartLegend
          symbol={symbol}
          interval={interval}
          chartType={chartType}
          priceScaleMode={priceScaleMode}
          legend={legendView}
          hoverIndex={hoverIndex}
          hiddenIds={hiddenIndicatorIds}
          onToggle={toggleIndicator}
          showEntries={!compactLegend}
        />
      )}
      {status === "loading" && (
        <div role="status" className="absolute inset-0 overflow-hidden">
          {/* Placeholder candles: the shape of what is on its way. */}
          <div
            aria-hidden="true"
            className="absolute inset-x-3 bottom-8 top-6 flex animate-pulse items-end gap-1.5 opacity-30"
          >
            {[38, 52, 44, 61, 47, 70, 58, 64, 51, 73, 66, 60, 78, 69, 74].map((h, i) => (
              <span
                key={i}
                className="flex-1 rounded-sm bg-muted-foreground"
                style={{ height: `${h}%` }}
              />
            ))}
          </div>
          <span className="sr-only">Loading {symbol} chart</span>
        </div>
      )}
      {status === "error" && (
        <div role="alert" className="absolute inset-0 grid place-items-center px-4 text-center">
          <div className="flex flex-col items-center gap-1.5">
            <p className="text-[13px] font-medium text-foreground">Chart unavailable</p>
            <p className="max-w-xs text-xs break-words text-muted-foreground">
              {errorMsg ?? "The candles could not be loaded."}
            </p>
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setStatus("loading");
                setAttempt((n) => n + 1);
              }}
              className="mt-1 h-7 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors ease-soft hover:bg-accent"
            >
              Retry
            </button>
          </div>
        </div>
      )}
      {status === "empty" && (
        <div className="absolute inset-0 grid place-items-center px-4 text-center">
          <p className="text-[13px] text-muted-foreground">
            No {interval} candles for {symbol} yet
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * The chart's readout: the bar under the crosshair (or the newest one) and
 * one line per indicator, each with an eye that hides or shows it.
 */
function ChartLegend({
  symbol,
  interval,
  chartType,
  priceScaleMode,
  legend,
  hoverIndex,
  hiddenIds,
  onToggle,
  showEntries = true,
}: {
  symbol: string;
  interval: string;
  chartType: ChartType;
  priceScaleMode: PriceScaleMode;
  legend: LegendData;
  /** Bar index under the crosshair; null falls back to the newest bar. */
  hoverIndex: number | null;
  hiddenIds: string[];
  onToggle: (id: string) => void;
  /** False on previews: the indicator lines are left out to keep the chart clear. */
  showEntries?: boolean;
}) {
  const index =
    hoverIndex != null && hoverIndex < legend.bars.length
      ? hoverIndex
      : legend.bars.length - 1;
  const bar = legend.bars[index];
  const prev = legend.bars[index - 1];
  const changePct =
    prev && prev.close !== 0 ? ((bar.close - prev.close) / prev.close) * 100 : null;
  const rising = bar.close >= bar.open;
  /** Newest non-null value of one series. */
  const lastOf = (arr: (number | null)[]): number | null => {
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i];
    return null;
  };
  const fmt = (entry: LegendSeries, value: number | null) =>
    value == null ? "—" : entry.id === "volume" ? formatCompact(value) : formatPrice(value);
  return (
    <div className="pointer-events-none absolute left-2.5 top-2 z-20 max-w-[calc(100%-5.5rem)] space-y-0.5 font-mono text-xs leading-4">
      <div className="flex items-baseline gap-1.5">
        <span className="text-xs font-medium text-foreground">{symbol}</span>
        <span className="uppercase text-muted-foreground">{interval}</span>
        {chartType === "heikin" && <span className="uppercase text-muted-foreground">· HA</span>}
        {priceScaleMode !== "normal" && (
          <span className="uppercase text-muted-foreground">· {priceScaleMode}</span>
        )}
      </div>
      <div className={cn("flex flex-wrap gap-x-2", rising ? "text-profit/90" : "text-loss/90")}>
        <span>O {formatPrice(bar.open)}</span>
        <span>H {formatPrice(bar.high)}</span>
        <span>L {formatPrice(bar.low)}</span>
        <span>C {formatPrice(bar.close)}</span>
        {changePct != null && (
          <span>
            {changePct >= 0 ? "+" : ""}
            {changePct.toFixed(2)}%
          </span>
        )}
      </div>
      {showEntries ? (
        legend.entries.map((entry, i) => {
          const values = entry.values.map((arr) => fmt(entry, arr[index])).join(" / ");
          const hidden = hiddenIds.includes(entry.id);
          return (
            <div
              key={i}
              className={cn("flex items-center gap-1", hidden && "opacity-40")}
              style={{ color: entry.color }}
            >
              <span>
                {entry.label} {values}
              </span>
              <button
                type="button"
                onClick={() => onToggle(entry.id)}
                aria-label={hidden ? `Show ${entry.label}` : `Hide ${entry.label}`}
                title={hidden ? `Show ${entry.label}` : `Hide ${entry.label}`}
                aria-pressed={!hidden}
                className="pointer-events-auto rounded p-px text-current opacity-60 transition-opacity hover:opacity-100"
              >
                {hidden ? (
                  <IconEyeOff className="h-3 w-3" />
                ) : (
                  <IconEye className="h-3 w-3" />
                )}
              </button>
            </div>
          );
        })
      ) : legend.entries.length > 0 ? (
        // Previews keep the values but drop the per-line layout: one clipped line.
        <div className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">
          {legend.entries
            .map((entry) => `${entry.label} ${entry.values.map((arr) => fmt(entry, lastOf(arr))).join("/")}`)
            .join(" · ")}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Empty bars to show right of the newest candle when the chart first opens:
 * normally a little breathing room, but on a chart that carries a signal box
 * enough for a fresh signal's box to open into, clear of the price scale that
 * is painted over the plot's right edge.
 */
function defaultViewRoom(
  chart: IChartApi,
  container: HTMLElement,
  visibleBars: number,
  boxBars: number,
  hasSignal: boolean
): number {
  // A chart that has only just applied its data has not painted the scale's
  // labels yet, so its width reads 0 — assume a typical one.
  const keepOut = (chart.priceScale("right").width() || PRICE_SCALE_WIDTH) + 10;
  const plotWidth = chart.paneSize(0).width || container.clientWidth;
  if (!hasSignal || plotWidth <= keepOut) return Math.min(FUTURE_BARS, 14);
  // The view spreads `visibleBars + room` bars over the plot, so the space
  // past the last bar is `room` bars' worth minus the scale overlay.
  const reserve = keepOut / plotWidth;
  return Math.ceil((boxBars + reserve * visibleBars) / (1 - reserve));
}

/**
 * Pixel geometry of the signal box: it opens on the candle the signal fired
 * in and runs `boxBars` bars to the right, clipped short of the price scale.
 * Null when no part of it is on screen.
 */
function signalBoxGeometry(
  marker: ChartMarker,
  boxBars: number,
  width: number,
  chart: IChartApi,
  series: ISeriesApi<SeriesType>,
  barTimes?: readonly number[]
): (PositionBox & { anchor: number }) | null {
  // Snap to the candle rather than the exact moment, so the box opens on the
  // same candle on every timeframe — wall-clock interpolation would park a
  // signal between two daily bars.
  const anchorX =
    barTimes && barTimes.length > 0
      ? chart.timeScale().logicalToCoordinate(barIndexAt(barTimes, marker.t) as Logical)
      : chart.timeScale().timeToCoordinate(marker.t as UTCTimestamp);
  const entryY = series.priceToCoordinate(marker.p);
  const stopY = series.priceToCoordinate(marker.stop);
  const targetY = series.priceToCoordinate(marker.target);
  if (anchorX == null || entryY == null || stopY == null || targetY == null) {
    return null;
  }
  const anchor = anchorX as number;
  const left = Math.max(0, anchor);
  const right = Math.min(
    anchor + boxBars * chart.timeScale().options().barSpacing,
    width - chart.priceScale("right").width() - 10
  );
  if (right - left < 8) return null;
  return { left, right, anchor, entryY, stopY, targetY };
}

/**
 * The alert under the pointer — its line, or the price tag riding above it at
 * the right edge — nearest first. `tagLeft` is where that tag zone begins.
 */
function alertAtPrice(
  alerts: PriceAlert[],
  x: number,
  y: number,
  series: ISeriesApi<SeriesType>,
  tagLeft: number
): PriceAlert | null {
  let best: PriceAlert | null = null;
  let bestDistance = 6;
  for (const alert of alerts) {
    const lineY = series.priceToCoordinate(alert.price);
    if (lineY == null) continue;
    const distance = Math.abs((lineY as number) - y);
    const onTag =
      x >= tagLeft &&
      y >= (lineY as number) - 18 &&
      y <= (lineY as number) + 6;
    if (distance <= bestDistance || onTag) {
      bestDistance = distance;
      best = alert;
    }
  }
  return best;
}

/** A price as dropped, rounded to the decimals the chart shows it with. */
function roundPrice(price: number): number {
  const factor = 10 ** priceDecimals(price);
  return Math.round(price * factor) / factor;
}

/**
 * Nearest drawing to a click, within a few pixels. Used to select an
 * annotation in cursor mode so it can be deleted.
 */
function hitTest(
  drawings: Drawing[],
  x: number,
  y: number,
  width: number,
  height: number,
  chart: IChartApi,
  series: ISeriesApi<SeriesType>,
  barTimes?: readonly number[]
): string | null {
  let best: string | null = null;
  let bestDistance = 10;

  const toX = (t: number): number | null => timeToX(chart, t, barTimes);
  // timeToX clamps anchors outside the series to the first/last bar, so a
  // shape drawn on 1D and viewed on 4H (a 6x shorter wall-clock window) would
  // collapse onto the left edge. Shapes anchored entirely before the loaded
  // history — or past the future slots — are skipped rather than parked on an
  // edge; anchors in the future whitespace stay valid projections.
  const firstBar = barTimes && barTimes.length > 0 ? barTimes[0] : null;
  const horizon = futureHorizon(barTimes);
  const inLoadedRange = (t: number): boolean =>
    firstBar == null || (t >= firstBar && (horizon == null || t <= horizon));
  // Horizontal shapes are anchored to a price, not a bar, so they stay valid
  // at any zoom level and must never be dropped by the range check.
  const needsTime = (d: Drawing): boolean => d.type !== "hline" && d.type !== "hray";
  const toY = (p: number): number | null => {
    const c = series.priceToCoordinate(p);
    return c == null ? null : (c as number);
  };

  for (const d of drawings) {
    // Off-window shapes are not drawn, so they must not be selectable either.
    if (needsTime(d) && !d.points.some((point) => inLoadedRange(point.t))) continue;
    if (d.type === "crossline") {
      const pt = d.points[0];
      if (!pt) continue;
      const px = toX(pt.t);
      const py = toY(pt.p);
      if (px == null || py == null) continue;
      const distance = Math.min(Math.abs(px - x), Math.abs(py - y));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "arrow") {
      const pts = d.points
        .map((p) => ({ x: toX(p.t), y: toY(p.p) }))
        .filter((p): p is { x: number; y: number } => p.x != null && p.y != null);
      let distance = Infinity;
      for (let i = 1; i < pts.length; i++) {
        distance = Math.min(distance, distanceToSegment(x, y, pts[i - 1], pts[i]));
      }
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "ellipse") {
      const [a, b] = d.points;
      if (!a || !b) continue;
      const x1 = toX(a.t);
      const y1 = toY(a.p);
      const x2 = toX(b.t);
      const y2 = toY(b.p);
      if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      let distance = Infinity;
      for (let i = 0; i < 24; i++) {
        const angle = (i / 24) * Math.PI * 2;
        distance = Math.min(
          distance,
          Math.hypot(cx + rx * Math.cos(angle) - x, cy + ry * Math.sin(angle) - y)
        );
      }
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "longpos" || d.type === "shortpos") {
      const [entryPt, stopPt, targetPt] = d.points;
      if (!entryPt || !stopPt || !targetPt) continue;
      const x1 = toX(entryPt.t);
      const x2 = toX(stopPt.t);
      const entryY = toY(entryPt.p);
      const stopY = toY(stopPt.p);
      const targetY = toY(targetPt.p);
      if (x1 == null || x2 == null || entryY == null || stopY == null || targetY == null) continue;
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      let distance = Infinity;
      if (x >= left - 3 && x <= right + 3) {
        distance = Math.min(
          Math.abs(entryY - y),
          Math.abs(stopY - y),
          Math.abs(targetY - y)
        );
      }
      for (const pt of d.points) {
        const px = toX(pt.t);
        const py = toY(pt.p);
        if (px == null || py == null) continue;
        distance = Math.min(distance, Math.hypot(px - x, py - y));
      }
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "vline") {
      const px = toX(d.points[0]?.t ?? 0);
      if (px == null) continue;
      const distance = Math.abs(px - x);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "hray") {
      const pt = d.points[0];
      if (!pt) continue;
      const px = toX(pt.t);
      const py = toY(pt.p);
      if (px == null || py == null) continue;
      let distance = Infinity;
      if (x >= px - 3) distance = Math.abs(py - y);
      distance = Math.min(distance, Math.hypot(px - x, py - y));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "extline") {
      const [a, b] = d.points;
      if (!a || !b) continue;
      const x1 = toX(a.t);
      const y1 = toY(a.p);
      const x2 = toX(b.t);
      const y2 = toY(b.p);
      if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const length = Math.hypot(dx, dy);
      if (length < 0.5) continue;
      const scale = ((width + height) * 2) / length;
      const distance = distanceToSegment(
        x,
        y,
        { x: x1 - dx * scale, y: y1 - dy * scale },
        { x: x1 + dx * scale, y: y1 + dy * scale }
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    if (d.type === "fib") {
      const [a, b] = d.points;
      if (!a || !b) continue;
      const x1 = toX(a.t);
      const x2 = toX(b.t);
      if (x1 == null || x2 == null) continue;
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      const lineEnd = d.extendRight ? width : right;
      const levels = (d.levels ?? defaultFibLevels()).filter((lv) => lv.visible);
      let distance = Infinity;
      for (const lv of levels) {
        const ly = toY(b.p + (a.p - b.p) * lv.ratio);
        if (ly == null) continue;
        if (x >= left - 3 && x <= lineEnd + 3) {
          distance = Math.min(distance, Math.abs(ly - y));
        }
      }
      for (const pt of d.points) {
        const px = toX(pt.t);
        const py = toY(pt.p);
        if (px == null || py == null) continue;
        distance = Math.min(distance, Math.hypot(px - x, py - y));
      }
      if (distance < bestDistance) {
        bestDistance = distance;
        best = d.id;
      }
      continue;
    }

    const points = d.points
      .map((p) => ({ x: toX(p.t), y: toY(p.p) }))
      .filter((p): p is { x: number; y: number } => p.x != null && p.y != null);
    if (points.length === 0) continue;

    let distance = Infinity;
    if (d.type === "hline") {
      distance = Math.abs(points[0].y - y);
    } else if (points.length === 1) {
      distance = Math.hypot(points[0].x - x, points[0].y - y);
    } else {
      for (let i = 1; i < points.length; i++) {
        distance = Math.min(
          distance,
          distanceToSegment(x, y, points[i - 1], points[i])
        );
      }
    }
    if (distance < bestDistance) {
      bestDistance = distance;
      best = d.id;
    }
  }

  return best;
}

/**
 * Index of the endpoint grip under the pointer, or -1 when the grab should move
 * the whole shape. Single-line shapes (level, brush, text) only translate.
 */
function hitHandle(
  drawing: Drawing,
  x: number,
  y: number,
  chart: IChartApi,
  series: ISeriesApi<SeriesType>,
  barTimes?: readonly number[]
): number {
  if (
    drawing.type === "hline" ||
    drawing.type === "brush" ||
    drawing.type === "text"
  ) {
    return -1;
  }

  for (let i = 0; i < drawing.points.length; i++) {
    const px = timeToX(chart, drawing.points[i].t, barTimes);
    const py = series.priceToCoordinate(drawing.points[i].p);
    if (px == null || py == null) continue;
    if (Math.hypot(px - x, (py as number) - y) <= 8) return i;
  }
  return -1;
}

function distanceToSegment(
  px: number,
  py: number,
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
