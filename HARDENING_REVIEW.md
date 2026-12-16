# TradeEdge Hardening Review (2026-12-16)

Scope: live trading runtime (`scanner.py`, `position_tracker.py`, `executor.py`,
`main.py`, `signal_tracker.py`, `api_server.py`, `telegram_bot.py`,
`longterm_watcher.py`, `config.py`), the API client/contract (`frontend/src/lib`),
the test suite, and the production/backtest parity checks.

"Improve 100x" was treated as: find the bugs that silently lose money or data,
fix them with regression tests, then remove the operational failure modes
(rate-limit storms, stale caches, missed schedules, wrong-book P&L).

## Fixed bugs (highest impact first)

| Area | Bug before | Fix |
|---|---|---|
| Supertrend parity | Live scanner clamped bands with `close[i-2]` while the backtest used `close[i-1]`; seeding paired bullish direction with the upper band and bearish with the lower band. On gap candles live and backtest produced different trends. | Both now use `close[i-1]` and a valid seed (bullish -> lower band, bearish -> upper). Locked by a gap-data parity test. |
| Disaster stop replay | The exchange rested a 6×ATR/12% disaster stop, but `PositionTracker` ignored it in virtual replay. A disaster fill on the exchange left a phantom virtual position in the book. | Replay now checks the static disaster stop intrabar first (gap fills at open), matching `lab_x`'s `close_disaster` order. 200-trial fuzz parity with `lab_x` passed. |
| Anchored entry | First replay re-priced `entry` to the next bar's open but kept `disaster_stop` from the signal close. A gap could place the resting stop on the wrong side of the market. | `initial_stop` and `disaster_stop` are re-derived from the anchored entry; stale levels heal idempotently. |
| Params snapshot | Positions stored `params` "so later tuning never contaminates attribution", but replay read current `config` for every exit parameter. | Replay uses `pos["params"]` with config fallback only for legacy rows. |
| Breadth universe | `prepare_market_data` excluded every held position from breadth, even held symbols still in the top universe; backtest includes them. | New `breadth_symbols` argument: in-universe held names count, out-of-universe held names still fetched for exits but not counted. |
| Candle cache | Newly added shared ST/EMA candle cache could survive past a 4H close: a 03:59 startup scan could make the 04:05 scan reuse old candles. | Cache expiry is capped at the next candle close (+1s), never a flat 10 min; test covers the pre-close startup case. |
| Rate limits | CoinGecko 429s aborted the list and the empty failure was not cached, so every call retried 3 pages in the same scan, twice per scan, plus once in the EMA pass. | 3 attempts with backoff per page, 5-minute failure cooldown, stale list retained, partial pages filled from stale cache. 24h ticker snapshot fetched once and shared. |
| Weekly digest | Real `exit_time` values are naive UTC; comparing them with an aware 7-day cutoff raised `TypeError`, so the Monday digest failed every week. `net_r == 0.0` fell back to `gross_r`. Open-position R used `initial_stop` and an always-missing `current_price`. | Timestamps normalized to UTC, invalid dates excluded, zero net R preserved, open positions use `last_price`/`trail_stop`. |
| Signal load | API treated any non-empty weekly archive as the complete database and ignored `signals.json`; a stale archive hid newer rows and a retry crossing a week boundary duplicated ids. | `load_signals()` merges both, dedupes by `id`, `signals.json` wins conflicts. Weekly archive writes are atomic with retries. |
| API auth | Frontend sent `X-API-Token` only via `fetchAPI`; drawings, ticker, and monitor-toggle fetches omitted it. Token middleware also blocked CORS preflight OPTIONS. | `apiHeaders()` attaches `NEXT_PUBLIC_API_TOKEN` on every direct fetch; token guard passes OPTIONS through and compares in constant time. |
| Signed futures API | API server signed with the local clock (no resync on -1021) and kept sending during a 418 IP ban, extending the ban. | Server-time offset, single -1021 resync, remembered ban window that refuses requests locally. |
| Untracked closes | A live virtual-only row (executor rejected sizing/cap) would later send a market close and cancel orders for that symbol, potentially closing a manual exchange position. | Virtual rows carry `execution_opened=False`; reconcile marks exchange-flat rows the same; their exits/sync are no-ops on the exchange. |
| Cancel failure | If the flat close succeeded but order-cancel failed, the slot stayed counted and the next scan re-closed an already-flat position. | Flat acknowledgement releases the slot immediately and queues the stray-order cancel separately; re-entry waits for the retry queue. |
| Pending close re-entry | A symbol with a failed close could open a new virtual position; the next retry then closed the new position. | `pending_close_symbols()` blocks re-entry until the close/cancel retry clears. |
| Missed scheduled scan | Scheduler jobs were registered after blocking startup scans. A startup scan straddling :05 skipped that candle until the next 4H slot. | Jobs register before startup scans; the first `run_pending()` catches any due slot. Same-candle duplicates are deduped. |
| False heartbeat | Startup wrote the ST heartbeat unconditionally even when the startup scan failed, masking failures from `/api/health` and the watchdog for 8 h. | Removed; heartbeat is written only on successful scan completion (atomic, lock-protected writes). |
| Process lock | Check-then-write lock allowed two simultaneous starts; Windows handle was closed twice. | `O_EXCL` PID lock with stale-lock reclaim, single handle close, owner-checked release. |
| Config | `.env` loaded from cwd (Task Scheduler started from another folder lost keys/overrides); invalid env values could break every symbol (`MIN_HISTORY_BARS > fetch`), zero periods, negative margin, zero-distance stops. | `.env` anchored to project dir in `config.py` and `api_server.py`; `_sanitize()` clamps/falls back all numeric knobs with warnings. |
| Long-term watcher | `--print` advanced and saved regimes, swallowing the next real BUY alert; state writes were non-atomic and corrupt state reset silently. | `persist=False` makes `--print` read-only (deep-copied state); atomic fsynced state writes; corrupt state backed up before reset; check hour/buffer sanitized. |
| Empty income history | Fresh account with zero income rows hit `min([])` -> exception -> `/api/pnl/costs` 503 forever. | Empty history returns zeros with `oldest=None`. |
| Fees/funding cache | Once stale, the cache was served forever; there was no refresh path despite the comment. Failed refresh also discarded good stale data. | Background stale-while-revalidate refresh; failed refresh keeps previous snapshot. Realized P/L refresh likewise preserves stale data on failure. |
| 1000x contracts | `/api/positions` metadata lookup used raw symbol names, so `1000PEPEUSDT` never joined `PEPEUSDT` tracker rows (stops missing / unscaled). Income history enrichment had the same mismatch. | Base/scale normalization joins aliases and scales stops by 1000. |
| Estimated USD P&L | Ignored breadth/RS risk tiers and charged no costs; did not reconcile with `net_r`. Also mutated the cached JSON objects. | Tiered notional helper, 0.16% round-trip cost, copied rows before enrichment. |
| API price fallback | `_fetch_symbol_klines` and `/api/prices` only queried spot, so futures-only symbols had no fallback. | Spot -> futures fallback in both. |
| Small edges | `check_binance` printed 4+4 chars of the API secret; scanner retried no 5xx/network errors; API sorts mixed ISO offsets lexicographically; cache eviction could mutate a dict while iterating; malformed `positions.json` type could 500. | Secret fully masked; candle retries on network/5xx; parsed-date sort keys; locked cache; type-hardened loaders. |

## Performance / operational improvements

- Closed candles fetched once per cycle and shared by the :05 ST scan and the
  :10 EMA-cross pass (the EMA pass makes ~0 kline requests when the cache is
  warm), bounded at the next candle close.
- One `/ticker/24hr` download serves both universe rankings.
- Fallback open-position prices fetched in parallel (up to 8 workers) instead
  of sequentially; the shared klines cache is size-bounded and lock-protected,
  and price caches use short TTLs.
- API server warmup skips Binance calls when keys are not configured, and
  preserves stale data through failed refreshes.
- Entry handling is per-signal fault-isolated in both scans; one bad symbol
  cannot abort later alerts or positions.
- `signal_tracker` archives and heartbeat/monitored/drawing state use atomic
  replace with Windows `PermissionError` retries.

## Verification

- `python -m pytest -q`: **134 passed** (20 new regression tests in
  `tests/test_hardening.py` plus new executor/long-term cases; 114 were
  passing before).
- `cd frontend && npx tsc --noEmit`: clean.
- `python backtest/verify_ema_live_rule.py`: 3,387 signal bars all agree,
  4,088 non-signal bars, 0 false positives.
- Randomized replay parity: 200 random series, 0 mismatches against
  `lab_x.simulate(stop_mode="close_disaster")` (exit reason, price, time).
- Read-only FastAPI TestClient smoke on real data: `/api/health`,
  `/api/dashboard/stats`, `/api/signals`, `/api/trades`, `/api/pnl/monthly`
  all 200. Signal merge on real files: 235 archive + 7 main -> 235 unique,
  0 duplicates.
- `python -m compileall -q .`: clean.

## Residual risks / deliberately not changed

- **Backtest research caveat:** `lab_x.breadth_series()` shifts breadth one
  extra bar (`raw.shift(1)`) relative to the live scanner, and the lab does not
  apply `EXCLUDE_SYMBOLS` / BTC-short quality D. `backtest/engine.py` applies
  slippage both in entry/exit prices and inside `COST_RT` for close/flip exits.
  Fixing these would change every CSR/report number, so it needs a deliberate
  research rerun, not a silent edit. They are documented here as the next
  research task.
- **No durable Telegram outbox:** an alert that fails after all retries is
  still only retried on a restart within the same candle. Signals are recorded,
  but delivery is best-effort.
- **Static export:** `frontend/dist` is a build artifact; rebuild it after
  setting `NEXT_PUBLIC_API_TOKEN` if the API runs with `API_TOKEN`.
- **Frontend lint:** `npm run lint` reports pre-existing React-compiler/ref
  diagnostics in the large chart components; TypeScript and build type-checking
  are clean. Not touched here to avoid destabilizing the chart UI.
- **Long-term watcher** remains a separate process (`--loop`), not spawned by
  `main.py`; `--print` no longer mutates state.
