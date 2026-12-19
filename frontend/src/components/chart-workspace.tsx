"use client";

import {
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Clock,
  Copy,
  Layers,
  Lock,
  LockOpen,
  PaintBucket,
  Pause,
  Play,
  Redo2,
  Settings2,
  Star,
  StepBack,
  StepForward,
  Undo2,
  X,
} from "lucide-react";
import type { AlertDirection } from "@/lib/alerts";
import { prefetchCandles } from "@/lib/candles";
import { GradeChip, SideChip } from "@/components/chips";
import { Button } from "@/components/ui/button";
import {
  TradingChart,
  type ChartHandle,
  type ChartType,
  type DrawingTool,
  type PriceScaleMode,
} from "@/components/trading-chart";
import {
  IconAlertBell,
  IconArea,
  IconArrow,
  IconBars,
  IconBrush,
  IconCandles,
  IconCamera,
  IconCrossLine,
  IconCursor,
  IconEllipse,
  IconExtLine,
  IconEye,
  IconEyeOff,
  IconFib,
  IconFullscreen,
  IconHeikin,
  IconHLine,
  IconHollow,
  IconHRay,
  IconLine,
  IconLongPos,
  IconMagnet,
  IconMeasure,
  IconNote,
  IconRay,
  IconRectangle,
  IconReplay,
  IconShortPos,
  IconText,
  IconTrash,
  IconTrendline,
  IconVLine,
  IconZoomIn,
  IconZoomOut,
} from "@/components/chart-icons";
import type { Signal } from "@/lib/api";
import {
  DRAWING_WIDTHS,
  defaultFibLevels,
  useDrawings,
  type Drawing,
  type FibLevel,
  type StrokeStyle,
} from "@/lib/drawings";
import {
  INDICATOR_PALETTE,
  indicatorLabel,
  newIndicator,
  useIndicators,
} from "@/lib/indicators";
import { useAlerts } from "@/lib/alerts";
import { useSignalMarker } from "@/lib/signal-levels";
import { cn, formatPrice, formatTimestamp, pnlClass, priceDecimals } from "@/lib/utils";

type IconComponent = ComponentType<{ className?: string }>;

const TOOLS: Array<{
  id: DrawingTool;
  label: string;
  hint: string;
  icon: IconComponent;
}> = [
  { id: "cursor", label: "Pan", hint: "Drag empty space to pan · click a mark to select and edit it", icon: IconCursor },
  { id: "trendline", label: "Trend line", hint: "Drag or click two points — returns to pan after one shape", icon: IconTrendline },
  { id: "ray", label: "Ray", hint: "Drag from an anchor — the line runs on into the future", icon: IconRay },
  { id: "extline", label: "Extended line", hint: "A line running through both points, extended both ways", icon: IconExtLine },
  { id: "hline", label: "Level", hint: "Click a price to drop a horizontal level", icon: IconHLine },
  { id: "hray", label: "Horizontal ray", hint: "A level that starts here and runs to the right", icon: IconHRay },
  { id: "vline", label: "Vertical line", hint: "Click a bar to mark that moment in time", icon: IconVLine },
  { id: "rect", label: "Zone", hint: "Drag to mark a zone, including empty future space", icon: IconRectangle },
  { id: "fib", label: "Fib retracement", hint: "Drag between swing low and high to drop the levels", icon: IconFib },
  { id: "arrow", label: "Arrow", hint: "Draw a line that points at what matters", icon: IconArrow },
  { id: "ellipse", label: "Ellipse", hint: "Drag to draw an ellipse around a region", icon: IconEllipse },
  { id: "crossline", label: "Cross line", hint: "Click to drop full-width price and time lines", icon: IconCrossLine },
  { id: "brush", label: "Brush", hint: "Drag to freehand-mark the chart", icon: IconBrush },
  { id: "text", label: "Text", hint: "Click to drop a note you can rename later", icon: IconText },
  { id: "note", label: "Callout", hint: "Click to drop a boxed note you can rename", icon: IconNote },
  { id: "longpos", label: "Long position", hint: "Drag to plan a long — drag the handles to set stop and target", icon: IconLongPos },
  { id: "shortpos", label: "Short position", hint: "Drag to plan a short — drag the handles to set stop and target", icon: IconShortPos },
  { id: "alert", label: "Alert", hint: "Click a price to arm a sound alert", icon: IconAlertBell },
  { id: "measure", label: "Measure", hint: "Drag between two points to read the move in % and bars", icon: IconMeasure },
];

const COLORS = ["#d9a441", "#34d399", "#f87171", "#7dd3fc", "#c084fc", "#f5f5f4"];

/** Replay playback speeds: how long each bar is held on screen. */
const REPLAY_SPEEDS = [
  { label: "1×", ms: 600 },
  { label: "2×", ms: 300 },
  { label: "5×", ms: 120 },
] as const;

/** Keys the chart answers to, listed in the chart settings menu. */
const SHORTCUTS: ReadonlyArray<[keys: string, action: string]> = [
  ["Esc", "Deselect, back to pan"],
  ["Del", "Remove selected drawing"],
  ["Ctrl+Z", "Undo"],
  ["Ctrl+Shift+Z", "Redo"],
  ["Scroll", "Zoom the time axis"],
  ["Drag", "Pan the chart"],
];

/**
 * Left-rail groups, TradingView-style: one button per group, related tools in
 * a flyout. A group with a single tool acts as that tool's button directly.
 */
const TOOL_GROUPS: Array<{
  id: string;
  label: string;
  icon: IconComponent;
  toolIds: DrawingTool[];
}> = [
  { id: "cursor", label: "Pan", icon: IconCursor, toolIds: ["cursor"] },
  { id: "lines", label: "Trend lines", icon: IconTrendline, toolIds: ["trendline", "ray", "extline", "arrow"] },
  { id: "levels", label: "Levels", icon: IconHLine, toolIds: ["hline", "hray", "vline", "crossline"] },
  { id: "shapes", label: "Shapes", icon: IconRectangle, toolIds: ["rect", "ellipse"] },
  { id: "fib", label: "Fib retracement", icon: IconFib, toolIds: ["fib"] },
  { id: "text", label: "Text & notes", icon: IconText, toolIds: ["text", "note"] },
  { id: "positions", label: "Positions", icon: IconLongPos, toolIds: ["longpos", "shortpos"] },
  { id: "brush", label: "Brush", icon: IconBrush, toolIds: ["brush"] },
  { id: "alert", label: "Alert", icon: IconAlertBell, toolIds: ["alert"] },
  { id: "measure", label: "Measure", icon: IconMeasure, toolIds: ["measure"] },
];

function drawingLabel(d: Drawing): string {
  switch (d.type) {
    case "trendline":
      return "Trend line";
    case "ray":
      return "Ray";
    case "extline":
      return "Extended line";
    case "hline":
      return `Level ${d.points[0]?.p.toFixed(2) ?? ""}`;
    case "hray":
      return "Horizontal ray";
    case "vline":
      return "Vertical line";
    case "rect":
      return "Zone";
    case "fib":
      return "Fib retracement";
    case "brush":
      return "Brush";
    case "text":
      return d.text?.trim() ? `“${d.text.trim()}”` : "Text";
    case "note":
      return d.text?.trim() ? `“${d.text.trim()}”` : "Callout";
    case "arrow":
      return "Arrow";
    case "ellipse":
      return "Ellipse";
    case "crossline":
      return "Cross line";
    case "longpos":
      return "Long position";
    case "shortpos":
      return "Short position";
    default:
      return d.type;
  }
}

/** Timeframes grouped the way TradingView's interval menu groups them. */
/** Timeframes pinned to the toolbar; the chevron menu holds the rest. */
const QUICK_INTERVALS = ["30m", "1h", "4h", "1d"];

const INTERVAL_GROUPS: Array<{ label: string; items: string[] }> = [
  { label: "Minutes", items: ["5m", "15m", "30m"] },
  { label: "Hours", items: ["1h", "2h", "4h"] },
  { label: "Days / Weeks", items: ["1d", "1w"] },
];

/** Range presets. "All"/"5k" load the deepest history the API serves (5,000). */
const RANGES = [
  { label: "60", bars: 60 },
  { label: "120", bars: 120 },
  { label: "240", bars: 240 },
  { label: "All", bars: 500 },
  { label: "5k", bars: 1000 },
];

/** Bars visible on load per range. The rest stays loaded, so zoom-out reaches
 *  everything that was fetched instead of stopping at the initial window. */
const RANGE_VISIBLE: Record<number, number> = { 500: 1000, 1000: 2000 };

/** Bars fetched from the backend per range — deep history for replay. */
const RANGE_LIMIT: Record<number, number> = { 500: 5000, 1000: 5000 };

const CHART_TYPES: Array<{ id: ChartType; label: string; icon: IconComponent }> = [
  { id: "candles", label: "Candles", icon: IconCandles },
  { id: "heikin", label: "Heikin Ashi", icon: IconHeikin },
  { id: "hollow", label: "Hollow candles", icon: IconHollow },
  { id: "bars", label: "Bars", icon: IconBars },
  { id: "line", label: "Line", icon: IconLine },
  { id: "area", label: "Area", icon: IconArea },
];

const STROKE_STYLES: Array<{ id: StrokeStyle; label: string; glyph: string }> = [
  { id: "solid", label: "Solid", glyph: "──" },
  { id: "dashed", label: "Dashed", glyph: "╌╌" },
  { id: "dotted", label: "Dotted", glyph: "┈┈" },
];

/** Seconds per bar, for translating a bar count across timeframes. */
const INTERVAL_SECONDS: Record<string, number> = {
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

type ToolStyle = { color: string; width: number; style: StrokeStyle };

const TOOL_STYLE_KEY = "tradeedge.toolstyle.v1";

/**
 * Per-tool stroke settings, TradingView-style: a trendline drawn thick and red
 * arms the next trendline thick and red instead of falling back to defaults.
 */
function loadToolStyles(): Record<string, ToolStyle> {
  try {
    const raw = window.localStorage.getItem(TOOL_STYLE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, ToolStyle> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const style = value as Partial<ToolStyle> | null;
      if (typeof style?.color === "string" && typeof style.width === "number") {
        out[key] = {
          color: style.color,
          width: style.width,
          style:
            style.style === "dashed" || style.style === "dotted"
              ? style.style
              : "solid",
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

interface StoredFavs {
  tools: DrawingTool[];
  pos: { x: number; y: number } | null;
}

const FAVS_KEY = "tradeedge.toolfavs.v1";

function loadFavs(): StoredFavs {
  try {
    const raw = window.localStorage.getItem(FAVS_KEY);
    if (!raw) return { tools: [], pos: null };
    const parsed = JSON.parse(raw);
    return {
      tools: Array.isArray(parsed?.tools) ? parsed.tools : [],
      pos:
        parsed?.pos && typeof parsed.pos.x === "number"
          ? parsed.pos
          : null,
    };
  } catch {
    return { tools: [], pos: null };
  }
}

type OpenMenu =
  | "interval"
  | "chartType"
  | "toolWidth"
  | "toolStyle"
  | "objFill"
  | "objFib"
  | "objWidth"
  | "textSize"
  | "alerts"
  | "indicators"
  | "chartSettings"
  | "tools"
  | `grp:${string}`
  | null;

const VIEW_KEY = "tradeedge.chart.view.v1";

interface StoredChartView {
  timeframe?: string;
  bars?: number;
  chartType?: ChartType;
  scaleMode?: PriceScaleMode;
  gridVisible?: boolean;
  color?: string;
  width?: number;
  style?: StrokeStyle;
}

function loadChartView(): StoredChartView {
  try {
    const raw = window.localStorage.getItem(VIEW_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

interface ChartWorkspaceProps {
  signal: Signal;
  /** Shown as an X in the header when provided (fullscreen/modal use). */
  onClose?: () => void;
  /** Timeframe to open on; defaults to the signal's own interval. */
  initialTimeframe?: string;
  /** Bars to open with; defaults to 160. */
  initialBars?: number;
  /** Reported whenever the trader changes timeframe or visible bars. */
  onViewChange?: (view: { timeframe: string; bars: number }) => void;
  /** Controlled replay head — held by the parent so it survives remounts. */
  replay?: { index: number; total: number } | null;
  /** Replay head moved (null = replay off). */
  onReplayState?: (state: { index: number; total: number } | null) => void;
  /** Crosshair time broadcast from a sibling chart (multi-chart sync). */
  syncTime?: number | null;
  /** This chart's crosshair moved — report the time for cross-chart sync. */
  onCrosshairSync?: (time: number | null) => void;
  /** Registers this slot's chart handle so pages can drive it (replay arrows). */
  onHandleReady?: (handle: ChartHandle | null) => void;
  /** Watch toggle for the fullscreen modal (signals page). */
  monitored?: boolean;
  onToggleMonitor?: (signal: Signal) => void;
  /** Open on the signal's candle even when it lies outside the default view. */
  revealSignal?: boolean;
  className?: string;
}

/**
 * The full chart experience, laid out like TradingView: drawing tools on the
 * left rail, interval/chart-type/contextual settings in the top toolbar, and a
 * draggable floating toolbar for a selected annotation.
 */
export function ChartWorkspace({
  signal,
  onClose,
  initialTimeframe,
  initialBars,
  onViewChange,
  replay = null,
  onReplayState,
  syncTime = null,
  onCrosshairSync,
  onHandleReady,
  monitored = false,
  onToggleMonitor,
  revealSignal = false,
  className,
}: ChartWorkspaceProps) {
  const [tool, setTool] = useState<DrawingTool>("cursor");
  const [color, setColor] = useState(COLORS[0]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lastClose, setLastClose] = useState<number | null>(null);
  const [timeframe, setTimeframe] = useState(initialTimeframe ?? (signal.interval || "4h"));
  const [bars, setBars] = useState(initialBars ?? 160);
  const [lineWidth, setLineWidth] = useState(2);
  const [lineStyle, setLineStyle] = useState<StrokeStyle>("solid");
  /** Last style used per tool — applied when that tool is armed again. */
  const [toolStyles, setToolStyles] = useState<Record<string, ToolStyle>>({});
  const [chartType, setChartType] = useState<ChartType>("candles");
  const [scaleMode, setScaleMode] = useState<PriceScaleMode>("normal");
  const [hiddenIndicators, setHiddenIndicators] = useState<string[]>([]);
  const [magnet, setMagnet] = useState(false);
  const [hideDrawings, setHideDrawings] = useState(false);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  /** Viewport anchor for the rail flyout — portalled so the scrolling rail can't clip it. */
  const [flyoutPos, setFlyoutPos] = useState<{ left: number; top: number } | null>(null);
  /** Right-click position on the chart, for the context menu. */
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; price: number | null } | null>(null);
  /** Pending alert creation — pick a direction before it arms. */
  const [alertDraft, setAlertDraft] = useState<{ price: number } | null>(null);
  /** The price field exactly as typed; it only becomes an alert once valid. */
  const [alertPrice, setAlertPrice] = useState("");
  const alertPriceRef = useRef<HTMLInputElement>(null);
  const [alertDirection, setAlertDirection] = useState<AlertDirection>("cross");
  const [gridVisible, setGridVisible] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  /** Floating annotation toolbar offset — null means centred at the top. */
  const [objPos, setObjPos] = useState<{ x: number; y: number } | null>(null);
  /** Favourite tools, floating on the chart — persisted with their position. */
  const [favs, setFavs] = useState<DrawingTool[]>([]);
  const [favPos, setFavPos] = useState<{ x: number; y: number } | null>(null);
  const favBarRef = useRef<HTMLDivElement>(null);
  const favDragRef = useRef<{ dx: number; dy: number } | null>(null);
  const chartHandle = useRef<ChartHandle>(null);
  const chartAreaRef = useRef<HTMLDivElement>(null);
  const objBarRef = useRef<HTMLDivElement>(null);
  const objDragRef = useRef<{ dx: number; dy: number } | null>(null);

  const { drawings, canUndo, canRedo } = useDrawings(signal.symbol);
  const {
    indicators,
    add: addIndicator,
    remove: removeIndicator,
    update: updateIndicator,
  } = useIndicators();
  const { alerts, add: addAlert, remove: removeAlert, update: updateAlert, rearm } = useAlerts();

  const interval = timeframe;

  /**
   * Change interval without losing your place.
   *
   * The range presets count bars, so holding the count shrinks the window 6x
   * going 1D → 4H (160 daily bars are 160 days, 160 4H bars are 27). A drawing
   * anchored further back then falls outside the freshly fetched history,
   * where it clamps to the first bar and appears to jump. Scaling the count
   * keeps the same wall-clock span, so the annotations stay where they were.
   */
  const changeInterval = useCallback(
    (next: string) => {
      if (next === timeframe) return;
      const prevStep = INTERVAL_SECONDS[timeframe] ?? 14400;
      const nextStep = INTERVAL_SECONDS[next] ?? 14400;
      const scaled = Math.round((bars * prevStep) / nextStep);
      // 60 bars is the shallowest usable window; 1,000 is the deepest fetch.
      setBars(Math.min(1000, Math.max(60, scaled)));
      setTimeframe(next);
    },
    [timeframe, bars]
  );
  const isBuy = signal.direction === "BUY";
  const symbolAlerts = alerts.filter((a) => a.symbol === signal.symbol.toUpperCase());
  const selected = drawings.find((d) => d.id === selectedId) ?? null;
  const selectedLocked = selected?.locked === true;

  /** Open the alert dialog on a price (the crosshair's, or the last close). */
  const openAlert = (price: number) => {
    // The crosshair's price carries float noise; open on a clean, tradable number.
    const factor = 10 ** priceDecimals(price);
    setAlertPrice(String(Math.round(price * factor) / factor));
    setAlertDirection("cross");
    setAlertDraft({ price });
  };
  const parsedAlertPrice = Number(alertPrice);
  const alertPriceValid =
    alertPrice.trim() !== "" && Number.isFinite(parsedAlertPrice) && parsedAlertPrice > 0;
  /** How the typed price sits against the last close, so a typo shows up as an absurd gap. */
  const alertPriceHint = !alertPriceValid
    ? "Enter a price above zero."
    : lastClose != null && lastClose > 0
      ? `${formatPrice(parsedAlertPrice)} is ${Math.abs((parsedAlertPrice / lastClose - 1) * 100).toFixed(2)}% ${parsedAlertPrice >= lastClose ? "above" : "below"} the last close.`
      : "The alert rings once the price crosses this level.";

  // The field takes focus as soon as the dialog opens.
  useEffect(() => {
    if (alertDraft) alertPriceRef.current?.select();
  }, [alertDraft]);

  // The signal's trade box — entry, stop and target on the candle that fired it.
  const marker = useSignalMarker(signal);

  const pnlPct = useMemo(() => {
    if (lastClose == null) return null;
    const move = (lastClose - signal.price) / signal.price;
    return move * 100 * (isBuy ? 1 : -1);
  }, [lastClose, signal.price, isBuy]);

  const activeChartType = CHART_TYPES.find((t) => t.id === chartType);
  const activeStrokeStyle = STROKE_STYLES.find((s) => s.id === lineStyle);
  /** Drawing settings show while a tool is armed or an annotation is selected. */
  const drawingSettingsVisible = tool !== "cursor" || selected != null;

  /** Style edits apply to the armed tool, or to the selected annotation. */
  const styleTarget = tool !== "cursor" ? tool : (selected?.type ?? "cursor");

  /** Remember a tool's style and persist it, so it survives a reload. */
  const rememberStyle = useCallback(
    (target: string, patch: Partial<ToolStyle>) => {
      setToolStyles((prev) => {
        const base = prev[target] ?? { color, width: lineWidth, style: lineStyle };
        const next = { ...prev, [target]: { ...base, ...patch } };
        try {
          window.localStorage.setItem(TOOL_STYLE_KEY, JSON.stringify(next));
        } catch {
          // Storage disabled — the style still applies for this session.
        }
        return next;
      });
    },
    [color, lineWidth, lineStyle]
  );

  /** Arm a tool with the style last used for it. */
  const armTool = useCallback(
    (id: DrawingTool) => {
      const saved = toolStyles[id];
      if (saved) {
        setColor(saved.color);
        setLineWidth(saved.width);
        setLineStyle(saved.style);
      }
      setTool(id);
    },
    [toolStyles]
  );

  useEffect(() => {
    onViewChange?.({ timeframe, bars });
  }, [timeframe, bars, onViewChange]);

  // The trader's chart view (type, scales, grid, scan timeframe) persists
  // across sessions — restored once after mount, saved on every change.
  // localStorage is client-only, so the restore has to follow hydration.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const restore = () => {
      const stored = loadChartView();
      if (!initialTimeframe && stored.timeframe) setTimeframe(stored.timeframe);
      if (initialBars == null && typeof stored.bars === "number") {
        setBars(stored.bars);
      }
      if (stored.chartType) setChartType(stored.chartType);
      if (stored.scaleMode) setScaleMode(stored.scaleMode);
      if (typeof stored.gridVisible === "boolean") {
        setGridVisible(stored.gridVisible);
      }
      if (stored.color) setColor(stored.color);
      if (typeof stored.width === "number") setLineWidth(stored.width);
      if (stored.style) setLineStyle(stored.style);
      setToolStyles(loadToolStyles());
      const favs = loadFavs();
      setFavs(favs.tools);
      setFavPos(favs.pos);
      setRestored(true);
    };
    restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Writes wait for the restore, so the mount pass (with default state)
  // can't clobber the stored view before the restore above has applied.
  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({
          timeframe,
          bars,
          chartType,
          scaleMode,
          gridVisible,
          color,
          width: lineWidth,
          style: lineStyle,
        })
      );
    } catch {
      // Storage disabled — the view simply doesn't persist.
    }
  }, [restored, timeframe, bars, chartType, scaleMode, gridVisible, color, lineWidth, lineStyle]);

  // Hand the chart handle to the page so global keys can drive replay.
  useEffect(() => {
    if (chartHandle.current) onHandleReady?.(chartHandle.current);
    return () => onHandleReady?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // TradingView's keyboard basics: Delete removes the selected drawing,
  // Escape returns to pan, Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) undo and redo.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "Escape") {
        setOpenMenu(null);
        setContextMenu(null);
        setSelectedId(null);
        setTool("cursor");
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        event.preventDefault();
        // Locked annotations stay put until unlocked from the floating bar.
        if (selectedLocked) return;
        chartHandle.current?.removeDrawing(selectedId);
        setSelectedId(null);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "z") {
          event.preventDefault();
          if (event.shiftKey) chartHandle.current?.redo();
          else chartHandle.current?.undo();
        } else if (key === "y") {
          event.preventDefault();
          chartHandle.current?.redo();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, selectedLocked]);

  // Playback — the chart notifies us on every step; stop at the newest bar.
  useEffect(() => {
    if (!playing || !replay) return;
    const id = setInterval(() => {
      if (replay.index >= replay.total - 1) {
        setPlaying(false);
        return;
      }
      chartHandle.current?.replayStep(1);
    }, REPLAY_SPEEDS[speedIdx].ms);
    return () => clearInterval(id);
  }, [playing, replay, speedIdx]);

  const toggleReplay = () => {
    if (replay) {
      setPlaying(false);
      chartHandle.current?.replayExit();
    } else {
      chartHandle.current?.replayEnter();
    }
  };

  /** Chart fills the whole window: the workspace goes fixed over the page and,
   *  where the browser allows it, the document itself enters fullscreen. */
  const [maximised, setMaximised] = useState(false);

  const toggleFullscreen = () => {
    const next = !maximised;
    setMaximised(next);
    try {
      if (next) {
        if (!document.fullscreenElement) {
          // Embedded frames may refuse native fullscreen; the fixed overlay
          // still fills the window on its own.
          document.documentElement.requestFullscreen?.().catch(() => {});
        }
      } else if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Fullscreen is best-effort.
    }
  };

  // The browser can leave fullscreen on its own (Esc, system gesture) — follow it.
  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) setMaximised(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  // Maximised: lock the page behind and let Escape (when native fullscreen was
  // refused) bring the chart back.
  useEffect(() => {
    if (!maximised) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      setMaximised(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [maximised]);

  /** Hiding marks also drops the selection so the floating bar can't edit an invisible shape. */
  const toggleHideDrawings = useCallback(() => {
    setHideDrawings((hidden) => !hidden);
    setSelectedId(null);
  }, []);

  // ── Floating annotation toolbar dragging ─────────────────────────────────
  function onObjBarPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button, input")) return;
    const bar = objBarRef.current;
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    objDragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onObjBarPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = objDragRef.current;
    const host = chartAreaRef.current;
    if (!drag || !host) return;
    const hostRect = host.getBoundingClientRect();
    const barWidth = objBarRef.current?.offsetWidth ?? 0;
    setObjPos({
      x: Math.min(
        Math.max(event.clientX - drag.dx - hostRect.left, 0),
        Math.max(0, hostRect.width - barWidth)
      ),
      y: Math.min(
        Math.max(event.clientY - drag.dy - hostRect.top, 0),
        Math.max(0, hostRect.height - 48)
      ),
    });
  }

  function onObjBarPointerUp() {
    objDragRef.current = null;
  }

  const toggleMenu = (menu: Exclude<OpenMenu, null>) =>
    setOpenMenu((m) => (m === menu ? null : menu));

  /** Anchor a portalled rail flyout beside its group button, clamped to the viewport. */
  const openRailFlyout = (
    group: (typeof TOOL_GROUPS)[number],
    anchor: HTMLElement
  ) => {
    const rect = anchor.getBoundingClientRect();
    const height = 16 + group.toolIds.length * 32;
    setFlyoutPos({
      left: rect.right + 8,
      top: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)),
    });
    setOpenMenu(`grp:${group.id}`);
  };

  // A portalled flyout is anchored to pixels, so a resize would strand it.
  useEffect(() => {
    if (!openMenu?.startsWith("grp:")) return;
    const close = () => setOpenMenu(null);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [openMenu]);

  // ── Favourite tools: star in the flyouts, floating draggable bar ─────────
  // Saved on every change, once the restore has had its turn.
  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(
        FAVS_KEY,
        JSON.stringify({ tools: favs, pos: favPos })
      );
    } catch {
      // Storage disabled — favourites don't persist.
    }
  }, [restored, favs, favPos]);

  const toggleFav = (id: DrawingTool) =>
    setFavs((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );

  // Click anywhere outside a menu (or the alert dialog) closes it.
  useEffect(() => {
    if (!openMenu && !alertDraft) return;
    const onDown = (event: PointerEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && el.closest("[data-menu-root]")) return;
      setOpenMenu(null);
      if (alertDraft) setAlertDraft(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [openMenu, alertDraft]);

  function onFavBarPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    const bar = favBarRef.current;
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    favDragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onFavBarPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = favDragRef.current;
    const host = chartAreaRef.current;
    if (!drag || !host) return;
    const hostRect = host.getBoundingClientRect();
    const barW = favBarRef.current?.offsetWidth ?? 0;
    setFavPos({
      x: Math.min(
        Math.max(event.clientX - drag.dx - hostRect.left, 0),
        Math.max(0, hostRect.width - barW)
      ),
      y: Math.min(
        Math.max(event.clientY - drag.dy - hostRect.top, 0),
        Math.max(0, hostRect.height - 52)
      ),
    });
  }

  function onFavBarPointerUp() {
    favDragRef.current = null;
  }

  const updateSelected = (patch: Partial<Omit<Drawing, "id">>) => {
    if (!selected) return;
    chartHandle.current?.updateDrawing(selected.id, patch);
    // Restyling a selection is also how you teach a tool its defaults, so the
    // next shape drawn with the same tool keeps the colour/width you just
    // picked instead of snapping back to whatever was armed before.
    const remembered: Partial<ToolStyle> = {};
    if (typeof patch.color === "string") {
      remembered.color = patch.color;
      setColor(patch.color);
    }
    if (typeof patch.width === "number") {
      remembered.width = patch.width;
      setLineWidth(patch.width);
    }
    if (patch.style) {
      remembered.style = patch.style;
      setLineStyle(patch.style);
    }
    if (Object.keys(remembered).length > 0) {
      rememberStyle(selected.type, remembered);
    }
  };

  /** Double-clicked a drawing — select it and open its editor popover. */
  const openDrawingEditor = (id: string) => {
    const drawing = drawings.find((d) => d.id === id);
    setSelectedId(id);
    if (drawing?.type === "fib") setOpenMenu("objFib");
    else if (drawing?.type === "rect" || drawing?.type === "ellipse" || drawing?.type === "note")
      setOpenMenu("objFill");
    else setOpenMenu(null);
  };

  const setFibLevels = (levels: FibLevel[]) => updateSelected({ levels });

  const widthSample = (w: number) => (
    <span
      className="block rounded-full bg-current"
      style={{ height: Math.max(w, 1), width: 14 }}
    />
  );

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col",
        maximised && "fixed inset-0 z-[70] bg-background",
        className
      )}
    >
      {/* Header — the meta line drops under the title row on narrow screens */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2.5 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-lg font-medium text-foreground">
            {signal.symbol}
          </h2>
          <SideChip side={isBuy ? "BUY" : "SELL"} />
          {signal.quality && (
            <GradeChip grade={signal.quality} reason={signal.quality_reason} />
          )}
        </div>
        <span className="flex basis-full items-center gap-3 text-xs text-muted-foreground sm:basis-auto">
          <span className="flex items-center gap-1.5">
            <Layers className="h-3 w-3 opacity-70" />
            {signal.source} · {interval.toUpperCase()}
          </span>
          <span className="flex items-center gap-1.5">
            <Clock className="h-3 w-3 opacity-70" />
            {formatTimestamp(signal.detected_at)}
          </span>
        </span>

        <div className="ml-auto flex items-center gap-4">
          <div className="text-right">
            <p className="font-mono text-sm font-medium text-foreground">
              {lastClose != null ? formatPrice(lastClose) : "—"}
            </p>
            <p className="label">Last close</p>
          </div>
          <div className="text-right">
            <p className={cn("font-mono text-sm font-medium", pnlClass(pnlPct))}>
              {pnlPct == null ? "—" : `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%`}
            </p>
            <p className="label">vs entry {formatPrice(signal.price)}</p>
          </div>
          {onToggleMonitor && (
            <button
              type="button"
              onClick={() => onToggleMonitor(signal)}
              title={monitored ? "Stop monitoring" : "Add to monitor"}
              aria-label={monitored ? "Stop monitoring" : "Add to monitor"}
              aria-pressed={monitored}
              className={cn(
                "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ease-soft",
                monitored
                  ? "bg-primary/15 text-primary"
                  : "bg-primary text-primary-foreground hover:bg-primary/85"
              )}
            >
              {monitored ? <IconEye className="h-3.5 w-3.5" /> : <IconEyeOff className="h-3.5 w-3.5" />}
              {monitored ? "Watching" : "Monitor"}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close chart"
              className="rounded-lg p-2 text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex min-h-0 flex-1">
        {/* Tool rail */}
        {/* Scrolls when the chart is short, so the lower tools stay reachable. */}
        <div
          aria-label="Chart drawing tools"
          onScroll={() => {
            if (openMenu?.startsWith("grp:")) setOpenMenu(null);
          }}
          className="relative z-30 hidden w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex"
        >
          {TOOL_GROUPS.map((group) => {
            const GroupIcon = group.icon;
            const containsActive = group.toolIds.includes(tool);
            const groupTools = group.toolIds.map(
              (id) => TOOLS.find((t) => t.id === id)!
            );
            const open = openMenu === `grp:${group.id}`;
            const label = TOOLS.find((t) => t.id === tool)?.label ?? group.label;
            const hasMenu = group.toolIds.length > 1;
            return (
              <div key={group.id} className="relative shrink-0" data-menu-root>
                <button
                  type="button"
                  onClick={(event) => {
                    if (!hasMenu) {
                      armTool(group.toolIds[0]);
                      setOpenMenu(null);
                    } else if (containsActive && tool !== "cursor") {
                      if (open) setOpenMenu(null);
                      else openRailFlyout(group, event.currentTarget);
                    } else {
                      // First click selects the group's default tool; the
                      // corner triangle (right-click / second click) opens the rest.
                      armTool(group.toolIds[0]);
                      setOpenMenu(null);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openRailFlyout(group, event.currentTarget);
                  }}
                  title={
                    hasMenu
                      ? `${label} — right-click for all ${group.label.toLowerCase()}`
                      : group.label
                  }
                  aria-label={group.label}
                  aria-pressed={containsActive}
                  aria-haspopup={hasMenu ? "menu" : undefined}
                  aria-expanded={hasMenu ? open : undefined}
                  className={cn(
                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors",
                    containsActive
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  <GroupIcon className="h-4 w-4" />
                  {hasMenu && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 6 6"
                      className="absolute bottom-1 right-1 h-1.5 w-1.5 opacity-60"
                    >
                      <path d="M6 0 V6 H0 Z" fill="currentColor" />
                    </svg>
                  )}
                </button>
                {open &&
                  flyoutPos &&
                  createPortal(
                    <div
                      data-menu-root
                      role="menu"
                      aria-label={`${group.label} tools`}
                      style={{ left: flyoutPos.left, top: flyoutPos.top }}
                      className="fixed z-[60] w-44 rounded-xl border border-border bg-popover p-1.5 shadow-2xl"
                    >
                      {groupTools.map((t) => {
                        const Icon = t.icon;
                        return (
                          <div
                            key={t.id}
                            role="none"
                            className="group relative flex w-full items-center"
                          >
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={tool === t.id}
                              onClick={() => {
                                armTool(t.id);
                                setOpenMenu(null);
                              }}
                              title={t.hint}
                              className={cn(
                                "flex flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                                tool === t.id
                                  ? "bg-primary/10 text-primary"
                                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
                              )}
                            >
                              <Icon className="h-4 w-4 shrink-0" />
                              {t.label}
                            </button>
                            <button
                              type="button"
                              role="menuitemcheckbox"
                              aria-checked={favs.includes(t.id)}
                              aria-label={
                                favs.includes(t.id)
                                  ? `Unfavourite ${t.label}`
                                  : `Favourite ${t.label}`
                              }
                              title={
                                favs.includes(t.id)
                                  ? "Remove from favourites"
                                  : "Pin to the favourites bar"
                              }
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleFav(t.id);
                              }}
                              className={cn(
                                "absolute right-1 rounded p-0.5 transition-colors focus-visible:opacity-100 group-focus-within:opacity-100",
                                favs.includes(t.id)
                                  ? "text-primary opacity-100"
                                  : "text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-80"
                              )}
                            >
                              <Star
                                className="h-3 w-3"
                                fill={favs.includes(t.id) ? "currentColor" : "none"}
                              />
                            </button>
                          </div>
                        );
                      })}
                    </div>,
                    document.body
                  )}
              </div>
            );
          })}

          <div className="my-1.5 h-px w-8 shrink-0 bg-border" />

          {/* Rail utilities, TradingView-style: zoom, magnet, eye, trash */}
          <button
            type="button"
            onClick={() => chartHandle.current?.zoom(1.25)}
            title="Zoom in"
            aria-label="Zoom in"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <IconZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => chartHandle.current?.zoom(0.8)}
            title="Zoom out"
            aria-label="Zoom out"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <IconZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setMagnet((on) => !on)}
            title="Magnet — snap drawings to OHLC"
            aria-label="Magnet — snap drawings to OHLC"
            aria-pressed={magnet}
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors",
              magnet
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            <IconMagnet className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleHideDrawings}
            title={hideDrawings ? "Show all drawings" : "Hide all drawings"}
            aria-label={hideDrawings ? "Show all drawings" : "Hide all drawings"}
            aria-pressed={hideDrawings}
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors",
              hideDrawings
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            {hideDrawings ? <IconEyeOff className="h-4 w-4" /> : <IconEye className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => {
              chartHandle.current?.clearDrawings();
              setSelectedId(null);
            }}
            disabled={drawings.length === 0}
            title="Remove all drawings"
            aria-label="Remove all drawings"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
          >
            <IconTrash className="h-4 w-4" />
          </button>
        </div>

        {/* Chart */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Toolbar — interval, series, ranges, contextual drawing settings */}
          <div className="flex min-h-[46px] shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1 sm:px-3">
            {/* Phones hide the tool rail: one picker holds every tool and the rail utilities */}
            <div className="relative sm:hidden" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("tools")}
                aria-expanded={openMenu === "tools"}
                aria-label="Drawing tools"
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors ease-soft",
                  openMenu === "tools" || tool !== "cursor"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                {(() => {
                  const ActiveIcon = TOOLS.find((t) => t.id === tool)?.icon ?? IconCursor;
                  return <ActiveIcon className="h-4 w-4" />;
                })()}
                {TOOLS.find((t) => t.id === tool)?.label ?? "Tools"}
                <ChevronDown className="h-3 w-3" />
              </button>
              {openMenu === "tools" && (
                <div className="popover-surface fixed inset-x-2 bottom-2 z-50 max-h-[72dvh] overflow-y-auto rounded-xl p-2">
                  <div className="mb-1.5 flex items-center justify-between px-1">
                    <span className="label">Drawing tools</span>
                    <button
                      type="button"
                      onClick={() => setOpenMenu(null)}
                      aria-label="Close tools"
                      className="rounded-md p-1 text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {TOOLS.map((t) => {
                      const Icon = t.icon;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          title={t.hint}
                          aria-pressed={tool === t.id}
                          onClick={() => {
                            armTool(t.id);
                            setOpenMenu(null);
                          }}
                          className={cn(
                            "flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-xs transition-colors ease-soft",
                            tool === t.id
                              ? "bg-primary/15 text-primary"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          <Icon className="h-4 w-4" />
                          <span className="w-full truncate text-center">{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1 border-t border-border pt-2">
                    <button
                      type="button"
                      onClick={() => chartHandle.current?.zoom(1.25)}
                      aria-label="Zoom in"
                      title="Zoom in"
                      className="flex h-9 flex-1 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
                    >
                      <IconZoomIn className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => chartHandle.current?.zoom(0.8)}
                      aria-label="Zoom out"
                      title="Zoom out"
                      className="flex h-9 flex-1 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground"
                    >
                      <IconZoomOut className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setMagnet((on) => !on)}
                      aria-label="Magnet — snap drawings to OHLC"
                      title="Magnet — snap drawings to OHLC"
                      aria-pressed={magnet}
                      className={cn(
                        "flex h-9 flex-1 items-center justify-center rounded-lg transition-colors ease-soft",
                        magnet
                          ? "bg-primary/15 text-primary"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      <IconMagnet className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={toggleHideDrawings}
                      aria-label={hideDrawings ? "Show all drawings" : "Hide all drawings"}
                      title={hideDrawings ? "Show all drawings" : "Hide all drawings"}
                      aria-pressed={hideDrawings}
                      className={cn(
                        "flex h-9 flex-1 items-center justify-center rounded-lg transition-colors ease-soft",
                        hideDrawings
                          ? "bg-primary/15 text-primary"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {hideDrawings ? <IconEyeOff className="h-4 w-4" /> : <IconEye className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        chartHandle.current?.clearDrawings();
                        setSelectedId(null);
                      }}
                      disabled={drawings.length === 0}
                      aria-label="Remove all drawings"
                      title="Remove all drawings"
                      className="flex h-9 flex-1 items-center justify-center rounded-lg text-muted-foreground transition-colors ease-soft hover:bg-accent hover:text-foreground disabled:opacity-30"
                    >
                      <IconTrash className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
            {/* Interval — the common frames stay visible; the chevron holds the rest */}
            <div className="flex items-center rounded-md bg-muted p-0.5">
              {QUICK_INTERVALS.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onPointerEnter={() => prefetchCandles(signal.symbol, tf, 1000)}
                  onClick={() => changeInterval(tf)}
                  aria-pressed={timeframe === tf}
                  title={`${tf} candles`}
                  className={cn(
                    "rounded px-1.5 py-1 font-mono text-xs uppercase transition-colors",
                    timeframe === tf
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>
            <div className="relative" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("interval")}
                aria-expanded={openMenu === "interval"}
                aria-label="More timeframes"
                title="All timeframes"
                className={cn(
                  "rounded-md px-2 py-1 font-mono text-xs uppercase transition-colors",
                  openMenu === "interval"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                {QUICK_INTERVALS.includes(interval) ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <span className="flex items-center gap-0.5">
                    {interval}
                    <ChevronDown className="h-3 w-3" />
                  </span>
                )}
              </button>
              {openMenu === "interval" && (
                <div className="absolute left-0 top-full z-40 mt-1 w-44 rounded-xl border border-border bg-popover p-1.5 shadow-2xl">
                  {INTERVAL_GROUPS.map((group) => (
                    <div key={group.label} className="mb-1 last:mb-0">
                      <p className="px-2 py-1 text-xs uppercase text-muted-foreground/70">
                        {group.label}
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-1">
                        {group.items.map((tf) => (
                          <button
                            key={tf}
                            type="button"
                            onClick={() => {
                              changeInterval(tf);
                              setOpenMenu(null);
                            }}
                            className={cn(
                              "rounded-md py-1 font-mono text-xs uppercase transition-colors",
                              timeframe === tf
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {tf}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Chart type */}
            <div className="relative" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("chartType")}
                aria-expanded={openMenu === "chartType"}
                aria-label="Chart type"
                title={activeChartType?.label}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-xs uppercase transition-colors",
                  openMenu === "chartType"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                {activeChartType && <activeChartType.icon className="h-3.5 w-3.5" />}
                {activeChartType?.label}
              </button>
              {openMenu === "chartType" && (
                <div className="absolute left-0 top-full z-40 mt-1 w-40 rounded-xl border border-border bg-popover p-1.5 shadow-2xl">
                  {CHART_TYPES.map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setChartType(t.id);
                          setOpenMenu(null);
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                          chartType === t.id
                            ? "bg-primary/10 text-primary"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground"
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <span className="mx-1.5 h-4 w-px bg-border" />
            {RANGES.map((range) => (
              <button
                key={range.label}
                type="button"
                onClick={() => setBars(range.bars)}
                aria-pressed={bars === range.bars}
                className={cn(
                  "rounded-md px-2 py-1 font-mono text-xs uppercase transition-colors",
                  bars === range.bars
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                {range.label}
              </button>
            ))}

            {/* Contextual drawing settings — only while drawing or editing */}
            {drawingSettingsVisible && (
              <>
                <span className="mx-1.5 h-4 w-px bg-border" />
                <div data-menu-root className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                  <label
                    className="relative h-4 w-4 shrink-0 cursor-pointer rounded-full border-2 border-border"
                    style={{ backgroundColor: color }}
                    title="Pick any colour"
                  >
                    <input
                      type="color"
                      value={color}
                      onChange={(event) => {
                      setColor(event.target.value);
                      rememberStyle(styleTarget, { color: event.target.value });
                    }}
                      aria-label="Drawing colour"
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </label>
                  <span className="mx-1 h-4 w-px bg-border" />
                  {/* Width */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("toolWidth")}
                      aria-expanded={openMenu === "toolWidth"}
                      aria-label="Line width"
                      title={`Line width ${lineWidth}px`}
                      className={cn(
                        "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
                        openMenu === "toolWidth"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {widthSample(lineWidth)}
                    </button>
                    {openMenu === "toolWidth" && (
                      <div className="absolute left-0 top-full z-40 mt-1 w-20 rounded-xl border border-border bg-popover p-1 shadow-2xl">
                        {DRAWING_WIDTHS.map((w) => (
                          <button
                            key={w}
                            type="button"
                            onClick={() => {
                              setLineWidth(w);
                              rememberStyle(styleTarget, { width: w });
                              setOpenMenu(null);
                            }}
                            aria-label={`Line width ${w}`}
                            className={cn(
                              "flex w-full items-center justify-center rounded-md py-1.5 transition-colors",
                              lineWidth === w
                                ? "bg-muted text-foreground"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {widthSample(w)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* Style */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("toolStyle")}
                      aria-expanded={openMenu === "toolStyle"}
                      aria-label="Line style"
                      title={`${activeStrokeStyle?.label} line`}
                      className={cn(
                        "rounded-md px-1.5 py-1 font-mono text-xs leading-4 transition-colors",
                        openMenu === "toolStyle"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {STROKE_STYLES.find((s) => s.id === (selected?.style ?? lineStyle))?.glyph}
                    </button>
                    {openMenu === "toolStyle" && (
                      <div className="absolute left-0 top-full z-40 mt-1 w-24 rounded-xl border border-border bg-popover p-1 shadow-2xl">
                        {STROKE_STYLES.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setLineStyle(s.id);
                              rememberStyle(styleTarget, { style: s.id });
                              setOpenMenu(null);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
                              lineStyle === s.id
                                ? "bg-muted text-foreground"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            <span className="font-mono">{s.glyph}</span>
                            {s.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            <span className="mx-1.5 h-4 w-px bg-border" />

            {/* Undo / redo */}
            <button
              type="button"
              onClick={() => chartHandle.current?.undo()}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              aria-label="Undo last drawing"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => chartHandle.current?.redo()}
              disabled={!canRedo}
              title="Redo (Ctrl+Y)"
              aria-label="Redo drawing"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>

            <span className="mx-auto" />

            {/* Right cluster — scales, camera, fullscreen, alerts, indicators */}
            <button
              type="button"
              onClick={() => setScaleMode((m) => (m === "log" ? "normal" : "log"))}
              aria-pressed={scaleMode === "log"}
              title="Logarithmic price scale"
              aria-label="Logarithmic price scale"
              className={cn(
                "rounded-md px-2 py-1 font-mono text-xs uppercase transition-colors",
                scaleMode === "log"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              log
            </button>
            <button
              type="button"
              onClick={() => setScaleMode((m) => (m === "percent" ? "normal" : "percent"))}
              aria-pressed={scaleMode === "percent"}
              title="Percent price scale"
              aria-label="Percent price scale"
              className={cn(
                "rounded-md px-2 py-1 font-mono text-xs transition-colors",
                scaleMode === "percent"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              %
            </button>
            <button
              type="button"
              onClick={() => chartHandle.current?.exportImage()}
              title="Save chart snapshot"
              aria-label="Save chart snapshot"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <IconCamera className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleReplay}
              aria-pressed={!!replay}
              title="Replay mode — step and play through the cached bars"
              aria-label="Replay mode"
              className={cn(
                "rounded-md p-1.5 transition-colors",
                replay
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              <IconReplay className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              title={maximised ? "Exit fullscreen" : "Fullscreen"}
              aria-label={maximised ? "Exit fullscreen" : "Fullscreen"}
              aria-pressed={maximised}
              className={cn(
                "rounded-md p-1.5 transition-colors",
                maximised
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              <IconFullscreen className="h-3.5 w-3.5" />
            </button>
            <div className="relative" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("chartSettings")}
                aria-expanded={openMenu === "chartSettings"}
                aria-label="Chart settings"
                title="Chart settings"
                className={cn(
                  "rounded-md p-1.5 transition-colors",
                  openMenu === "chartSettings"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Settings2 className="h-3.5 w-3.5" />
              </button>
              {openMenu === "chartSettings" && (
                <div className="popover-surface absolute right-0 top-full z-40 mt-1 w-56 rounded-xl p-3">
                  <p className="label mb-2">Chart settings</p>
                  <label className="flex cursor-pointer items-center gap-2 text-[13px] text-foreground">
                    <input
                      type="checkbox"
                      checked={gridVisible}
                      onChange={(event) => setGridVisible(event.target.checked)}
                      className="accent-primary"
                    />
                    Grid lines
                  </label>
                  <p className="label mb-1.5 mt-3 border-t border-border pt-3">Keyboard</p>
                  <dl className="space-y-1 text-xs text-muted-foreground">
                    {SHORTCUTS.map(([keys, action]) => (
                      <div key={keys} className="flex items-center justify-between gap-3">
                        <dt>{action}</dt>
                        <dd className="shrink-0">
                          <kbd className="rounded border border-border bg-muted px-1.5 py-px font-mono text-xs whitespace-nowrap text-foreground">
                            {keys}
                          </kbd>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>

            <div className="relative" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("alerts")}
                aria-expanded={openMenu === "alerts"}
                aria-label="Alerts"
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs uppercase transition-colors",
                  openMenu === "alerts"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <IconAlertBell className="h-3.5 w-3.5" />
                <span className="rounded bg-muted px-1 text-xs text-foreground/80">
                  {symbolAlerts.length}
                </span>
              </button>
              {openMenu === "alerts" && (
                <div className="absolute right-0 top-full z-40 mt-1 w-72 rounded-xl border border-border bg-popover p-3 shadow-2xl">
                  <p className="label mb-2">Alerts · {signal.symbol}</p>
                  {symbolAlerts.length === 0 ? (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      No alerts yet. Pick the bell tool and click a price to arm
                      one — it rings once when crossed.
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {symbolAlerts.map((alert) => (
                        <li
                          key={alert.id}
                          className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-accent"
                        >
                          <span
                            className={cn(
                              "h-1.5 w-1.5 shrink-0 rounded-full",
                              alert.triggeredAt ? "bg-muted-foreground" : "bg-primary"
                            )}
                          />
                          <span className="font-mono text-xs text-foreground/90">
                            {formatPrice(alert.price)}
                          </span>
                          <span className="text-xs uppercase text-muted-foreground">
                            {alert.triggeredAt ? "fired" : "armed"}
                          </span>
                          {alert.triggeredAt && (
                            <button
                              onClick={() => rearm(alert.id)}
                              className="text-xs text-primary hover:underline"
                            >
                              re-arm
                            </button>
                          )}
                          <button
                            onClick={() => removeAlert(alert.id)}
                            aria-label="Delete alert"
                            className="ml-auto rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-loss group-hover:opacity-100"
                          >
                            <IconTrash className="h-3 w-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div className="relative" data-menu-root>
              <button
                type="button"
                onClick={() => toggleMenu("indicators")}
                aria-expanded={openMenu === "indicators"}
                aria-label="Indicator settings"
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs leading-none transition-colors",
                  openMenu === "indicators"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <span className="font-serif italic">ƒx</span>
                <span className="rounded bg-muted px-1 text-xs text-foreground/80">
                  {indicators.length}
                </span>
              </button>
              {openMenu === "indicators" && (
                <div className="absolute right-0 top-full z-40 mt-1 w-72 rounded-xl border border-border bg-popover p-3 shadow-2xl">
                  <p className="label mb-2">Indicators</p>
                  <ul className="space-y-1.5">
                    {indicators.map((ind) => (
                      <li key={ind.id} className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateIndicator(ind.id, {
                              color:
                                INDICATOR_PALETTE[
                                  (INDICATOR_PALETTE.indexOf(ind.color) + 1) %
                                    INDICATOR_PALETTE.length
                                ],
                            })
                          }
                          title="Cycle colour"
                          aria-label="Cycle indicator colour"
                          className="h-3.5 w-3.5 shrink-0 rounded-full border border-border"
                          style={{ backgroundColor: ind.color }}
                        />
                        <span className="w-16 shrink-0 truncate font-mono text-xs uppercase text-muted-foreground">
                          {ind.kind}
                        </span>
                        {ind.kind === "volume" || ind.kind === "macd" ? (
                          <span className="flex-1 text-xs text-muted-foreground">
                            {ind.kind === "macd" ? "12, 26, 9" : "price pane"}
                          </span>
                        ) : ind.kind === "supertrend" ? (
                          <>
                            <input
                              type="number"
                              min={1}
                              max={400}
                              value={ind.period}
                              onChange={(event) =>
                                updateIndicator(ind.id, {
                                  period: Math.max(1, Number(event.target.value) || 1),
                                })
                              }
                              aria-label="supertrend atr period"
                              title="ATR period"
                              className="w-12 rounded border border-border bg-transparent px-1.5 py-0.5 font-mono text-xs text-foreground focus:border-primary/50 focus:outline-none"
                            />
                            <input
                              type="number"
                              min={0.5}
                              max={10}
                              step={0.1}
                              value={ind.multiplier ?? 3.5}
                              onChange={(event) =>
                                updateIndicator(ind.id, {
                                  multiplier: Math.max(0.1, Number(event.target.value) || 3.5),
                                })
                              }
                              aria-label="supertrend multiplier"
                              title="ATR multiplier"
                              className="w-12 rounded border border-border bg-transparent px-1.5 py-0.5 font-mono text-xs text-foreground focus:border-primary/50 focus:outline-none"
                            />
                          </>
                        ) : (
                          <input
                            type="number"
                            min={1}
                            max={400}
                            value={ind.period}
                            onChange={(event) =>
                              updateIndicator(ind.id, {
                                period: Math.max(1, Number(event.target.value) || 1),
                              })
                            }
                            aria-label={`${ind.kind} period`}
                            className="w-14 rounded border border-border bg-transparent px-1.5 py-0.5 font-mono text-xs text-foreground focus:border-primary/50 focus:outline-none"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => removeIndicator(ind.id)}
                          aria-label={`Remove ${indicatorLabel(ind)}`}
                          className="ml-auto rounded p-1 text-muted-foreground hover:text-loss"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-1 border-t border-border pt-2">
                    {(["ema", "sma", "wma", "supertrend", "bb", "vwap", "rsi", "stoch", "atr", "mfi", "obv", "macd", "volume"] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => addIndicator(newIndicator(kind, indicators))}
                        className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 font-mono text-xs uppercase text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                      >
                        <span className="text-xs leading-none">＋</span>
                        {kind}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div ref={chartAreaRef} className="relative min-h-0 flex-1">
            {/* Floating annotation toolbar — shown while an annotation is
                selected; drag it anywhere like TradingView's. */}
            {selected && (
              <div
                ref={objBarRef}
                onPointerDown={onObjBarPointerDown}
                onPointerMove={onObjBarPointerMove}
                onPointerUp={onObjBarPointerUp}
                onPointerCancel={onObjBarPointerUp}
                data-menu-root title="Drag to move · edit the selected mark"
                style={objPos ? { left: objPos.x, top: objPos.y } : undefined}
                className={cn(
                  "absolute z-30 flex max-w-[95%] flex-wrap touch-none select-none items-center gap-1 rounded-xl border border-border bg-popover/95 px-2 py-1.5 shadow-2xl backdrop-blur",
                  objPos ? "" : "left-1/2 top-2 -translate-x-1/2"
                )}
              >
                <span className="mr-1 max-w-24 shrink-0 truncate px-1 font-mono text-xs uppercase text-primary">
                  {drawingLabel(selected)}
                </span>

                {(selected.type === "text" || selected.type === "note") && (
                  <div className="relative shrink-0" data-menu-root>
                    <button
                      type="button"
                      onClick={() => toggleMenu("textSize")}
                      aria-expanded={openMenu === "textSize"}
                      aria-label="Text size"
                      title="Text size"
                      className={cn(
                        "rounded-md px-1.5 py-1 font-mono text-xs leading-4 transition-colors",
                        openMenu === "textSize"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {selected.fontSize ?? (selected.type === "note" ? 12 : 14)}px
                    </button>
                    {openMenu === "textSize" && (
                      <div className="absolute left-0 top-full z-40 mt-2 w-16 rounded-xl border border-border bg-popover p-1 shadow-2xl">
                        {[11, 12, 14, 18, 24].map((size) => (
                          <button
                            key={size}
                            type="button"
                            onClick={() => {
                              updateSelected({ fontSize: size });
                              setOpenMenu(null);
                            }}
                            className={cn(
                              "flex w-full items-center justify-center rounded-md py-1 font-mono text-xs transition-colors",
                              (selected.fontSize ?? (selected.type === "note" ? 12 : 14)) === size
                                ? "bg-muted text-foreground"
                                : "text-muted-foreground hover:bg-accent hover:text-foreground"
                            )}
                          >
                            {size}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {(selected.type === "text" || selected.type === "note") && (
                  <input
                    value={selected.text ?? ""}
                    onChange={(event) =>
                      chartHandle.current?.updateDrawing(selected.id, {
                        text: event.target.value,
                      })
                    }
                    placeholder="Label"
                    aria-label="Annotation text"
                    className="w-28 shrink-0 cursor-text rounded border border-border bg-transparent px-1.5 py-0.5 text-xs focus:border-primary/50 focus:outline-none"
                  />
                )}

                <label
                  className="relative h-4 w-4 shrink-0 cursor-pointer rounded-full border-2 border-border"
                  style={{ backgroundColor: selected.color }}
                  title="Pick any colour"
                >
                  <input
                    type="color"
                    value={selected.color}
                    onChange={(event) =>
                      chartHandle.current?.updateDrawing(selected.id, {
                        color: event.target.value,
                      })
                    }
                    aria-label="Drawing colour"
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>

                <span className="mx-1 h-4 w-px shrink-0 bg-border" />

                <div className="relative shrink-0" data-menu-root>
                  <button
                    type="button"
                    onClick={() => toggleMenu("objWidth")}
                    aria-expanded={openMenu === "objWidth"}
                    aria-label="Drawing width"
                    title="Line width"
                    className={cn(
                      "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
                      openMenu === "objWidth"
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    )}
                  >
                    {widthSample(selected.width)}
                  </button>
                  {openMenu === "objWidth" && (
                    <div className="absolute left-0 top-full z-40 mt-2 w-20 rounded-xl border border-border bg-popover p-1 shadow-2xl">
                      {DRAWING_WIDTHS.map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => {
                            updateSelected({ width: w });
                            setOpenMenu(null);
                          }}
                          aria-label={`Line width ${w}`}
                          className={cn(
                            "flex w-full items-center justify-center rounded-md py-1.5 transition-colors",
                            selected.width === w
                              ? "bg-muted text-foreground"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          {widthSample(w)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateSelected({
                      style:
                        selected.style === "solid"
                          ? "dashed"
                          : selected.style === "dashed"
                            ? "dotted"
                            : "solid",
                    })
                  }
                  aria-label={`Line style ${selected.style}`}
                  title={`Line style: ${selected.style} — click to change`}
                  className="shrink-0 rounded-md px-1.5 py-1 font-mono text-xs leading-4 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {STROKE_STYLES.find((s) => s.id === (selected?.style ?? lineStyle))?.glyph}
                </button>

                {/* Background fill — for shapes that have one */}
                {(selected.type === "rect" ||
                  selected.type === "ellipse" ||
                  selected.type === "note" ||
                  selected.type === "fib") && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("objFill")}
                      aria-expanded={openMenu === "objFill"}
                      aria-label="Background colour"
                      title="Background colour and transparency"
                      className={cn(
                        "flex h-6 w-7 shrink-0 items-center justify-center rounded-md transition-colors",
                        openMenu === "objFill"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      <PaintBucket className="h-3.5 w-3.5" />
                    </button>
                    {openMenu === "objFill" && (
                      <div className="absolute left-0 top-full z-40 mt-2 w-48 rounded-xl border border-border bg-popover p-3 shadow-2xl">
                        <p className="label mb-2">Background</p>
                        <label
                          className="mb-3 flex h-7 w-full cursor-pointer items-center gap-2 rounded-md border border-border px-2"
                          title="Pick any colour"
                        >
                          <span
                            className="h-4 w-4 shrink-0 rounded-full border border-border"
                            style={{ backgroundColor: selected.fillColor ?? selected.color }}
                          />
                          <span className="flex-1 font-mono text-xs uppercase text-muted-foreground">
                            Fill colour
                          </span>
                          <input
                            type="color"
                            value={selected.fillColor ?? selected.color}
                            onChange={(event) =>
                              updateSelected({ fillColor: event.target.value })
                            }
                            aria-label="Background colour"
                            className="h-5 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                          />
                        </label>
                        <div className="flex items-center gap-2">
                          <span className="w-8 text-xs text-muted-foreground">Fill</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round((selected.fillOpacity ?? 0.18) * 100)}
                            onChange={(event) =>
                              updateSelected({
                                fillOpacity: Number(event.target.value) / 100,
                              })
                            }
                            aria-label="Background opacity"
                            className="flex-1 accent-primary"
                          />
                          <span className="w-9 text-right font-mono text-xs text-foreground/80">
                            {Math.round((selected.fillOpacity ?? 0.18) * 100)}%
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Fib level editor */}
                {selected.type === "fib" && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("objFib")}
                      aria-expanded={openMenu === "objFib"}
                      aria-label="Fib settings"
                      title="Levels, fills and extension"
                      className={cn(
                        "flex h-6 w-7 shrink-0 items-center justify-center rounded-md transition-colors",
                        openMenu === "objFib"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                    </button>
                    {openMenu === "objFib" && (
                      <div className="absolute left-0 top-full z-40 mt-2 w-60 rounded-xl border border-border bg-popover p-3 shadow-2xl">
                        <p className="label mb-2">Fib settings</p>
                        <label className="mb-1 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={selected.showFills !== false}
                            onChange={(event) =>
                              updateSelected({ showFills: event.target.checked })
                            }
                            className="accent-primary"
                          />
                          Background fills
                        </label>
                        <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={selected.extendRight === true}
                            onChange={(event) =>
                              updateSelected({ extendRight: event.target.checked })
                            }
                            className="accent-primary"
                          />
                          Extend levels right
                        </label>
                        <p className="label mb-1">Levels</p>
                        <ul className="space-y-1">
                          {(selected.levels ?? defaultFibLevels()).map((lv, i) => (
                            <li key={i} className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={lv.visible}
                                onChange={(event) => {
                                  const levels = [
                                    ...(selected.levels ?? defaultFibLevels()),
                                  ];
                                  levels[i] = { ...lv, visible: event.target.checked };
                                  setFibLevels(levels);
                                }}
                                aria-label={`Show level ${lv.ratio}`}
                                className="accent-primary"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const levels = [
                                    ...(selected.levels ?? defaultFibLevels()),
                                  ];
                                  const used = new Set(levels.map((l) => l.color));
                                  levels[i] = {
                                    ...lv,
                                    color:
                                      COLORS.find((c) => !used.has(c)) ?? COLORS[0],
                                  };
                                  setFibLevels(levels);
                                }}
                                aria-label={`Colour for level ${lv.ratio}`}
                                title="Cycle level colour"
                                className="h-3 w-3 shrink-0 rounded-full border border-border"
                                style={{ backgroundColor: lv.color ?? selected.color }}
                              />
                              <input
                                type="number"
                                step={0.001}
                                value={lv.ratio}
                                onChange={(event) => {
                                  const levels = [
                                    ...(selected.levels ?? defaultFibLevels()),
                                  ];
                                  levels[i] = {
                                    ...lv,
                                    ratio: Number(event.target.value) || 0,
                                  };
                                  setFibLevels(levels);
                                }}
                                aria-label={`Ratio for level ${i}`}
                                className="w-20 rounded border border-border bg-transparent px-1.5 py-0.5 font-mono text-xs text-foreground focus:border-primary/50 focus:outline-none"
                              />
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          onClick={() => setFibLevels(defaultFibLevels())}
                          className="mt-2 text-xs text-primary hover:underline"
                        >
                          Reset levels
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <span className="mx-1 h-4 w-px shrink-0 bg-border" />

                <button
                  type="button"
                  onClick={() => chartHandle.current?.duplicateDrawing(selected.id)}
                  aria-label="Duplicate annotation"
                  title="Duplicate"
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    chartHandle.current?.updateDrawing(selected.id, {
                      locked: !selected.locked,
                    })
                  }
                  aria-label={selected.locked ? "Unlock annotation" : "Lock annotation"}
                  title={selected.locked ? "Unlock" : "Lock"}
                  className={cn(
                    "shrink-0 rounded p-1 hover:bg-accent",
                    selected.locked
                      ? "text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {selected.locked ? (
                    <Lock className="h-3.5 w-3.5" />
                  ) : (
                    <LockOpen className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    chartHandle.current?.removeDrawing(selected.id);
                    setSelectedId(null);
                  }}
                  disabled={selected.locked}
                  aria-label="Delete annotation"
                  title={selected.locked ? "Unlock to delete" : "Delete"}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-loss/10 hover:text-loss disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                >
                  <IconTrash className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <TradingChart
              symbol={signal.symbol}
              interval={interval}
              limit={RANGE_LIMIT[bars] ?? Math.max(500, bars)}
              priority
              visibleBars={RANGE_VISIBLE[bars] ?? bars}
              height="full"
              marker={marker}
              revealSignal={revealSignal}
              onAlertChange={(id, price) => updateAlert(id, { price })}
              indicators={indicators}
              chartType={chartType}
              priceScaleMode={scaleMode}
              hiddenIndicatorIds={hiddenIndicators}
              onToggleIndicator={(id) =>
                setHiddenIndicators((prev) =>
                  prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                )
              }
              magnet={magnet}
              hideDrawings={hideDrawings}
              alerts={symbolAlerts}
              tool={tool}
              color={color}
              lineWidth={lineWidth}
              lineStyle={lineStyle}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onToolChange={setTool}
              onAlertCreate={openAlert}
              onContextMenu={setContextMenu}
              onEditDrawing={openDrawingEditor}
              onReplayState={onReplayState}
              replayIndex={replay?.index ?? null}
              syncTime={syncTime}
              onCrosshairSync={onCrosshairSync}
              gridVisible={gridVisible}
              onLastClose={setLastClose}
              handleRef={chartHandle}
              lazy={false}
              className="h-full"
            />
            {/* Replay control bar — step, play, seek, exit */}
            {replay && (
              <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-border bg-popover/95 px-2.5 py-1.5 shadow-2xl backdrop-blur">
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    chartHandle.current?.replayExit();
                  }}
                  aria-label="Exit replay"
                  title="Exit replay"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                <span className="mx-0.5 h-4 w-px bg-border" />
                <button
                  type="button"
                  onClick={() => chartHandle.current?.replayStep(-1)}
                  disabled={replay.index <= 1}
                  aria-label="Step back"
                  title="Step back one bar"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                >
                  <StepBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (replay.index >= replay.total - 1) {
                      // Restart playback from a third of the way back.
                      chartHandle.current?.replaySeek(
                        Math.max(1, Math.floor(replay.total * 0.6))
                      );
                    }
                    setPlaying((on) => !on);
                  }}
                  aria-label={playing ? "Pause" : "Play"}
                  title={playing ? "Pause" : "Play"}
                  className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/15 text-primary transition-colors hover:bg-primary/25"
                >
                  {playing ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => chartHandle.current?.replayStep(1)}
                  disabled={replay.index >= replay.total}
                  aria-label="Step forward"
                  title="Step forward one bar"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                >
                  <StepForward className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSpeedIdx((i) => (i + 1) % REPLAY_SPEEDS.length)
                  }
                  aria-label="Playback speed"
                  title="Playback speed"
                  className="rounded-md px-1.5 py-1 font-mono text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {REPLAY_SPEEDS[speedIdx].label}
                </button>
                <span className="mx-0.5 h-4 w-px bg-border" />
                <input
                  type="range"
                  min={2}
                  max={replay.total}
                  value={replay.index}
                  onChange={(event) =>
                    chartHandle.current?.replaySeek(Number(event.target.value))
                  }
                  aria-label="Replay position"
                  className="w-36 accent-primary"
                />
                <span className="font-mono text-xs text-muted-foreground">
                  {replay.index}/{replay.total}
                </span>
              </div>
            )}

            {/* Favourite tools — pinned from the rail flyouts, draggable */}
            {favs.length > 0 && (
              <div
                ref={favBarRef}
                onPointerDown={onFavBarPointerDown}
                onPointerMove={onFavBarPointerMove}
                onPointerUp={onFavBarPointerUp}
                onPointerCancel={onFavBarPointerUp}
                data-menu-root
                title="Favourite tools — drag to reposition"
                style={favPos ? { left: favPos.x, top: favPos.y } : undefined}
                className={cn(
                  "absolute z-30 flex touch-none select-none items-center gap-0.5 rounded-xl border border-border bg-popover/95 p-1 shadow-2xl backdrop-blur",
                  favPos ? "" : "left-16 top-2"
                )}
              >
                {favs
                  .map((id) => TOOLS.find((t) => t.id === id))
                  .filter((t): t is (typeof TOOLS)[number] => !!t)
                  .map((t) => {
                    const Icon = t.icon;
                    const active = tool === t.id;
                    return (
                      <div key={t.id} className="group relative">
                        <button
                          type="button"
                          onClick={() => armTool(t.id)}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            toggleFav(t.id);
                          }}
                          title={`${t.label} — ${t.hint} · right-click to unpin`}
                          aria-label={t.label}
                          aria-pressed={active}
                          className={cn(
                            "flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
                            active
                              ? "bg-primary/15 text-primary"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          <Icon className="h-4 w-4" />
                        </button>
                        <span
                          role="button"
                          aria-label={`Unfavourite ${t.label}`}
                          title="Remove from favourites"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFav(t.id);
                          }}
                          className="absolute -right-1 -top-1 hidden rounded-full border border-border bg-popover p-px text-muted-foreground transition-colors hover:text-loss group-hover:block"
                        >
                          <X className="h-2 w-2" />
                        </span>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* Alert creation dialog — pick direction before it arms */}
            {alertDraft && (
              <div
                role="dialog"
                aria-label={`New price alert for ${signal.symbol}`}
                data-menu-root
                className="popover-surface absolute top-4 z-40 mx-2 w-[min(20rem,calc(100%-1rem))] rounded-xl p-3 sm:left-1/2 sm:mx-0 sm:-translate-x-1/2"
              >
                <p className="label mb-2">New alert · {signal.symbol}</p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!alertPriceValid) return;
                    addAlert({
                      symbol: signal.symbol,
                      price: parsedAlertPrice,
                      direction: alertDirection,
                    });
                    setAlertDraft(null);
                  }}
                >
                  <label className="block">
                    <span className="label mb-1 block">Price</span>
                    <input
                      ref={alertPriceRef}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      value={alertPrice}
                      onChange={(event) => setAlertPrice(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.stopPropagation();
                          setAlertDraft(null);
                        }
                      }}
                      aria-invalid={!alertPriceValid}
                      aria-describedby="alert-price-hint"
                      className={cn(
                        "h-9 w-full rounded-lg border bg-card px-2.5 font-mono text-base text-foreground outline-none transition-colors ease-soft focus:border-ring sm:text-sm",
                        alertPriceValid ? "border-input" : "border-destructive"
                      )}
                    />
                  </label>
                  <p
                    id="alert-price-hint"
                    className={cn("mt-1 text-xs", alertPriceValid ? "text-muted-foreground" : "text-destructive")}
                  >
                    {alertPriceHint}
                  </p>
                  <fieldset className="mb-3 mt-3">
                    <legend className="label mb-1">When the price</legend>
                    <div className="flex gap-1">
                      {(
                        [
                          ["cross", "Crosses"],
                          ["above", "Goes above"],
                          ["below", "Goes below"],
                        ] as Array<[AlertDirection, string]>
                      ).map(([dir, label]) => (
                        <button
                          key={dir}
                          type="button"
                          aria-pressed={alertDirection === dir}
                          onClick={() => setAlertDirection(dir)}
                          className={cn(
                            "h-8 flex-1 rounded-md px-2 text-xs font-medium transition-colors ease-soft",
                            alertDirection === dir
                              ? "bg-primary/15 text-primary"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setAlertDraft(null)}
                      className="flex-1 text-[13px] font-normal"
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={!alertPriceValid} className="flex-1 text-[13px]">
                      Create alert
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {/* Right-click menu, TradingView-style */}
            {contextMenu &&
              createPortal(
                <>
                <div
                  className="fixed inset-0 z-[70]"
                  onPointerDown={() => setContextMenu(null)}
                />
                <div
                  className="fixed z-[80] w-48 rounded-xl border border-border bg-popover p-1.5 shadow-2xl"
                  style={{
                    left: Math.min(contextMenu.x, window.innerWidth - 208),
                    top: Math.min(contextMenu.y, window.innerHeight - 150),
                  }}
                >
                  <button
                    type="button"
                    disabled={contextMenu.price == null}
                    onClick={() => {
                      if (contextMenu.price == null) return;
                      openAlert(contextMenu.price);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    Add alert at {contextMenu.price != null ? formatPrice(contextMenu.price) : "—"}
                  </button>
                  <button
                    type="button"
                    disabled={contextMenu.price == null}
                    onClick={() => {
                      if (contextMenu.price != null) {
                        void navigator.clipboard?.writeText(String(contextMenu.price));
                      }
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    Copy price
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      chartHandle.current?.clearDrawings();
                      setSelectedId(null);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    Clear drawings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      chartHandle.current?.resetView();
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    Reset view
                  </button>
                </div>
                </>
              , document.body)
            }
          </div>
        </div>
      </div>
    </div>
  );
}
