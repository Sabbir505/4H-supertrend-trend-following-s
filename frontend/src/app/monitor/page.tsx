"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DashboardLayout } from "@/components/dashboard-layout";
import { ChartWorkspace } from "@/components/chart-workspace";
import type { ChartHandle } from "@/components/trading-chart";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Columns2,
  RefreshCw,
  Rows2,
  Eye,
  LayoutGrid,
  Square,
  X,
} from "lucide-react";
import {
      getMonitoredSignals,
      toggleMonitor,
      Signal,
    } from "@/lib/api";
    import { cn } from "@/lib/utils";
    import { useNewSignalAlert } from "@/components/use-new-signal-alert";

const QUALITY_DOTS: Record<string, string> = {
  A: "bg-emerald-400",
  B: "bg-sky-400",
  C: "bg-amber-400",
  D: "bg-red-400",
};

type Layout = "1" | "2h" | "2v" | "4";

const SLOT_COUNT: Record<Layout, number> = { "1": 1, "2h": 2, "2v": 2, "4": 4 };

const LAYOUT_KEY = "tradeedge.monitor.layout.v1";

interface StoredLayout {
  layout: Layout;
  extraIds: Array<string | null>;
}

function loadStoredLayout(): StoredLayout | null {
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.layout === "string" &&
      parsed.layout in SLOT_COUNT &&
      Array.isArray(parsed.extraIds)
    ) {
      return parsed;
    }
  } catch {
    // Corrupt or unavailable storage — defaults apply.
  }
  return null;
}

export default function MonitorPage() {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Replay head per slot — survives chart remounts (scanner id churn). */
  const [replayBySlot, setReplayBySlot] = useState<
    Record<number, { index: number; total: number } | null>
  >({});

  /** Crosshair time shared across layout slots (multi-chart sync). */
  const [syncTime, setSyncTime] = useState<number | null>(null);
  const syncRaf = useRef<number | null>(null);
  const setSyncTimeThrottled = useCallback((time: number | null) => {
    if (syncRaf.current != null) return;
    syncRaf.current = requestAnimationFrame(() => {
      syncRaf.current = null;
      setSyncTime(time);
    });
  }, []);
  /** Multi-chart layout and the coin shown in each slot. */
  const [layout, setLayout] = useState<Layout>("1");
  const [extraIds, setExtraIds] = useState<Array<string | null>>([null, null, null]);
  const [focusedSlot, setFocusedSlot] = useState(0);
  const [openLayout, setOpenLayout] = useState(false);

  // Restore the last session's layout once, then persist every change.
  useEffect(() => {
    layoutPersistGate.current = true;
    const stored = loadStoredLayout();
    if (stored) {
      setLayout(stored.layout);
      setExtraIds(
        stored.extraIds.slice(0, 3).concat([null, null, null]).slice(0, 3)
      );
    }
  }, []);

  // Same mount-clobber guard as the chart view: never write on the mount
  // pass, only after the restore has had a chance to apply.
  const layoutPersistGate = useRef(true);
  useEffect(() => {
    if (layoutPersistGate.current) {
      layoutPersistGate.current = false;
      return;
    }
    try {
      window.localStorage.setItem(
        LAYOUT_KEY,
        JSON.stringify({ layout, extraIds } satisfies StoredLayout)
      );
    } catch {
      // Storage disabled — layout simply doesn't persist.
    }
  }, [layout, extraIds]);
  /** Last known symbol per slot — keeps a slot on its coin when ids churn. */
  const slotSymbols = useRef<Array<string | null>>([null, null, null, null]);
  /** Live chart handles per slot — lets arrow keys drive replay directly. */
  const slotHandles = useRef<Record<number, ChartHandle | null>>({});

  // The timeframe/range a trader picked follows them across tabs and
  // refreshes, so every coin opens on the same view while scanning.
  const scanView = useRef<{ timeframe?: string; bars?: number }>({});

  const fetchData = useCallback(async () => {
    try {
      const data = await getMonitoredSignals();
      setSignals(data);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to fetch monitored signals"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    if (!autoRefresh) return;
    const interval = setInterval(fetchData, 30000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchData]);

  const handleUnmonitor = async (id: string) => {
    try {
      await toggleMonitor(id);
    } catch {
      return;
    }
    // When a dropped coin was on screen, move to one of its neighbours
    // instead of snapping back to the top of the list.
    const droppingSlot = id === active?.id ? 0 : extraIds.indexOf(id) + 1;
    if (droppingSlot > 0) {
      const index = signals.findIndex((s) => s.id === id);
      const neighbour = signals[index + 1] ?? signals[index - 1] ?? null;
      setSlotCoin(droppingSlot, neighbour ? neighbour.id : null);
    }
    setSignals((prev) => prev.filter((s) => s.id !== id));
  };

  // Slots follow the list. Signal ids change when the scanner re-detects a
  // coin, so fall back to matching on symbol before giving up — otherwise the
  // screen would jump mid-session.
  const lastSymbolRef = useRef<string | null>(null);
  const active = useMemo(() => {
    const byId = activeId ? signals.find((s) => s.id === activeId) : undefined;
    if (byId) return byId;
    const symbol = lastSymbolRef.current;
    return (
      (symbol ? signals.find((s) => s.symbol === symbol) : undefined) ??
      signals[0] ??
      null
    );
  }, [signals, activeId]);

  useEffect(() => {
    if (active) lastSymbolRef.current = active.symbol;
  }, [active]);

  // Ring when a brand-new signal lands at the top of the polled list.
  useNewSignalAlert(signals, autoRefresh);

  const slotCount = SLOT_COUNT[layout];

  /** Resolve a non-primary slot to a signal, with the same id→symbol fallback. */
  const resolveExtra = useCallback(
    (slot: number): Signal | null => {
      const id = extraIds[slot - 1];
      if (!id) return null;
      const byId = signals.find((s) => s.id === id);
      if (byId) {
        slotSymbols.current[slot] = byId.symbol;
        return byId;
      }
      const symbol = slotSymbols.current[slot];
      const bySymbol = symbol
        ? signals.find((s) => s.symbol === symbol)
        : undefined;
      return bySymbol ?? null;
    },
    [signals, extraIds]
  );

  const stepTab = useCallback(
    (delta: number) => {
      if (signals.length === 0) return;
      const current =
        focusedSlot === 0 ? active : resolveExtra(focusedSlot);
      const index = current ? signals.findIndex((s) => s.id === current.id) : -1;
      if (index === -1) {
        setSlotCoin(focusedSlot, signals[0].id);
        return;
      }
      const next = (index + delta + signals.length) % signals.length;
      setSlotCoin(focusedSlot, signals[next].id);
    },
    [signals, active, focusedSlot, resolveExtra]
  );

  /** Point a slot at a coin (and make it the tracked tab when primary). */
  const setSlotCoin = useCallback(
    (slot: number, id: string | null) => {
      if (slot === 0) setActiveId(id);
      else setExtraIds((prev) => prev.map((v, i) => (i === slot - 1 ? id : v)));
    },
    []
  );

  // Arrow keys flip coins while scanning — unless the focused slot is in
  // replay, where they step the replay bar by bar like TradingView.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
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
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const replay = replayBySlot[focusedSlot];
      if (replay) {
        slotHandles.current[focusedSlot]?.replayStep(delta);
        event.preventDefault();
        return;
      }
      stepTab(delta);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepTab, replayBySlot, focusedSlot]);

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
      <div className="flex h-[calc(100dvh-3rem)] flex-col sm:h-[calc(100dvh-4rem)]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 pb-3 animate-fade-in-up">
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="text-2xl font-bold text-foreground">Monitor</h1>
            <span className="truncate text-sm text-muted-foreground">
              {signals.length} monitored signal{signals.length === 1 ? "" : "s"}
              {signals.length > 0 && (
                <span className="hidden md:inline">
                  {" "}
                  · ← → to switch coins
                </span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {/* Layout picker — 1, 2 side-by-side, 2 stacked, 2×2 */}
            <div className="relative">
              <button
                onClick={() => setOpenLayout((open) => !open)}
                aria-expanded={openLayout}
                aria-label="Chart layout"
                title="Chart layout"
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg glass text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {layout === "1" ? (
                  <Square className="w-3.5 h-3.5" />
                ) : layout === "2h" ? (
                  <Columns2 className="w-3.5 h-3.5" />
                ) : layout === "2v" ? (
                  <Rows2 className="w-3.5 h-3.5" />
                ) : (
                  <LayoutGrid className="w-3.5 h-3.5" />
                )}
              </button>
              {openLayout && (
                <div className="absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-border bg-[#14120e] p-2 shadow-2xl">
                  {(
                    [
                      ["1", "Single chart"],
                      ["2h", "2 columns"],
                      ["2v", "2 rows"],
                      ["4", "2 × 2 grid"],
                    ] as Array<[Layout, string]>
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      onClick={() => {
                        setLayout(value);
                        setFocusedSlot((f) => Math.min(f, SLOT_COUNT[value] - 1));
                        setOpenLayout(false);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                        layout === value
                          ? "bg-[#d9a441]/10 text-[#d9a441]"
                          : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground"
                      )}
                    >
                      {value === "1" ? (
                        <Square className="h-3.5 w-3.5" />
                      ) : value === "2h" ? (
                        <Columns2 className="h-3.5 w-3.5" />
                      ) : value === "2v" ? (
                        <Rows2 className="h-3.5 w-3.5" />
                      ) : (
                        <LayoutGrid className="h-3.5 w-3.5" />
                      )}
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              onClick={() => setAutoRefresh(!autoRefresh)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg glass text-xs"
            >
              <div
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  autoRefresh
                    ? "bg-emerald-400 animate-pulse"
                    : "bg-muted-foreground/40"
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

        {signals.length === 0 ? (
          <div className="glass rounded-2xl">
            <div className="flex flex-col items-center justify-center h-52 text-muted-foreground">
              <Eye className="w-8 h-8 mb-2 opacity-30" />
              <p className="text-sm">
                No monitored signals yet — mark some on the Signals page
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Coin tabs */}
            <div
              role="tablist"
              aria-label="Monitored coins"
              className="flex shrink-0 items-end gap-1 overflow-x-auto border-b border-border"
            >
              {signals.map((sig) => {
                const focusedSig =
                  focusedSlot === 0 ? active : resolveExtra(focusedSlot);
                const selected = sig.id === focusedSig?.id;
                const isBuy = sig.direction === "BUY";
                return (
                  <button
                    key={sig.id}
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setSlotCoin(focusedSlot, sig.id)}
                    className={cn(
                      "group flex shrink-0 items-center gap-1.5 rounded-t-lg border-b-2 px-3.5 py-2 text-xs font-bold transition-colors",
                      selected
                        ? "border-[#d9a441] bg-white/[0.04] text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-white/[0.02] hover:text-foreground"
                    )}
                  >
                    {isBuy ? (
                      <ArrowUpRight className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <ArrowDownRight className="w-3 h-3 text-red-400" />
                    )}
                    <span className="uppercase tracking-wide">{sig.symbol}</span>
                    {sig.quality && (
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          QUALITY_DOTS[sig.quality] ?? "bg-muted-foreground"
                        )}
                        title={`Quality ${sig.quality}`}
                      />
                    )}
                    <span
                      role="button"
                      aria-label={`Stop monitoring ${sig.symbol}`}
                      title="Stop monitoring"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleUnmonitor(sig.id);
                      }}
                      className={cn(
                        "-mr-1 rounded p-0.5 text-muted-foreground/50 transition-colors hover:bg-red-500/10 hover:text-red-400",
                        selected
                          ? "opacity-70 hover:opacity-100"
                          : "opacity-0 group-hover:opacity-70"
                      )}
                    >
                      <X className="w-3 h-3" />
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Chart slots — one coin each, focused slot highlighted */}
            <div
              className={cn(
                "grid min-h-0 flex-1 animate-fade-in-up gap-1",
                layout === "1" && "grid-cols-1 grid-rows-1",
                layout === "2h" && "grid-cols-2 grid-rows-1",
                layout === "2v" && "grid-cols-1 grid-rows-2",
                layout === "4" && "grid-cols-2 grid-rows-2"
              )}
            >
              {Array.from({ length: slotCount }).map((_, slot) => {
                const signal = slot === 0 ? active : resolveExtra(slot);
                const focused = focusedSlot === slot;
                return (
                  <div
                    key={slot}
                    onPointerDownCapture={() => setFocusedSlot(slot)}
                    className={cn(
                      "relative min-h-0 min-w-0 overflow-hidden rounded-lg",
                      focused
                        ? "ring-1 ring-[#d9a441]/50"
                        : "ring-1 ring-transparent"
                    )}
                  >
                    {signal ? (
                      <ChartWorkspace
                        key={`${slot}-${signal.id}`}
                        signal={signal}
                        onClose={slot > 0 ? () => setSlotCoin(slot, null) : undefined}
                        initialTimeframe={scanView.current.timeframe}
                        initialBars={scanView.current.bars}
                        onViewChange={(view) => {
                          scanView.current = view;
                        }}
                        replay={replayBySlot[slot] ?? null}
                        onReplayState={(state) =>
                          setReplayBySlot((prev) => ({ ...prev, [slot]: state }))
                        }
                        syncTime={syncTime}
                        onCrosshairSync={
                          slotCount > 1 ? setSyncTimeThrottled : undefined
                        }
                        onHandleReady={(handle) => {
                          slotHandles.current[slot] = handle;
                        }}
                        className="h-full"
                      />
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
                        <LayoutGrid className="h-6 w-6 opacity-30" />
                        <p className="text-xs">
                          Empty slot — pick a coin from the tabs above
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
