export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "";
export const API_TOKEN = process.env.NEXT_PUBLIC_API_TOKEN || "";
const API_TIMEOUT = 10000;

/** Auth + JSON headers for API calls. When the backend runs with API_TOKEN
 * set (required for any non-loopback bind), every /api/* request must carry
 * X-API-Token; attach it to direct fetch() calls too, not just fetchAPI. */
export function apiHeaders(
  extra: Record<string, string> = {}
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (API_TOKEN) headers["X-API-Token"] = API_TOKEN;
  return headers;
}

export interface OpenPosition {
  symbol: string;
  direction: "BUY" | "SELL";
  entry: number;
  atr_entry?: number;
  entry_time?: string;
  interval: string;
  risk_level?: string;
  initial_stop?: number;
  trail_stop?: number;
  trail_stop_asof?: string;
  strategy?: string;
  // Enriched by /api/positions:
  current_price?: number | null;
  pnl_pct?: number | null;
  pnl_usd?: number | null;
  // Present when source === "exchange" (real /fapi/v2/positionRisk data):
  source?: "exchange" | "tracked";
  position_amt?: number;
  leverage?: number;
  liquidation_price?: number | null;
  margin_type?: string;
}

export async function getOpenPositions(): Promise<OpenPosition[]> {
  return fetchAPI<OpenPosition[]>("/api/positions");
}

export interface PnlSummary {
  // Realized (closed) + unrealized (open) P/L in USD, all-time
  unrealized_usd: number;
  realized_usd: number;
  total_usd: number;
  open_count: number;
  closed_count: number;
  closed_winners: number;
  closed_losers: number;
  source: "exchange" | "estimated";
}

export async function getPnlSummary(): Promise<PnlSummary> {
  return fetchAPI<PnlSummary>("/api/pnl/summary", 30000);
}

export interface MonthlyPnlPoint {
  month: string; // "YYYY-MM" (UTC)
  pnl_usd: number;
  trades: number;
  winners: number;
  losers: number;
}

export interface MonthlyPnl {
  source: "exchange" | "estimated";
  months: MonthlyPnlPoint[];
}

export async function getMonthlyPnl(): Promise<MonthlyPnl> {
  return fetchAPI<MonthlyPnl>("/api/pnl/monthly", 30000);
}

export interface DailyPnlPoint {
  date: string; // "YYYY-MM-DD" (UTC)
  pnl_usd: number;
  trades: number;
  winners: number;
  losers: number;
}

export interface DailyPnl {
  source: "exchange" | "estimated";
  days: DailyPnlPoint[];
}

export async function getDailyPnl(): Promise<DailyPnl> {
  return fetchAPI<DailyPnl>("/api/pnl/daily", 30000);
}

// ─── Backtest results (static export) ──────────────────────────────

export interface BacktestWindowMetrics {
  trades: number;
  win: number;   // win rate %
  avg_r: number;
  pf: number;
  ret: number;   // total return %
  dd: number;    // max drawdown %
  sharpe: number;
}

export interface BacktestResults {
  generated_at: string;
  config: {
    name: string;
    params: Record<string, string>;
  };
  headline: Record<
    "full" | "train" | "holdout" | "recent",
    BacktestWindowMetrics
  >;
  metrics: Record<
    "full" | "train" | "holdout" | "recent",
    { deployed: BacktestWindowMetrics; proposal: BacktestWindowMetrics }
  >;
  equity: { date: string; deployed: number; proposal: number; btc_hold: number }[];
  drawdown: { date: string; dd: number }[];
  folds: { name: string; return_pct: number; dd_pct: number; sharpe: number }[];
  cost_stress: { label: string; return_pct: number; pf: number }[];
  rounds: { round: string; title: string; result: string }[];
  rejected: { idea: string; reason: string }[];
}

export async function getBacktestResults(): Promise<BacktestResults> {
  // cache-bust: a stale browser-cached file from a previous build has the
  // old JSON shape and crashes the page on read.
  const res = await fetch(`/data/backtest_results.json?t=${Date.now()}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Failed to load backtest results: ${res.status}`);
  const json = await res.json();
  if (!json || !json.headline || !json.metrics || !json.equity) {
    throw new Error("Backtest results are stale — hard-refresh (Ctrl+Shift+R)");
  }
  return json as BacktestResults;
}

// ─── Live account snapshot (dashboard KPI strip) ───────────────────

export interface AccountSnapshot {
  wallet_balance: number;
  unrealized: number;
  equity: number;
  available: number;
  update_time?: number;
}

export async function getAccount(): Promise<AccountSnapshot> {
  return fetchAPI<AccountSnapshot>("/api/account", 30000);
}

export interface PnlCosts {
  realized_all_time_usd: number; // price P&L, full history
  commission_usd: number;
  funding_usd: number;
  lifetime_usd: number;          // realized + fees — matches Binance's lifetime PnL
  records: number;
  oldest?: string;               // "YYYY-MM-DD" — first record on the account
}

export async function getPnlCosts(): Promise<PnlCosts> {
  return fetchAPI<PnlCosts>("/api/pnl/costs", 120000);
}

// ─── Closed-position records (history page) ────────────────────────

export interface PnlRecord {
  time: string;      // ISO close time (UTC)
  ts: number;        // ms epoch
  symbol: string;
  pnl_usd: number | null; // null on estimated records (R only, no USD anchor)
  direction?: "BUY" | "SELL"; // joined from the tracker when matched
  net_r?: number;
  exit_reason?: string;
  strategy?: string;
}

export interface PnlRecords {
  source: "exchange" | "estimated";
  records: PnlRecord[];
}

export async function getPnlRecords(): Promise<PnlRecords> {
  return fetchAPI<PnlRecords>("/api/pnl/records", 60000);
}

// ─── Signals (all scanner detections, newest first) ───────────

export interface Signal {
  id: string;
  symbol: string;
  direction: "BUY" | "SELL";
  price: number; // entry
  atr: number;
  atr_pct: number;
  interval: string; // 4h | 30m
  detected_at: string;
  source: string; // volume | marketcap | both
  alerted: boolean;
  // Legacy RR-based fields (pre round-4 rows only)
  sl?: number | null;
  tp?: number | null;
  rr?: number | null;
  rsi?: number | null;
  // 4H Supertrend trend-ride fields
  initial_stop?: number | null;
  candle_time?: string | null; // close time of the flip candle
  strategy?: string | null;
  breadth?: number | null;
  risk_level?: string | null;
  ema200?: number | null;
  supertrend_value?: number | null;
  quality?: string | null; // A best … D worst
  quality_reason?: string | null;
  rs_ok?: boolean | null; // RS-vs-BTC tier: symbol/BTC ratio above its EMA
  // Round-8 entry-quality context
  vol_ratio?: number | null;
  dist_ema200?: number | null;
  btc_rsi?: number | null;
  btc_ret60?: number | null;
  adx?: number | null;
  range_atr?: number | null;
  ret20?: number | null;
  // 4H EMA cross strategy (signal-only)
  ema_fast?: number | null;
  ema_slow?: number | null;
  ema_gap_pct?: number | null;
}

export interface SignalStats {
  total_signals: number;
  signals_24h: number;
  buy_count: number;
  sell_count: number;
  by_interval: Record<string, number>;
}

export interface SignalFilters {
  interval?: string;
  direction?: string;
  limit?: number;
  offset?: number;
}

export async function getSignals(
  filters: SignalFilters = {}
): Promise<Signal[]> {
  const params = new URLSearchParams();
  if (filters.interval) params.set("interval", filters.interval);
  if (filters.direction) params.set("direction", filters.direction);
  if (filters.limit != null) params.set("limit", String(filters.limit));
  if (filters.offset != null) params.set("offset", String(filters.offset));
  const qs = params.toString();
  return fetchAPI<Signal[]>(
    `/api/signals${qs ? `?${qs}` : ""}`,
    30000
  );
}

export async function getRecentSignals(): Promise<Signal[]> {
  return fetchAPI<Signal[]>("/api/signals/recent", 30000);
}

export async function getSignalStats(): Promise<SignalStats> {
  return fetchAPI<SignalStats>("/api/dashboard/stats", 30000);
}

export async function getMonitoredSignals(): Promise<Signal[]> {
  return fetchAPI<Signal[]>("/api/monitor", 30000);
}

export async function toggleMonitor(
  id: string
): Promise<{ id: string; monitored: boolean }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT);
  try {
    const response = await fetch(`${API_BASE_URL}/api/monitor/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!response.ok) {
      throw new Error(`API Error: ${response.status} ${response.statusText}`);
    }
    return response.json();
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

// ─── OHLC candles (chart views) ───────────────────────────────────

export interface Candle {
  time: number; // epoch seconds — the bar's open time
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandleSeries {
  symbol: string;
  interval: string;
  candles: Candle[];
}

export async function getCandles(
  symbol: string,
  interval = "4h",
  limit = 300
): Promise<CandleSeries> {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit),
  });
  return fetchAPI<CandleSeries>(`/api/candles?${params}`, 30000);
}

/**
 * Last traded price for several symbols in one request. The alert runner
 * polls this, so the cost stays flat as the number of armed levels grows.
 */
export async function getPrices(
  symbols: string[]
): Promise<Record<string, number>> {
  if (symbols.length === 0) return {};
  const params = new URLSearchParams({ symbols: symbols.join(",") });
  const data = await fetchAPI<{ prices: Record<string, number> }>(
    `/api/prices?${params}`,
    15000
  );
  return data.prices ?? {};
}

// ─── API Client ────────────────────────────────────────────────────

async function fetchAPI<T>(endpoint: string, timeoutMs = API_TIMEOUT): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      headers: apiHeaders({
        "Content-Type": "application/json",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`API Error: ${response.status} ${response.statusText}`);
    }

    return response.json() as Promise<T>;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("API request timed out. Please check if the backend is running.");
    }
    throw error;
  }
}

export interface Health {
  status: string;
  last_scan: string | null;
  scan_stale: boolean;
  server_time: string;
}

export async function getHealth(): Promise<Health> {
  return fetchAPI<Health>("/api/health");
}

// ─── Price klines (sparklines) ─────────────────────────────────────

export interface KlineData {
  closes: number[];
  current: number;
}

export async function getKlines(
  symbols: string[],
  interval = "1h",
  limit = 168,
): Promise<Record<string, KlineData>> {
  const searchParams = new URLSearchParams({
    symbols: symbols.join(","),
    interval,
    limit: String(limit),
  });
  // First load can fetch dozens of symbols upstream; allow extra time.
  return fetchAPI<Record<string, KlineData>>(`/api/klines?${searchParams}`, 30000);
}
