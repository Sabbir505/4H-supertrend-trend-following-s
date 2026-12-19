"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Popover } from "@base-ui/react/popover";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Columns2,
  LayoutGrid,
  Rows2,
  Square,
  X,
} from "lucide-react";
import { ChartWorkspace } from "@/components/chart-workspace";
import { DataControls } from "@/components/data-controls";
import { BleedLayout } from "@/components/dashboard-layout";
import { EmptyState, ErrorState, InlineNotice, PageLoading } from "@/components/page-states";
import { Button } from "@/components/ui/button";
import type { ChartHandle } from "@/components/trading-chart";
import { useNewSignalAlert } from "@/components/use-new-signal-alert";
import { getMonitoredSignals, type Signal } from "@/lib/api";
import { usePolling } from "@/lib/use-polling";
import { useWatchlist } from "@/lib/use-watchlist";
import { cn } from "@/lib/utils";

const QUALITY_DOTS: Record<string, string> = {
  A: "bg-profit",
  B: "bg-grade-b",
  C: "bg-grade-c",
  D: "bg-loss",
};

type Layout = "1" | "2h" | "2v" | "4";

const SLOT_COUNT: Record<Layout, number> = { "1": 1, "2h": 2, "2v": 2, "4": 4 };

const LAYOUTS: ReadonlyArray<{ value: Layout; label: string; icon: typeof Square }> = [
  { value: "1", label: "Single chart", icon: Square },
  { value: "2h", label: "2 columns", icon: Columns2 },
  { value: "2v", label: "2 rows", icon: Rows2 },
  { value: "4", label: "2 × 2 grid", icon: LayoutGrid },
];

/** Multi-chart grids only split once there is room for two usable charts. */
const GRID: Record<Layout, string> = {
  "1": "grid-cols-1 grid-rows-1",
  "2h": "grid-cols-1 grid-rows-1 sm:grid-cols-2 sm:grid-rows-1",
  "2v": "grid-cols-1 sm:grid-rows-2",
  "4": "grid-cols-1 sm:grid-cols-2 sm:grid-rows-2",
};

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

  const { data, error, loading, refreshing, updatedAt, reload } = usePolling(async () => {
    const monitored = await getMonitoredSignals();
    return { signals: monitored, monitored: monitored.map((s) => s.id) };
  }, { enabled: autoRefresh });
  const { error: watchError, setWatched } = useWatchlist(data?.monitored);

  // Restore the last session's layout once, then persist every change.
  // localStorage is client-only, so the restore has to follow hydration.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const restore = () => {
      const stored = loadStoredLayout();
      if (stored) {
        setLayout(stored.layout);
        setExtraIds(
          stored.extraIds.slice(0, 3).concat([null, null, null]).slice(0, 3)
        );
      }
      setRestored(true);
    };
    restore();
  }, []);

  // Writes wait for the restore, so the mount pass can never overwrite the
  // stored layout with the defaults.
  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(
        LAYOUT_KEY,
        JSON.stringify({ layout, extraIds } satisfies StoredLayout)
      );
    } catch {
      // Storage disabled — layout simply doesn't persist.
    }
  }, [restored, layout, extraIds]);
  /** Live chart handles per slot — lets arrow keys drive replay directly. */
  const slotHandles = useRef<Record<number, ChartHandle | null>>({});

  // The timeframe/range a trader picked follows them across tabs and
  // refreshes, so every coin opens on the same view while scanning.
  const [scanView, setScanView] = useState<{ timeframe?: string; bars?: number }>({});

  // Coins dropped from the watchlist leave the screen at once. The set clears
  // whenever the server's list changes, so a failed drop comes back with the
  // next poll instead of hiding a coin that is still monitored.
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [seenIds, setSeenIds] = useState(data?.monitored);
  if (data?.monitored !== seenIds) {
    setSeenIds(data?.monitored);
    setDropped(new Set());
  }
  const signals = useMemo(
    () => (data?.signals ?? []).filter((s) => !dropped.has(s.id)),
    [data, dropped]
  );

  /** Last known symbol per slot — keeps a slot on its coin when ids churn. */
  const [slotSymbols, setSlotSymbols] = useState<Array<string | null>>([null, null, null, null]);
  // Remember what each extra slot currently shows (adjusted during render).
  const shownSymbols = useMemo(() => {
    const next = [...slotSymbols];
    for (let slot = 1; slot <= 3; slot++) {
      const id = extraIds[slot - 1];
      const byId = id ? signals.find((s) => s.id === id) : undefined;
      if (byId) next[slot] = byId.symbol;
    }
    return next;
  }, [slotSymbols, extraIds, signals]);
  if (shownSymbols.some((symbol, i) => symbol !== slotSymbols[i])) {
    setSlotSymbols(shownSymbols);
  }

  // Slots follow the list. Signal ids change when the scanner re-detects a
  // coin, so fall back to matching on symbol before giving up — otherwise the
  // screen would jump mid-session.
  const [lastSymbol, setLastSymbol] = useState<string | null>(null);
  const active = useMemo(() => {
    const byId = activeId ? signals.find((s) => s.id === activeId) : undefined;
    if (byId) return byId;
    return (
      (lastSymbol ? signals.find((s) => s.symbol === lastSymbol) : undefined) ??
      signals[0] ??
      null
    );
  }, [signals, activeId, lastSymbol]);
  if (active && active.symbol !== lastSymbol) setLastSymbol(active.symbol);

  /** Point a slot at a coin (and make it the tracked tab when primary). */
  const setSlotCoin = useCallback(
    (slot: number, id: string | null) => {
      if (slot === 0) setActiveId(id);
      else setExtraIds((prev) => prev.map((v, i) => (i === slot - 1 ? id : v)));
    },
    []
  );

  const unmonitor = useCallback(
    async (id: string) => {
      // When a dropped coin was on screen, move to one of its neighbours
      // instead of snapping back to the top of the list.
      const droppingSlot = id === active?.id ? 0 : extraIds.indexOf(id) + 1;
      if (droppingSlot > 0) {
        const index = signals.findIndex((s) => s.id === id);
        const neighbour = signals[index + 1] ?? signals[index - 1] ?? null;
        setSlotCoin(droppingSlot, neighbour ? neighbour.id : null);
      }
      setDropped((prev) => new Set(prev).add(id));
      const ok = await setWatched(id, false);
      if (!ok) setDropped((prev) => new Set([...prev].filter((x) => x !== id)));
    },
    [active, extraIds, signals, setSlotCoin, setWatched]
  );
  // Ring when a brand-new signal lands at the top of the polled list.
  useNewSignalAlert(signals, autoRefresh);

  const slotCount = SLOT_COUNT[layout];

  /** Resolve a non-primary slot to a signal, with the same id→symbol fallback. */
  const resolveExtra = useCallback(
    (slot: number): Signal | null => {
      const id = extraIds[slot - 1];
      if (!id) return null;
      const byId = signals.find((s) => s.id === id);
      if (byId) return byId;
      const symbol = slotSymbols[slot];
      const bySymbol = symbol
        ? signals.find((s) => s.symbol === symbol)
        : undefined;
      return bySymbol ?? null;
    },
    [signals, extraIds, slotSymbols]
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
    [signals, active, focusedSlot, resolveExtra, setSlotCoin]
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
      <BleedLayout>
        <div className="p-4 sm:p-6">
          <PageLoading title="the monitor" layout="chart" />
        </div>
      </BleedLayout>
    );
  }

  if (!data) {
    return (
      <BleedLayout>
        <div className="p-4 sm:p-6">
          <ErrorState message={error} onRetry={() => void reload()} />
        </div>
      </BleedLayout>
    );
  }

  const focusedSignal = focusedSlot === 0 ? active : resolveExtra(focusedSlot);
  const LayoutIcon = LAYOUTS.find((l) => l.value === layout)?.icon ?? Square;

  return (
    <BleedLayout>
      <div className="flex h-full min-h-0 flex-col">
        {/* Slim toolbar: coin tabs on the left, layout and refresh on the right */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1.5 sm:px-3">
          {signals.length > 0 && (
            <div
              role="tablist"
              aria-label="Watched coins"
              className="flex min-w-0 basis-full items-center gap-1 overflow-x-auto sm:flex-1 sm:basis-0"
            >
              {signals.map((sig) => {
                const selected = sig.id === focusedSignal?.id;
                const isBuy = sig.direction === "BUY";
                return (
                  <div
                    key={sig.id}
                    className={cn(
                      "group flex shrink-0 items-center rounded-lg transition-colors ease-soft",
                      selected ? "bg-accent" : "hover:bg-muted"
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setSlotCoin(focusedSlot, sig.id)}
                      title={`${sig.symbol} · ${sig.interval.toUpperCase()} · quality ${sig.quality ?? "n/a"}`}
                      className="flex h-8 items-center gap-1.5 rounded-lg pl-2.5 pr-1.5 text-[13px] font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      {isBuy ? (
                        <ArrowUpRight className="size-3.5 text-profit" />
                      ) : (
                        <ArrowDownRight className="size-3.5 text-loss" />
                      )}
                      {sig.symbol}
                      {sig.quality && (
                        <span
                          aria-label={`Quality ${sig.quality}`}
                          className={cn(
                            "size-1.5 rounded-full",
                            QUALITY_DOTS[sig.quality] ?? "bg-muted-foreground"
                          )}
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`Stop watching ${sig.symbol}`}
                      title="Stop watching"
                      onClick={() => void unmonitor(sig.id)}
                      className={cn(
                        "mr-1 flex size-6 items-center justify-center rounded text-muted-foreground outline-none transition-colors ease-soft hover:bg-loss/10 hover:text-loss focus-visible:ring-2 focus-visible:ring-ring/60",
                        selected
                          ? "opacity-70 hover:opacity-100"
                          : "opacity-0 group-hover:opacity-70 focus-visible:opacity-100"
                      )}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className={cn("flex shrink-0 items-center gap-2", signals.length > 0 && "ml-auto")}>
            <Popover.Root>
              <Popover.Trigger
                render={
                  <Button
                    variant="outline"
                    aria-label="Chart layout"
                    className="h-8 gap-2 px-3 text-[13px] font-normal text-muted-foreground hover:text-foreground"
                  />
                }
              >
                <LayoutIcon className="size-3.5" />
                Layout
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner sideOffset={4} align="end" className="z-50 outline-none">
                  <Popover.Popup className="popover-surface w-48 rounded-lg p-1">
                    {LAYOUTS.map(({ value, label, icon: Icon }) => (
                      <button
                        key={value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={layout === value}
                        onClick={() => {
                          setLayout(value);
                          setFocusedSlot((f) => Math.min(f, SLOT_COUNT[value] - 1));
                        }}
                        className={cn(
                          "flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors ease-soft hover:bg-accent",
                          layout === value ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Icon className="size-3.5" />
                        {label}
                        {layout === value && <Check className="ml-auto size-3.5 text-primary" />}
                      </button>
                    ))}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
            <DataControls
              live={autoRefresh}
              onLiveChange={setAutoRefresh}
              onRefresh={() => void reload()}
              refreshing={refreshing}
              updatedAt={updatedAt}
            />
          </div>
        </div>

        {(error || watchError) && (
          <div className="px-2 pt-2 sm:px-3">
            <InlineNotice tone="error">
              {watchError ?? `Refresh failed (${error}). The charts show the last successful load.`}
            </InlineNotice>
          </div>
        )}

        {signals.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            <div className="w-full max-w-md">
              <EmptyState
                title="No watched coins yet"
                hint="Mark signals to watch on the Signals page and their charts open here."
                action={
                  <Link
                    href="/signals"
                    prefetch={false}
                    className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors ease-soft hover:bg-primary/85"
                  >
                    Go to Signals
                  </Link>
                }
              />
            </div>
          </div>
        ) : (
          <div className={cn("grid min-h-0 flex-1 gap-2 p-1.5 sm:p-2", GRID[layout])}>
            {Array.from({ length: slotCount }).map((_, slot) => {
              const signal = slot === 0 ? active : resolveExtra(slot);
              const focused = focusedSlot === slot;
              return (
                <div
                  key={slot}
                  onPointerDownCapture={() => setFocusedSlot(slot)}
                  className={cn(
                    "relative min-h-0 min-w-0 overflow-hidden rounded-xl",
                    slotCount > 1
                      ? focused
                        ? "ring-1 ring-primary/60"
                        : "ring-1 ring-border"
                      : ""
                  )}
                >
                  {signal ? (
                    <ChartWorkspace
                      key={`${slot}-${signal.id}`}
                      signal={signal}
                      onClose={slot > 0 ? () => setSlotCoin(slot, null) : undefined}
                      initialTimeframe={scanView.timeframe}
                      initialBars={scanView.bars}
                      onViewChange={setScanView}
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
                    <div className="panel flex h-full flex-col items-center justify-center gap-1 rounded-xl text-center">
                      <LayoutGrid className="size-5 text-muted-foreground/60" />
                      <p className="text-[13px] text-muted-foreground">
                        Empty slot. Pick a coin from the tabs above.
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </BleedLayout>
  );
}
