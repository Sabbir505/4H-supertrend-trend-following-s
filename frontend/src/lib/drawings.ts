"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { API_BASE_URL, apiHeaders } from "@/lib/api";

export type DrawingType =
  | "trendline"
  | "ray"
  | "extline"
  | "hline"
  | "hray"
  | "vline"
  | "rect"
  | "brush"
  | "text"
  | "fib"
  | "arrow"
  | "ellipse"
  | "crossline"
  | "note"
  | "longpos"
  | "shortpos";

export type StrokeStyle = "solid" | "dashed" | "dotted";

/** A point anchored to a bar (t = epoch seconds) and a price level (p). */
export interface DrawingPoint {
  t: number;
  p: number;
}

/** One fib retracement level: its ratio, visibility and optional colour. */
export interface FibLevel {
  ratio: number;
  visible: boolean;
  color?: string;
}

/** The default fib ratios, 0 at the second anchor and 1 at the first. */
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

export function defaultFibLevels(): FibLevel[] {
  return FIB_LEVELS.map((ratio) => ({ ratio, visible: true }));
}

export interface Drawing {
  id: string;
  type: DrawingType;
  points: DrawingPoint[];
  color: string;
  /** Stroke width in px. */
  width: number;
  style: StrokeStyle;
  /** Locked drawings render but cannot be moved or deleted by dragging. */
  locked?: boolean;
  /** Label for `text` drawings, also used as an optional caption elsewhere. */
  text?: string;
  /** Fill colour for shapes (rect, fib); falls back to `color`. */
  fillColor?: string;
  /** Fill opacity, 0..1 — TradingView's background transparency. */
  fillOpacity?: number;
  /** Fib: shade the bands between levels. */
  showFills?: boolean;
  /** Fib: run the level lines out to the right edge. */
  extendRight?: boolean;
  /** Fib: per-level ratios and visibility. */
  levels?: FibLevel[];
  /** Font size for text/note drawings. */
  fontSize?: number;
  createdAt: number;
}

export const DRAWING_WIDTHS = [1, 2, 3, 4];

const PREFIX = "tradeedge.drawings.v1";

/**
 * One store per symbol, not per timeframe: an anchor is a timestamp and a
 * price, which mean the same thing on every interval.
 */
export function storageKey(symbol: string): string {
  return `${PREFIX}:${symbol.toUpperCase()}`;
}

function isPoint(value: unknown): value is DrawingPoint {
  const pt = value as Partial<DrawingPoint>;
  return (
    !!pt &&
    typeof pt.t === "number" &&
    typeof pt.p === "number" &&
    Number.isFinite(pt.t) &&
    Number.isFinite(pt.p)
  );
}

function isFibLevel(value: unknown): value is FibLevel {
  const lv = value as Partial<FibLevel>;
  return (
    !!lv &&
    typeof lv.ratio === "number" &&
    Number.isFinite(lv.ratio) &&
    typeof lv.visible === "boolean"
  );
}

function isType(value: unknown): value is DrawingType {
  return (
    value === "trendline" ||
    value === "ray" ||
    value === "extline" ||
    value === "hline" ||
    value === "hray" ||
    value === "vline" ||
    value === "rect" ||
    value === "brush" ||
    value === "text" ||
    value === "fib" ||
    value === "arrow" ||
    value === "ellipse" ||
    value === "crossline" ||
    value === "note" ||
    value === "longpos" ||
    value === "shortpos"
  );
}

/**
 * Records written before width/style/text existed are upgraded on read rather
 * than discarded, so an old chart keeps its annotations.
 */
function normalize(value: unknown): Drawing | null {
  if (!value || typeof value !== "object") return null;
  const d = value as Partial<Drawing>;
  if (typeof d.id !== "string" || !isType(d.type)) return null;
  if (!Array.isArray(d.points) || !d.points.every(isPoint)) return null;

  return {
    id: d.id,
    type: d.type,
    points: d.points,
    color: typeof d.color === "string" ? d.color : "#d9a441",
    width: typeof d.width === "number" ? d.width : 2,
    style:
      d.style === "dashed" || d.style === "dotted" || d.style === "solid"
        ? d.style
        : d.type === "hline" || d.type === "hray" || d.type === "vline" || d.type === "rect"
          ? "dashed"
          : "solid",
    locked: d.locked === true,
    text: typeof d.text === "string" ? d.text : undefined,
    fillColor: typeof d.fillColor === "string" ? d.fillColor : undefined,
    fillOpacity:
      typeof d.fillOpacity === "number" && d.fillOpacity >= 0 && d.fillOpacity <= 1
        ? d.fillOpacity
        : undefined,
    showFills: d.showFills === false ? false : undefined,
    extendRight: d.extendRight === true ? true : undefined,
    levels: Array.isArray(d.levels) && d.levels.every(isFibLevel) ? d.levels : undefined,
    fontSize:
      typeof d.fontSize === "number" && d.fontSize >= 8 && d.fontSize <= 40
        ? d.fontSize
        : undefined,
    createdAt: typeof d.createdAt === "number" ? d.createdAt : Date.now(),
  };
}

// ─── Same-tab fan-out ─────────────────────────────────────────────────────────
// The grid card and the fullscreen chart are separate components reading the
// same store. The browser's `storage` event only fires in OTHER tabs, so an
// in-memory bus keeps sibling components in step inside one tab.

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

function emit(key: string): void {
  listeners.get(key)?.forEach((fn) => fn());
}

function subscribeKey(key: string, listener: Listener): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);

  function onStorage(event: StorageEvent) {
    // A null key means localStorage was cleared wholesale.
    if (event.key !== null && event.key !== key) return;
    listener();
  }
  window.addEventListener("storage", onStorage);

  return () => {
    const current = listeners.get(key);
    current?.delete(listener);
    if (current && current.size === 0) listeners.delete(key);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Read the store for one key. Wrapped so `useSyncExternalStore` sees a stable
 * snapshot between reads: the parsed array is cached against the raw string
 * and reparsed only when localStorage actually changed.
 */
interface StoreSnapshot {
  list: Drawing[];
  canUndo: boolean;
  canRedo: boolean;
}

const EMPTY_SNAPSHOT: StoreSnapshot = { list: [], canUndo: false, canRedo: false };

const snapshotCache = new Map<string, { raw: string | null; data: StoreSnapshot }>();

/**
 * Full action history per key, TradingView-style: adds, edits, deletions and
 * clears are all undoable. `past` holds states before each recorded write,
 * `future` holds undone states.
 */
interface HistoryState {
  past: Drawing[][];
  future: Drawing[][];
}

const historyStates = new Map<string, HistoryState>();

function readStore(key: string): StoreSnapshot {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    // Storage disabled — fall through to an empty store.
  }
  const cached = snapshotCache.get(key);
  if (cached && cached.raw === raw) return cached.data;

  let data: Drawing[] = [];
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      data = parsed
        .map(normalize)
        .filter((d): d is Drawing => d !== null);
    }
  } catch {
    data = [];
  }
  const history = historyStates.get(key);
  const snapshot: StoreSnapshot = {
    list: data,
    canUndo: (history?.past.length ?? 0) > 0,
    canRedo: (history?.future.length ?? 0) > 0,
  };
  snapshotCache.set(key, { raw, data: snapshot });
  return snapshot;
}

function writeStore(key: string, drawings: Drawing[], record = true): void {
  const history = historyStates.get(key) ?? { past: [], future: [] };
  if (record) {
    // A new action makes the redo timeline obsolete and records the state
    // that existed just before it.
    history.past.push(readStore(key).list);
    history.future = [];
  }
  historyStates.set(key, history);

  let raw: string | null = null;
  try {
    raw = JSON.stringify(drawings);
    window.localStorage.setItem(key, raw);
  } catch {
    // Quota exceeded or storage disabled — the chart keeps working in-memory,
    // and the next read falls back to whatever localStorage still holds.
  }
  snapshotCache.set(key, {
    raw,
    data: {
      list: drawings,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
    },
  });
  emit(key);
}

function clearStore(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
  historyStates.delete(key);
  snapshotCache.set(key, { raw: null, data: { list: [], canUndo: false, canRedo: false } });
  emit(key);
}

// ─── Server sync (local-first, eventual write-back) ──────────────────────────
// localStorage stays the source of truth for the running chart; the server
// holds the same set so drawings survive a cleared browser or another device.

const SERVER_DIRTY = new Set<string>();
const serverTimers = new Map<string, ReturnType<typeof setTimeout>>();

function normalizeRemote(value: unknown): Drawing | null {
  return normalize(value);
}

async function pullFromServer(key: string, symbol: string): Promise<void> {
  try {
    const resp = await fetch(
      `${API_BASE_URL}/api/drawings/${encodeURIComponent(symbol)}`,
      { headers: apiHeaders() }
    );
    if (!resp.ok) return;
    const payload = (await resp.json()) as { drawings?: unknown[] };
    if (!Array.isArray(payload.drawings)) return;

    const remote = payload.drawings
      .map(normalizeRemote)
      .filter((d): d is Drawing => d !== null);
    const local = readStore(key).list;
    const byId = new Map(local.map((d) => [d.id, d]));
    let changed = false;
    for (const drawing of remote) {
      const mine = byId.get(drawing.id);
      // Remote wins only when it's newer — a newer local edit must survive.
      if (!mine || (drawing.createdAt ?? 0) > (mine.createdAt ?? 0)) {
        byId.set(drawing.id, drawing);
        changed = true;
      }
    }
    if (changed && !SERVER_DIRTY.has(key)) {
      writeStore(key, [...byId.values()]);
    }
  } catch {
    // Offline or backend down — localStorage keeps working.
  }
}

function pushToServer(key: string, symbol: string): void {
  SERVER_DIRTY.add(key);
  const existing = serverTimers.get(key);
  if (existing) clearTimeout(existing);
  serverTimers.set(
    key,
    setTimeout(async () => {
      serverTimers.delete(key);
      const drawings = readStore(key).list;
      try {
        await fetch(`${API_BASE_URL}/api/drawings/${encodeURIComponent(symbol)}`, {
          method: "PUT",
          headers: apiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ drawings }),
        });
        SERVER_DIRTY.delete(key);
      } catch {
        // Keep the dirty flag — the next edit retries the push.
      }
    }, 800)
  );
}

// Server render has no store. The empty snapshot must be cached — React warns
// (and can loop) when getServerSnapshot returns a fresh object every call.
function readStoreServer(): StoreSnapshot {
  return EMPTY_SNAPSHOT;
}

export function newDrawingId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Fold per-timeframe stores (`…:BTCUSDT:4h`) into the single per-symbol store
 * and drop the old keys. Runs once per chart mount and is a no-op afterwards.
 */
export function migrateLegacyDrawings(symbol: string): void {
  if (typeof window === "undefined") return;
  const target = storageKey(symbol);
  const prefix = `${target}:`;

  const legacyKeys: string[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(prefix)) legacyKeys.push(key);
    }
  } catch {
    return;
  }
  if (legacyKeys.length === 0) return;

  const merged = readStore(target).list;
  const seen = new Set(merged.map((d) => d.id));
  const added: Drawing[] = [];

  for (const key of legacyKeys) {
    for (const drawing of readStore(key).list) {
      if (seen.has(drawing.id)) continue;
      seen.add(drawing.id);
      added.push(drawing);
    }
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
    snapshotCache.delete(key);
  }

  if (added.length > 0) writeStore(target, [...merged, ...added]);
}

/**
 * Drawings for one symbol, backed by localStorage and shared across every
 * timeframe of that symbol.
 */
export function useDrawings(symbol: string) {
  const key = storageKey(symbol);

  useEffect(() => {
    migrateLegacyDrawings(symbol);
  }, [symbol]);


  const subscribe = useCallback(
    (listener: Listener) => subscribeKey(key, listener),
    [key]
  );
  const getSnapshot = useCallback(
    () => (typeof window === "undefined" ? readStoreServer() : readStore(key)),
    [key]
  );

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, readStoreServer);
  const drawings = snapshot.list;

  // Pull the server's set once per symbol, and push after every local edit.
  // Pushes are gated on the pull finishing: the mount render still holds the
  // pre-merge local set, and pushing that would clobber newer server copies.
  const pullDoneRef = useRef(false);
  useEffect(() => {
    pullDoneRef.current = false;
    void pullFromServer(key, symbol).finally(() => {
      pullDoneRef.current = true;
    });
    return () => {
      const timer = serverTimers.get(key);
      if (timer) {
        clearTimeout(timer);
        serverTimers.delete(key);
      }
    };
  }, [key, symbol]);

  useEffect(() => {
    if (!pullDoneRef.current) return;
    pushToServer(key, symbol);
  }, [drawings, key, symbol]);

  const addDrawing = useCallback(
    (drawing: Omit<Drawing, "id" | "createdAt">) => {
      const next: Drawing = {
        ...drawing,
        id: newDrawingId(),
        createdAt: Date.now(),
      };
      writeStore(key, [...readStore(key).list, next]);
      return next.id;
    },
    [key]
  );

  const updateDrawing = useCallback(
    (id: string, patch: Partial<Omit<Drawing, "id">>) => {
      writeStore(
        key,
        readStore(key).list.map((d) => (d.id === id ? { ...d, ...patch } : d))
      );
    },
    [key]
  );

  const removeDrawing = useCallback(
    (id: string) => {
      writeStore(key, readStore(key).list.filter((d) => d.id !== id));
    },
    [key]
  );

  const clearDrawings = useCallback(() => {
    clearStore(key);
  }, [key]);

  const undo = useCallback(() => {
    const history = historyStates.get(key);
    if (!history || history.past.length === 0) return;
    const current = readStore(key).list;
    const previous = history.past.pop()!;
    history.future.push(current);
    writeStore(key, previous, false);
  }, [key]);

  const redo = useCallback(() => {
    const history = historyStates.get(key);
    if (!history || history.future.length === 0) return;
    const current = readStore(key).list;
    const next = history.future.pop()!;
    history.past.push(current);
    writeStore(key, next, false);
  }, [key]);

  return {
    drawings,
    canUndo: snapshot.canUndo,
    canRedo: snapshot.canRedo,
    addDrawing,
    updateDrawing,
    removeDrawing,
    clearDrawings,
    undo,
    redo,
  };
}
