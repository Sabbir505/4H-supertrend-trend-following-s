"use client";

import { useCallback, useSyncExternalStore } from "react";

export type AlertDirection = "above" | "below" | "cross";

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  /** Which side of the level fires the alert. */
  direction: AlertDirection;
  note?: string;
  createdAt: number;
  /** Set when the alert fired; null while armed. */
  triggeredAt?: number | null;
}

const STORAGE_KEY = "tradeedge.alerts.v1";
const listeners = new Set<() => void>();
let snapshot: PriceAlert[] | null = null;
let snapshotRaw: string | null = null;

function isAlert(value: unknown): value is PriceAlert {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<PriceAlert>;
  return (
    typeof a.id === "string" &&
    typeof a.symbol === "string" &&
    typeof a.price === "number" &&
    Number.isFinite(a.price) &&
    (a.direction === "above" ||
      a.direction === "below" ||
      a.direction === "cross")
  );
}

function read(): PriceAlert[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage disabled — alerts simply do not persist.
  }
  if (snapshot && raw === snapshotRaw) return snapshot;

  let parsed: PriceAlert[] = [];
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) parsed = value.filter(isAlert);
    } catch {
      parsed = [];
    }
  }
  snapshot = parsed;
  snapshotRaw = raw;
  return parsed;
}

// Server render has no store. The empty array must be cached — React warns
// (and can loop) when getServerSnapshot returns a fresh object every call.
const EMPTY: PriceAlert[] = [];

function readServer(): PriceAlert[] {
  return EMPTY;
}

function write(next: PriceAlert[]) {
  const raw = JSON.stringify(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Quota — keep the in-memory copy so the session still works.
  }
  snapshot = next;
  snapshotRaw = raw;
  listeners.forEach((fn) => fn());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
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

export function newAlertId(): string {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Did price move across the level since the last tick?
 *
 * `previous` is the last observed price. A level that was already past on the
 * first tick does not fire — otherwise re-arming an alert above spot would
 * ring immediately instead of when price actually gets there.
 */
export function crossedLevel(
  alert: PriceAlert,
  previous: number | null,
  current: number
): boolean {
  if (previous == null) return false;

  switch (alert.direction) {
    case "above":
      return previous <= alert.price && current > alert.price;
    case "below":
      return previous >= alert.price && current < alert.price;
    case "cross":
      return (
        (previous <= alert.price && current > alert.price) ||
        (previous >= alert.price && current < alert.price)
      );
  }
}

export function useAlerts() {
  const alerts = useSyncExternalStore(subscribe, read, readServer);

  const add = useCallback(
    (alert: Omit<PriceAlert, "id" | "createdAt" | "triggeredAt">) => {
      const next: PriceAlert = {
        ...alert,
        symbol: alert.symbol.toUpperCase(),
        id: newAlertId(),
        createdAt: Date.now(),
        triggeredAt: null,
      };
      write([...read(), next]);
      return next.id;
    },
    []
  );

  const remove = useCallback((id: string) => {
    write(read().filter((a) => a.id !== id));
  }, []);

  const update = useCallback((id: string, patch: Partial<PriceAlert>) => {
    write(read().map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }, []);

  const rearm = useCallback((id: string) => {
    write(read().map((a) => (a.id === id ? { ...a, triggeredAt: null } : a)));
  }, []);

  const clearTriggered = useCallback(() => {
    write(read().filter((a) => !a.triggeredAt));
  }, []);

  return { alerts, add, remove, update, rearm, clearTriggered };
}
