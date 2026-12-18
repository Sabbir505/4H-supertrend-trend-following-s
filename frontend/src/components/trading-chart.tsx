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
  BarData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  Logical,
  SeriesType,
  UTCTimestamp,
} from "lightweight-charts";
import { bustCandles, fetchCandles, type Candle } from "@/lib/candles";
import {
  defaultFibLevels,
  useDrawings,
  type Drawing,
  type DrawingPoint,
  type DrawingType,
  type FibLevel,
  type StrokeStyle,
} from "@/lib/drawings";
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
  type IndicatorKind,
} from "@/lib/indicators";
import type { PriceAlert } from "@/lib/alerts";
import { API_BASE_URL, apiHeaders } from "@/lib/api";
import { cn, formatCompact, formatPrice } from "@/lib/utils";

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

export type DrawingTool = "cursor" | DrawingType | "alert" | "measure";

/** Display style of the price series, in the spirit of TradingView's toolbar. */
export type ChartType = "candles" | "heikin" | "hollow" | "bars" | "line" | "area";

/** Price scale mode — TradingView's auto / log / % switches. */
export type PriceScaleMode = "normal" | "log" | "percent";

/** Where the signal fired — drawn as a vertical marker on the chart. */
export interface ChartMarker {
  t: number; // epoch seconds
  p: number; // price
  label?: string;
}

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
  entry?: number | null;
  /** Stop-loss level, drawn as a dashed reference line. */
  stop?: number | null;
  marker?: ChartMarker | null;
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
const AXIS = "rgba(236,231,219,0.12)";
const GRID = "rgba(236,231,219,0.05)";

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
  marker: ChartMarker | null;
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
  const logical = lo + (span === 0 ? 0 : (time - barTimes[lo]) / span);
  const coord = chart.timeScale().logicalToCoordinate(logical as Logical);
  return coord == null ? null : (coord as number);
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

/** Selection grips. Squares read as "edit me" better than dots. */
function drawHandles(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  color: string
) {
  for (const pt of points) {
    ctx.save();
    ctx.fillStyle = "#12100d";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.rect(pt.x - 4, pt.y - 4, 8, 8);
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
      ctx.fillRect(left, Math.min(yTop, yBottom), lineEnd - left, Math.abs(yBottom - yTop));
      ctx.restore();
    }
  }

  ctx.save();
  ctx.font = "500 9px var(--font-geist-mono), monospace";
  ctx.textBaseline = "middle";
  for (const level of ratios) {
    const price = b.p + (a.p - b.p) * level;
    const y = toY(price);
    if (y == null) continue;
    const isEdge = level === 0 || level === 1;
    ctx.strokeStyle = color;
    ctx.globalAlpha = isEdge ? 0.9 : 0.55;
    ctx.lineWidth = isEdge ? 1.4 : 1;
    ctx.setLineDash(isEdge ? [] : [4, 3]);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(lineEnd, y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.globalAlpha = 1;
    const label = `${level}  ${formatPrice(price)}`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(10,10,10,0.7)";
    ctx.fillRect(left, y - 6, tw + 8, 12);
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.fillText(label, left + 4, y + 0.5);
  }
  ctx.restore();

  if (selected) {
    const ay = toY(a.p);
    const by = toY(b.p);
    if (ay != null && by != null) {
      drawHandles(ctx, [
        { x: x1, y: ay },
        { x: x2, y: by },
      ], color);
    }
  }
}

/** TradingView-style measure readout: dashed box with Δ% and bar count. */
function drawMeasure(
  ctx: CanvasRenderingContext2D,
  start: DrawingPoint,
  current: DrawingPoint,
  toX: (t: number) => number | null,
  toY: (p: number) => number | null,
  barTimes: readonly number[] | undefined
) {
  const x1 = toX(start.t);
  const y1 = toY(start.p);
  const x2 = toX(current.t);
  const y2 = toY(current.p);
  if (x1 == null || y1 == null || x2 == null || y2 == null) return;

  const changePct = ((current.p - start.p) / start.p) * 100;
  const up = changePct >= 0;
  const color = up ? UP : DOWN;

  let bars = 0;
  if (barTimes && barTimes.length > 1) {
    const index = (t: number) => {
      let lo = 0;
      let hi = barTimes.length - 1;
      if (t <= barTimes[0]) return 0;
      if (t >= barTimes[hi]) return hi;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (barTimes[mid] <= t) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    bars = Math.abs(index(current.t) - index(start.t));
  }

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
  ctx.setLineDash([]);

  const label = `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%  ·  ${formatPrice(
    Math.abs(current.p - start.p)
  )}  ·  ${bars} bars`;
  ctx.font = "600 10px var(--font-geist-mono), monospace";
  const tw = ctx.measureText(label).width;
  const boxW = tw + 14;
  const boxH = 18;
  const bx = left + w / 2 - boxW / 2;
  const by = up ? top - boxH - 4 : top + h + 4;
  ctx.fillStyle = color;
  roundRect(ctx, Math.max(0, bx), Math.max(0, by), boxW, boxH, 4);
  ctx.fill();
  ctx.fillStyle = "#141310";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(label, Math.max(0, bx) + 7, Math.max(0, by) + boxH / 2 + 0.5);
  ctx.restore();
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
    marker,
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
  // collapse onto the left edge. Shapes with no anchor in the loaded history
  // are skipped rather than parked there in a distorted form.
  const firstBar = barTimes && barTimes.length > 0 ? barTimes[0] : null;
  const lastBar =
    barTimes && barTimes.length > 0 ? barTimes[barTimes.length - 1] : null;
  const inLoadedRange = (t: number): boolean =>
    firstBar == null || lastBar == null || (t >= firstBar && t <= lastBar);
  // Horizontal shapes are anchored to a price, not a bar, so they stay valid
  // at any zoom level and must never be dropped by the range check.
  const needsTime = (d: Drawing): boolean => d.type !== "hline" && d.type !== "hray";
  const toY = (p: number): number | null => {
    const c = series.priceToCoordinate(p);
    return c == null ? null : (c as number);
  };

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

  // ── Signal marker ────────────────────────────────────────────────────────
  if (marker) {
    const mx = toX(marker.t);
    const my = toY(marker.p);
    if (mx != null) {
      ctx.save();
      ctx.strokeStyle = "rgba(217,164,65,0.65)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mx, 0);
      ctx.lineTo(mx, height);
      ctx.stroke();
      ctx.restore();

      if (my != null) {
        ctx.save();
        ctx.fillStyle = BRASS;
        ctx.beginPath();
        ctx.moveTo(mx, my - 5);
        ctx.lineTo(mx - 5, my - 13);
        ctx.lineTo(mx + 5, my - 13);
        ctx.closePath();
        ctx.fill();
        if (marker.label) {
          ctx.font = "600 10px var(--font-geist-mono), monospace";
          ctx.fillStyle = BRASS;
          ctx.textAlign = "center";
          ctx.fillText(marker.label, mx, my - 18);
        }
        ctx.restore();
      }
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
    ctx.setLineDash([]);

    const label = alert.price.toFixed(2);
    ctx.font = "600 9px var(--font-geist-mono), monospace";
    const textWidth = ctx.measureText(label).width;
    const boxWidth = textWidth + 20;
    const boxHeight = 14;
    const boxX = Math.max(0, width - boxWidth - 2);
    const boxY = Math.min(Math.max(y - boxHeight - 2, 0), height - boxHeight);
    ctx.fillStyle = fired ? "rgba(120,113,108,0.9)" : "rgba(217,164,65,0.95)";
    roundRect(ctx, boxX, boxY, boxWidth, boxHeight, 3);
    ctx.fill();
    ctx.fillStyle = "#141310";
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
      const stroke = d.color;
      // Honour the drawn width exactly - a 1px line must stay thin even while
      // selected; selection emphasis comes from the grip handles instead.
      const weight = d.width + (selected ? 0.4 : 0.2);
      const dash: number[] =
        d.style === "dashed" ? [6, 4] : d.style === "dotted" ? [1.5, 3] : [];

      if (d.type === "hline") {
        const y = toY(d.points[0]?.p ?? 0);
        if (y == null) continue;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = weight;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = stroke;
        ctx.font = "600 10px var(--font-geist-mono), monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(d.points[0].p.toFixed(2), 5, y - 4);
        if (d.locked) {
          ctx.fillStyle = "rgba(236,231,219,0.55)";
          ctx.fillText("\u25a0", width - 12, y - 4);
        }
        ctx.restore();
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
        if (selected && !d.locked) {
          drawHandles(ctx, [
            { x: x1, y: y1 },
            { x: x2, y: y2 },
          ], stroke);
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
        if (selected && !d.locked) drawHandles(ctx, [a, b], stroke);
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
        if (selected && !d.locked) {
          drawHandles(ctx, [
            { x: x1, y: y1 },
            { x: x2, y: y2 },
          ], stroke);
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
        if (selected && !d.locked) drawHandles(ctx, [{ x: px, y: py }], stroke);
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
        if (selected && !d.locked) drawHandles(ctx, [{ x, y }], stroke);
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
        const boxW = Math.abs(x2 - x1);
        const risk = Math.abs(entryPt.p - stopPt.p);
        const reward = Math.abs(targetPt.p - entryPt.p);
        const rr = risk > 0 ? reward / risk : 0;
        ctx.save();
        ctx.fillStyle = withAlpha(UP, 0.16);
        ctx.fillRect(left, Math.min(entryY, targetY), boxW, Math.abs(targetY - entryY));
        ctx.fillStyle = withAlpha(DOWN, 0.16);
        ctx.fillRect(left, Math.min(entryY, stopY), boxW, Math.abs(stopY - entryY));
        const rows: Array<[number, string, string, boolean]> = [
          [targetY, UP, `+${rr.toFixed(1)}R  ${formatPrice(targetPt.p)}`, true],
          [entryY, stroke, formatPrice(entryPt.p), false],
          [stopY, DOWN, `-1R  ${formatPrice(stopPt.p)}`, true],
        ];
        for (const [y, color, label, dashed] of rows) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          if (dashed) ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(left + boxW, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = "600 9px var(--font-geist-mono), monospace";
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = color;
          ctx.fillRect(left, y - 6, tw + 8, 12);
          ctx.fillStyle = "#141310";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, left + 4, y + 0.5);
        }
        ctx.restore();
        if (selected && !d.locked) {
          drawHandles(
            ctx,
            [
              { x: left + boxW, y: entryY },
              { x: left + boxW, y: stopY },
              { x: left + boxW, y: targetY },
            ],
            stroke
          );
        }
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
        if (selected && !d.locked) drawHandles(ctx, [{ x, y }], stroke);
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
      if (d.locked) {
        ctx.save();
        ctx.fillStyle = "rgba(236,231,219,0.55)";
        ctx.fillText("\u25a0", px - 5, height - 6);
        ctx.restore();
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
      ctx.setLineDash([]);
      ctx.fillStyle = stroke;
      ctx.font = "600 10px var(--font-geist-mono), monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(pt.p.toFixed(2), px + 5, py - 4);
      ctx.restore();
      if (selected && !d.locked) drawHandles(ctx, [{ x: px, y: py }], stroke);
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
      if (selected && !d.locked) {
        drawHandles(ctx, [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ], stroke);
      }
      continue;
    }

    if (d.type === "fib") {
      const [a, b] = d.points;
      if (!a || !b) continue;
      drawFib(ctx, a, b, toX, toY, {
        color: stroke,
        selected: selected && !d.locked,
        width,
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
        if (selected && !d.locked) {
          drawHandles(ctx, [
            { x: x1, y: y1 },
            { x: x2, y: y2 },
          ], stroke);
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

      if (selected && !d.locked && d.type === "trendline" && points.length >= 2) {
        drawHandles(ctx, [points[0], points[points.length - 1]], stroke);
      }
    }

    // ── Live preview while drawing ───────────────────────────────────────────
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
  }

  // ── Measure readout — ephemeral, unaffected by the eye toggle ───────────
  if (measure) {
    drawMeasure(ctx, measure.start, measure.current, toX, toY, barTimes);
  }
}

export function TradingChart({
  symbol,
  interval = "4h",
  limit = 300,
  priority = false,
  visibleBars = 90,
  height = 180,
  entry = null,
  stop = null,
  marker = null,
  indicators = [],
  chartType = "candles",
  priceScaleMode = "normal",
  hiddenIndicatorIds = [],
  onToggleIndicator,
  magnet = false,
  hideDrawings = false,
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
  const stopLineRef = useRef<IPriceLine | null>(null);
  const lwcRef = useRef<typeof import("lightweight-charts") | null>(null);
  const drawRef = useRef<() => void>(() => {});
  /** Bar timestamps of the loaded series, ascending — used to place anchors. */
  const barTimesRef = useRef<number[]>([]);
  const pendingRef = useRef<PendingShape | null>(null);
  const brushRef = useRef<DrawingPoint[] | null>(null);
  const toolRef = useRef<DrawingTool>(tool);
  const selectedRef = useRef<string | null>(selectedId);
  const markerRef = useRef<ChartMarker | null>(marker);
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

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** Bar index under the crosshair; null falls the legend back to the last bar. */
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  /** Bumped on every live tick so the legend re-renders with the new price. */
  const [, setTickNonce] = useState(0);

  // The chart is rebuilt when the indicator set changes, so the effect keys off
  // a stable signature rather than array identity (a new array every render).
  const indicatorKey = indicators
    .map((i) => `${i.id}:${i.kind}:${i.period}:${i.multiplier ?? ""}:${i.color}`)
    .join("|");

  const { drawings, addDrawing, updateDrawing, removeDrawing, clearDrawings, undo, redo } =
    useDrawings(symbol);

  const drawingsRef = useRef<Drawing[]>(drawings);
  const onSelectRef = useRef(onSelect);
  const onDrawingsChangeRef = useRef(onDrawingsChange);
  const onCrosshairRef = useRef(onCrosshair);
  const onLastCloseRef = useRef(onLastClose);

  useEffect(() => {
    drawingsRef.current = drawings;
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
        setTickNonce((n) => n + 1);
      } catch {
        // Backend hiccup — the next tick retries.
      }
    };
    const id = setInterval(beat, 1000);
    return () => {
      stopped = true;
      clearInterval(id);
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
    drawRef.current();
  }, [marker]);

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

    const start = async () => {
      const lwc = await import("lightweight-charts");
      if (disposed || !container) return;
      lwcRef.current = lwc;

      const chartApi = lwc.createChart(container, {
        autoSize: true,
        layout: {
          background: { type: lwc.ColorType.Solid, color: "transparent" },
          textColor: "#8f887a",
          fontSize: 10,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: GRID },
          horzLines: { color: GRID },
        },
        rightPriceScale: {
          borderColor: AXIS,
          scaleMargins: { top: 0.18, bottom: 0.12 },
        },
        timeScale: {
          borderColor: AXIS,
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

      // ── Overlay canvas (drawing layer) ──────────────────────────────────
      const canvas = canvasRef.current;
      const draw = () => {
        if (!canvas) return;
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

        drawOverlay({
          ctx,
          width: plotWidth,
          height: plotHeight,
          chart: chartApi,
          series,
          drawings: drawingsRef.current,
          selectedId: selectedRef.current,
          marker: markerRef.current,
          pending: pendingRef.current,
          brush: brushRef.current,
          alerts: alertsRef.current,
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

      const onCrosshairMove = (param: { time?: unknown }) => {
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
        if (!param.point) return;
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
              color: "#8f887a",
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
            overlay.setData(linePoints(visible, values));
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

          // The overlay canvas paints Supertrend; keep it in sync on live
          // refreshes too (preserveView returns before the viewport reset).
          scheduleDraw();
          if (preserveView) return;
          if (count == null) {
            const from = Math.max(0, total - visibleBars);
            chartApi.timeScale().setVisibleLogicalRange({
              from,
              to: total + Math.min(FUTURE_BARS, 14),
            });
          } else {
            // Keep the replay bar near the right edge of the view.
            chartApi.timeScale().setVisibleLogicalRange({
              from: Math.max(0, count - visibleBars),
              to: count + Math.min(FUTURE_BARS, 14),
            });
          }

          const last = visible[visible.length - 1];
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
    lazy,
    chartType,
    indicatorKey,
  ]);

  // ── Drawing interactions ─────────────────────────────────────────────────
  const pointFromEvent = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>): DrawingPoint | null => {
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!chart || !series || !canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const time = chart.timeScale().coordinateToTime(x);
      const rawPrice = series.coordinateToPrice(y);
      if (time == null || rawPrice == null) return null;
      let price: number = rawPrice;
      const seconds =
        typeof time === "number"
          ? time
          : typeof time === "string"
            ? Date.parse(time) / 1000
            : null;
      if (seconds == null) return null;

      // Magnet mode — like TradingView, snap to the nearest OHLC value of the
      // bar under the pointer so levels land exactly on the candles.
      if (magnetRef.current) {
        const index = timeIndexRef.current.get(seconds);
        const bar = index == null ? undefined : barsRef.current[index];
        if (bar) {
          let best = bar.open;
          for (const level of [bar.high, bar.low, bar.close]) {
            if (Math.abs(level - price) < Math.abs(best - price)) best = level;
          }
          price = best;
        }
      }
      return { t: seconds, p: price };
    },
    []
  );

  /** Persist a shape and drop back to pan mode. */
  const commit = useCallback(
    (type: DrawingType, points: DrawingPoint[], text?: string) => {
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
    [addDrawing]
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
        onSelectRef.current?.(id);
        return;
      }

      if (active === "note") {
        const id = commit("note", [point], "Note");
        onSelectRef.current?.(id);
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
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!chart || !series || !canvas) return;

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

      const paneSize = chart.paneSize(0);
      const hitId = hitTest(
        drawingsRef.current,
        x,
        y,
        paneSize.width,
        paneSize.height,
        chart,
        series,
        barTimesRef.current
      );
      if (!hitId) return;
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
      const chart = chartRef.current;
      const series = seriesRef.current;
      const canvas = canvasRef.current;
      if (!drag || !chart || !series || !canvas) return;

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const time = chart.timeScale().coordinateToTime(x);
      const price = series.coordinateToPrice(y);
      const seconds =
        typeof time === "number"
          ? time
          : typeof time === "string"
            ? Date.parse(time) / 1000
            : null;
      if (seconds == null || price == null) return;

      if (drag.pointIndex >= 0) {
        drag.points = drag.points.map((pt, i) =>
          i === drag.pointIndex ? { t: seconds, p: price } : pt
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
  }, []);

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
        className="pointer-events-none absolute z-20 hidden rounded-bl px-1.5 font-mono text-[9px] font-bold leading-[13px] text-[#141310]"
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
      {status === "ready" &&
        legendRef.current &&
        legendRef.current.bars.length > 0 &&
        (() => {
          const legend = legendRef.current!;
          const index =
            hoverIndex != null && hoverIndex < legend.bars.length
              ? hoverIndex
              : legend.bars.length - 1;
          const bar = legend.bars[index];
          const prev = legend.bars[index - 1];
          const changePct =
            prev && prev.close !== 0
              ? ((bar.close - prev.close) / prev.close) * 100
              : null;
          const rising = bar.close >= bar.open;
          return (
            <div className="pointer-events-none absolute left-2.5 top-2 z-20 space-y-0.5 font-mono text-[10px] leading-4">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[11px] font-bold text-foreground">
                  {symbol}
                </span>
                <span className="uppercase text-muted-foreground">{interval}</span>
                {chartType === "heikin" && (
                  <span className="uppercase text-muted-foreground">· HA</span>
                )}
                {priceScaleMode !== "normal" && (
                  <span className="uppercase text-muted-foreground">
                    · {priceScaleMode}
                  </span>
                )}
              </div>
              <div
                className={cn(
                  "flex flex-wrap gap-x-2",
                  rising ? "text-emerald-400/90" : "text-red-400/90"
                )}
              >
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
              {legend.entries.map((entry, i) => {
                const values = entry.values
                  .map((arr) => arr[index])
                  .map((v) =>
                    v == null
                      ? "—"
                      : entry.id === "volume"
                        ? formatCompact(v)
                        : formatPrice(v)
                  )
                  .join(" / ");
                const hidden = hiddenIndicatorIds.includes(entry.id);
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
                      onClick={() => onToggleIndicatorRef.current?.(entry.id)}
                      aria-label={hidden ? `Show ${entry.label}` : `Hide ${entry.label}`}
                      title={hidden ? `Show ${entry.label}` : `Hide ${entry.label}`}
                      className="pointer-events-auto rounded p-px text-current opacity-60 transition-opacity hover:opacity-100"
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        {hidden ? (
                          <>
                            <path d="M2 2 L14 14" />
                            <path d="M6.5 6.7 A2.6 2.6 0 0 0 9.3 9.5" />
                            <path d="M4.3 4.5 C3 5.4 2.2 6.6 1.6 8 C2.9 10.9 5.2 12.6 8 12.6 C9.2 12.6 10.3 12.3 11.3 11.7" />
                            <path d="M13.9 10 C14.2 9.4 14.4 8.7 14.4 8 C13.1 5.1 10.8 3.4 8 3.4 C7.6 3.4 7.1 3.4 6.7 3.5" />
                          </>
                        ) : (
                          <>
                            <path d="M1.6 8 C2.9 5.1 5.2 3.4 8 3.4 C10.8 3.4 13.1 5.1 14.4 8 C13.1 10.9 10.8 12.6 8 12.6 C5.2 12.6 2.9 10.9 1.6 8 Z" />
                            <circle cx="8" cy="8" r="2.4" />
                          </>
                        )}
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })()}
      {status === "loading" && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Loading chart
          </span>
        </div>
      )}
      {status === "error" && (
        <div className="absolute inset-0 grid place-items-center px-2 text-center">
          <span className="text-[10px] uppercase tracking-wider text-red-400/80">
            Chart unavailable
            {errorMsg ? `: ${errorMsg}` : ""}
          </span>
        </div>
      )}
    </div>
  );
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
  // collapse onto the left edge. Shapes with no anchor in the loaded history
  // are skipped rather than parked there in a distorted form.
  const firstBar = barTimes && barTimes.length > 0 ? barTimes[0] : null;
  const lastBar =
    barTimes && barTimes.length > 0 ? barTimes[barTimes.length - 1] : null;
  const inLoadedRange = (t: number): boolean =>
    firstBar == null || lastBar == null || (t >= firstBar && t <= lastBar);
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
      let distance = Infinity;
      for (const level of defaultFibLevels().map((lv) => lv.ratio)) {
        const ly = toY(b.p + (a.p - b.p) * level);
        if (ly == null) continue;
        if (x >= left - 3 && x <= right + 3) {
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
