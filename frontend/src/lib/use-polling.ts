"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface PollingOptions {
  /** Pause the interval (the manual refresh still works). */
  enabled?: boolean;
  intervalMs?: number;
}

/**
 * Loads a resource, then keeps it fresh: on an interval while enabled, and
 * immediately when the tab becomes visible again (background tabs throttle
 * timers, so the data would otherwise look stale on return).
 *
 * `loading` is true only until the first result. Later refreshes keep the
 * current data on screen and report `refreshing` instead.
 *
 * `reload` is stable, so a page can call it from an effect when a filter
 * changes. The latest request always wins: a response that arrives after a
 * newer request was issued is dropped.
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  { enabled = true, intervalMs = 30_000 }: PollingOptions = {}
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const fetcherRef = useRef(fetcher);
  const requestId = useRef(0);
  const inFlight = useRef(false);
  const inFlightFetcher = useRef<(() => Promise<T>) | null>(null);
  const hasData = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    // The same request asked for again mid-flight (a page's own effect right
    // after mount, say) has nothing new to fetch. A different one does, and
    // supersedes the flight in progress.
    if (inFlight.current && inFlightFetcher.current === fetcherRef.current) {
      return;
    }
    const id = ++requestId.current;
    inFlight.current = true;
    inFlightFetcher.current = fetcherRef.current;
    if (hasData.current) setRefreshing(true);
    try {
      const result = await fetcherRef.current();
      // A newer request superseded this one — let it own the state.
      if (!alive.current || id !== requestId.current) return;
      hasData.current = true;
      setData(result);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (err) {
      if (!alive.current || id !== requestId.current) return;
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      if (alive.current && id === requestId.current) {
        inFlight.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void run();
    if (!enabled) return;
    const interval = setInterval(() => void run(), intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // `run` is stable; restarting the effect on `enabled` re-arms the timer.
  }, [run, enabled, intervalMs]);

  return { data, setData, error, loading, refreshing, updatedAt, reload: run };
}
