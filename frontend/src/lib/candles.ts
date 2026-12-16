import { getCandles, type Candle, type CandleSeries } from "@/lib/api";

export type { Candle, CandleSeries };

const TTL_MS = 60_000;

/**
 * One entry per symbol+interval holding the deepest series fetched so far.
 *
 * Keying on the limit as well meant a 300-bar grid card and a 500-bar chart
 * for the same symbol were two cache misses and two upstream Binance calls.
 * Now the deeper series wins and shorter requests are sliced out of it.
 */
type CacheEntry = { at: number; limit: number; data: CandleSeries };

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, { limit: number; promise: Promise<CandleSeries> }>();

/**
 * Cap concurrent candle requests. A grid can mount a dozen charts at once and
 * each one hits the backend, which in turn calls Binance — queueing keeps both
 * ends responsive instead of saturating the API threadpool.
 */
const MAX_CONCURRENT = 6;
let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

function keyFor(symbol: string, interval: string): string {
  return `${symbol.toUpperCase()}:${interval}`;
}

function sliceFor(data: CandleSeries, limit: number): CandleSeries {
  if (data.candles.length <= limit) return data;
  return { ...data, candles: data.candles.slice(-limit) };
}

/**
 * Candles for one symbol/interval, cached for a minute in the tab.
 *
 * The same symbol shows up in several places at once (grid card, fullscreen
 * chart, signal table), so the cache keeps the backend from re-fetching the
 * same klines and the chart from re-mounting with a fresh series.
 *
 * `priority` skips the concurrency queue: the chart the user is actually
 * looking at should not wait behind a grid of cards loading sparklines.
 */
export function fetchCandles(
  symbol: string,
  interval = "4h",
  limit = 300,
  options: { priority?: boolean } = {}
): Promise<CandleSeries> {
  const key = keyFor(symbol, interval);

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS && hit.limit >= limit) {
    return Promise.resolve(sliceFor(hit.data, limit));
  }

  const pending = inflight.get(key);
  if (pending && pending.limit >= limit) {
    return pending.promise.then((data) => sliceFor(data, limit));
  }

  const run = options.priority ? (task: () => Promise<CandleSeries>) => task() : withSlot;
  const promise = run(() => getCandles(symbol, interval, limit))
    .then((data) => {
      const previous = cache.get(key);
      const stale = previous == null || Date.now() - previous.at >= TTL_MS;
      // Never let a shallower response shrink a deeper cached series.
      if (stale || previous.limit <= limit) {
        cache.set(key, { at: Date.now(), limit, data });
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(key)?.promise === promise) inflight.delete(key);
    });

  inflight.set(key, { limit, promise });
  return promise;
}

/**
 * Warm the cache for a series the user is about to look at — hovering a
 * timeframe pill or a signal card. Errors are swallowed: a prefetch that
 * fails must never surface, the real request follows anyway.
 */
export function prefetchCandles(
  symbol: string,
  interval = "4h",
  limit = 300
): void {
  if (!symbol) return;
  const key = keyFor(symbol, interval);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS && hit.limit >= limit) return;
  const pending = inflight.get(key);
  if (pending && pending.limit >= limit) return;
  void fetchCandles(symbol, interval, limit).catch(() => {});
}

/** Drop every cached series — used after a manual refresh. */
export function clearCandleCache(): void {
  cache.clear();
}

/** Forget one cached series so the next fetch hits the backend fresh. */
export function bustCandles(symbol: string, interval = "4h"): void {
  const key = keyFor(symbol, interval);
  cache.delete(key);
  inflight.delete(key);
}
