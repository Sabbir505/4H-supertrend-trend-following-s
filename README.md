# 🤖 TradeEdge — Crypto Signal Bot & Dashboard

Automated cryptocurrency signal scanner. Scans the top 100 Binance USDT pairs by 24h volume and top 100 by CoinGecko market cap for **4H Supertrend trend-ride entries**, filtered by EMA200 trend direction, market breadth/quality, BTC momentum context and an ATR% band. Each virtual position is managed with a 3×ATR initial stop (floored at 2% of entry), a close-triggered 2.75×ATR rolling chandelier trail that arms after +0.5R, a static 6×ATR/10%-capped disaster stop resting on the exchange, and a directional time stop (long 144 bars / short 60 bars). Alerts go to Telegram; a Next.js dashboard shows everything live.

> **⚠️ Not financial advice.** This is research/educational software that
> generates *informational* signals and virtual (paper) trades. Futures
> trading with leverage can liquidate your entire account. Past backtest
> performance — including the numbers in [`backtest/REPORT.md`](backtest/REPORT.md)
> — does not guarantee future results. Use at your own risk. (The full
> research report and methodology live in the author's private notes.)

**Requirements:** Python 3.10+ (uses `X | Y` type hints), Node.js 18+ for the
dashboard. All exchange interaction uses public Binance endpoints by default;
live execution is off unless explicitly enabled (`EXECUTION_MODE`).

---

## 🧠 How It Works

### System architecture

<p align="center">
  <img src="docs/architecture.png" alt="TradeEdge system flow" width="100%">
</p>

### Entry decision pipeline

<p align="center">
  <img src="docs/pipeline.png" alt="Entry decision pipeline" width="80%">
</p>

### Position lifecycle

<p align="center">
  <img src="docs/lifecycle.png" alt="Position lifecycle" width="90%">
</p>

Live execution defaults to equal-risk sizing (`EXECUTION_SIZING=risk`):
notional = account equity x `RISK_PCT_FULL` (0.005) x tier multiplier / stop
distance, matching the backtest 0.5%/0.25% model and the same breadth/RS tiers.
`EXECUTION_MARGIN_USDT` x leverage is the explicit `fixed` mode and the
fallback when account equity or stop distance is unavailable. The virtual/
backtest ledger uses 0.5% full / 0.25% half risk per trade and 0.16%
round-trip costs. Research methodology, audit and walks are in `backtest/`.

---

## 📡 Signal Definition

A signal fires on the **confirmed** 4H candle when **all** of these are true:

| Direction | Supertrend flip | Regime filter | Context gates | Breadth / quality | ATR% range |
|-----------|----------------|---------------|------------------------|-------------------|------------|
| **BUY** | bearish → bullish | close > EMA200 | BTC RSI(14) ≥ 70; close ≤ EMA200 × 1.15 | A quality requires breadth ≥ 0.30 (below is C, filtered out) | 0.5% – 5.0% |
| **SELL** | bullish → bearish | BTC Supertrend bearish | BTC 60-bar return ≤ +2% | B quality when breadth < 0.30 or ≥ 0.50; mid-breadth is C, BTC shorts are D (both filtered out) | 0.5% – 5.0% |

Round-9/10 entry filters: strong-RS longs (symbol/BTC ratio above its EMA50) are
skipped; shorts require ADX14 <= 30, ATR10% >= 2.2% and 20-bar symbol return
>= -12%; longs require the flip candle high-low range >= 0.8 x ATR10.

The old 0.15 entry breadth floor is disabled by default (`BREADTH_GATE=0`):
it blocked every short during breadth collapses, including the profitable
Oct–Dec 2026 crash. Sunday-opening flip candles are still skipped, and
`ENTRY_MAX_AGE_MIN=30` drops signals from candles that closed too long ago.

### Position Plan (per signal)

For a BUY (SELL mirrored):
- `entry` = current close (re-anchored to the next bar's open for replay)
- `initial_stop` = entry − max(3 × ATR, 2% of entry)
- `risk_level` = breadth label (full / half), plus `rs_ok` for strong RS-vs-BTC longs
- `trail` = close-triggered 2.75×ATR chandelier using rolling ATR(14); arms after the close reaches +0.5R, then ratchets
- `disaster_stop` = entry − min(6 × ATR, 10% of entry), resting on the exchange
- `time_stop` = long 144 bars / short 60 bars (effective value snapshotted per position)

---

## 📊 Strategy Configuration

| Indicator | Settings | Role |
|-----------|----------|------|
| Supertrend | ATR 10, multiplier 3.5 | Flip trigger |
| EMA 200 | — | Trend filter (longs); BTC-regime gate (shorts) |
| Market breadth / quality | quality A/B; full risk ≥ 30% | Quality filter + risk tier (entry gate off) |
| BTC momentum context | RSI14 ≥ 70 (longs); 60-bar return ≤ +2% (shorts) | Round-8 regime gates |
| RS vs BTC | ratio > EMA(50) | Strong-RS longs skipped by default (`SKIP_STRONG_RS_LONGS=true`) |
| ATR % | 0.5% – 5.0% of price | Volatility filter |
| Initial stop | 3 × ATR (min 2%) | Max loss per trade |
| Trailing stop | close-triggered 2.75 × rolling ATR(14), armed at +0.5R | Lock gains (wick-tolerant) |
| Disaster stop | 6 x ATR, capped at 10% | Static exchange stop between scans |
| Time stop | long 144 bars / short 60 bars | Hard exit ceiling |

- **Timeframe:** 4H
- **Universe:** Top 100 by 24h quote volume + Top 100 by CoinGecko market cap (merged, deduped); failures back off 5 minutes and keep the stale list
- **Cooldown:** per strategy, symbol, direction, and flip candle (4h window for legacy rows)
- **Scan cadence:** every 4 hours, 5 minutes after each 4H close (00:05/04:05/…/20:05 UTC)
- **Max position slots:** `MAX_OPEN_POSITIONS` (code default 10; `.env` may override)
- **Execution cap:** `EXECUTION_MAX_POSITIONS` (code default 25; live orders only)

---

## 🔀 Second Strategy — 4H EMA Cross (signal-only)

Runs alongside the Supertrend engine on the same universe and shares
`signals.json`, the dashboard and the Telegram channel.

- **Rule (v2 + blow-off gates, tuned against 2023-2026 data):** BUY when EMA20
  closes above EMA55 on a closed 4H candle, **and** the close is above EMA200,
  **and** the alerting bar's volume is ≥1.2× its 20-bar average, **and** the
  cross still holds one bar later, **and** ATR(14) is ≤5% of price, **and** the
  cross bar itself moved ≤15%. SELL is the mirror image and ships OFF — it
  lost money in every window tested. Before/after:
  `backtest/EMA_CROSS_REPORT.md` (§6b has the blow-off-gate study). Each gate
  is separately configurable (EMA_CROSS_TREND_EMA, EMA_CROSS_VOL_MULT,
  EMA_CROSS_CONFIRM_BARS, EMA_CROSS_ATR_MAX_PCT, EMA_CROSS_CROSS_RET_MAX,
  EMA_CROSS_DIRECTION).
- **Cadence:** every 4 hours at :10 UTC (5 minutes after the Supertrend pass,
  so position exits are never delayed by it).
- **Signal-only:** no virtual position, no exchange order. Its exit is the
  opposite cross, and the PositionTracker exit engine (Supertrend flip +
  chandelier trail + directional time stop) is validated for Supertrend only.
  Records are tagged `strategy = ema_cross_20_55_v2`, and dedupe is per
  strategy — one symbol can alert from both strategies on the same candle.
- **Alert:** EMA values, separation %, trend/volume gate state, ATR, and an
  advisory stop at
  `max(2 × ATR, 0.5% of price)`.
- **Disable:** `EMA_CROSS_ENABLED=false`.

---

## ⚙️ Setup

### 1. Install Python dependencies
```bash
pip install -r requirements.txt
```

### 2. Install frontend dependencies
```bash
cd frontend
npm install
```

### 3. Create Telegram Bot
1. Open Telegram → search **@BotFather**
2. Send `/newbot` → follow instructions → copy the **token**
3. Start a chat with your bot
4. Get your chat ID: visit `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates`

### 4. Configure .env
```bash
cp .env.example .env
```
Edit `.env`:
```
TELEGRAM_BOT_TOKEN=1234567890:ABCdefGHIjklMNOpqrSTUvwxYZ
TELEGRAM_CHAT_ID=123456789

# CoinGecko (optional — raises rate limits)
COINGECKO_API_KEY=

# Supertrend strategy (4H)
SUPERTREND_ATR_PERIOD=10
SUPERTREND_MULTIPLIER=3.5
EMA_FILTER_PERIOD=200
TRAIL_ATR_MULT=2.75
INITIAL_STOP_ATR_MULT=3.0
STOP_TRIGGER_MODE=close
TRAIL_ATR_MODE=rolling
TRAIL_ATR_PERIOD=14
TRAIL_START_R=0.5
DISASTER_STOP_MULT=6.0
DISASTER_STOP_CAP=0.10
TIME_STOP_BARS=60
TIME_STOP_LONG_BARS=144
BREADTH_THRESHOLD=0.3
BREADTH_GATE=0.0
LONG_BTC_RSI_MIN=70
LONG_MAX_EMA_DIST=0.15
SHORT_BTC_RET60_MAX=0.02
RANK_BY_VOLUME=true
SKIP_STRONG_RS_LONGS=true
SHORT_MIN_RET20=-0.12
LONG_MIN_RANGE_ATR=0.8
SHORT_ADX_MAX=30
SHORT_ATR_MIN_PCT=2.2
QUALITY_FILTER=A,B
RS_FILTER_EMA=50
RS_STRONG_LONG_RISK=0.5
ATR_MIN_PCT=0.5
ATR_MAX_PCT=5.0
SCAN_TIMEFRAME=4h
CANDLE_FETCH_LIMIT=600
SIGNAL_COOLDOWN_HOURS=4
```

### 5. Run the bot
```bash
python main.py
```
This starts the scheduler (4H scan at :05 UTC, EMA-cross pass at :10 UTC),
the watchdog, the FastAPI backend on `:8001`, and (if npm / a static export
is available) the Next.js dashboard on `:3001`. Startup runs one immediate
ST scan and one EMA-cross pass.

To run the frontend separately (hot reload): `cd frontend && npm run dev -- --port 3001`.

The long-term SMA200 watcher is a standalone process: `python longterm_watcher.py --loop` (see `docs/longterm_strategy_research.md`). Use `--print` for a read-only check that does not advance state.

---

## 📁 File Structure

```
D:\projects\trading\4H-1H-Trading-Algo\
├── main.py                    # Bot entry: scheduler + watchdog + API lifecycle
├── api_server.py              # FastAPI REST API (mtime cache, health, pagination)
├── scanner.py                 # Binance + CoinGecko + Supertrend + EMA + breadth
├── ema_cross.py               # Second strategy: 4H EMA 20/55 cross (signal-only)
├── position_tracker.py        # Virtual position management (trail, time, flip exits)
├── signal_tracker.py          # Signal persistence & dedup
├── telegram_bot.py            # Signal, error, orphan + weekly digest
├── executor.py                # Binance USDT-M futures execution (off/dry/live)
├── longterm_watcher.py        # Standalone daily SMA200 regime watcher
├── config.py                  # Settings management (.env, anchored to project dir)
├── signals.json               # Primary signal database (merged with archives by API)
├── data/
│   ├── signals/               # Weekly archives by year/month/week_XX.json
│   ├── scanner_last_run.json  # Heartbeats for /api/health + watchdog
│   ├── trade_history.json     # Closed virtual trade log
│   ├── positions.json         # Open virtual positions + exit config snapshot
│   └── drawings/              # Per-symbol chart annotations
├── tests/                     # Python regression suite (pytest)
├── backtest/                  # Research harness, reports, cached candles
└── frontend/                  # Next.js 16 dashboard (static export)
    ├── src/app/               # dashboard, signals, monitor, positions, history, backtest
    ├── src/components/        # chart workspace, sidebar, alerts, UI primitives
    └── src/lib/               # API client, indicators, drawings, alerts, sound
```

---

## ⏰ Schedule

- **Every 4 hours at :05 UTC** (00/04/08/12/16/20) → Supertrend scan: exits first, then entries
- **Every 4 hours at :10 UTC** → EMA 20/55 cross pass (signal-only, alerts + dashboard)
- **Startup** → one immediate 4H scan + one EMA-cross pass
- **Mondays 09:00 UTC** → weekly Telegram digest (win rate, avg R, all-time totals, open positions)
- **Every 10 min** → watchdog: alerts when the 4H heartbeat goes stale (≥ 8 h)

---

## 🖥️ Dashboard Pages

| Page | Route | Description |
|------|-------|-------------|
| **Dashboard** | `/dashboard` | Live account KPI strip, realized P/L by month, recent closes, cost reconciliation |
| **Signals** | `/signals` | Filterable signal table: symbol, direction, entry, SL, Risk %, ATR%, source, timestamp |
| **Monitor** | `/monitor` | Multi-chart workspace for monitored signals (1/2/4 layouts, replay, synced crosshair) |
| **Positions** | `/positions` | Open exchange/tracked positions, unrealized P/L, trailing stop, daily P/L heatmap |
| **History** | `/history` | Closed-position ledger grouped by day/week/month (exchange income or estimated) |
| **Backtest** | `/backtest` | Static research results from `frontend/public/data/backtest_results.json` |

Signals/Monitor auto-refresh every 30 seconds; the sidebar polls `/api/health` for scanner freshness. `EXECUTION_MODE` and `API_TOKEN` are enforced server-side; set `NEXT_PUBLIC_API_TOKEN` at build time when the API requires the header.

---

## 🔧 Customization

Edit `.env` to adjust:
- `TOP_N_COINS` — how many coins per universe (default: 100)
- `MAX_SIGNALS_PER_SCAN` — max alerts per scan (default: 20)
- `COINGECKO_API_KEY` — optional CoinGecko demo API key for higher rate limits
- `SUPERTREND_ATR_PERIOD` / `SUPERTREND_MULTIPLIER` — Supertrend params (default: 10 / 3.5)
- `EMA_FILTER_PERIOD` — trend filter EMA (default: 200)
- `ATR_MIN_PCT` / `ATR_MAX_PCT` — volatility band (default: 0.5 / 5.0)
- `TRAIL_ATR_MULT` — trailing stop distance in ATR multiples (Round-8 default: 2.75)
- `TRAIL_START_R` — only arm the chandelier after this many initial-risk R in profit (default: 0.5; `0` trails immediately)
- `INITIAL_STOP_ATR_MULT` — initial stop distance in ATR multiples (default: 3.0, floored at 2% of price)
- `STOP_TRIGGER_MODE` — `close` (default, wick-tolerant chandelier) or `wick` (legacy)
- `TRAIL_ATR_MODE` / `TRAIL_ATR_PERIOD` — `rolling` ATR(14) chandelier (default) or `frozen` at entry
- `DISASTER_STOP_MULT` / `DISASTER_STOP_CAP` - static exchange stop, default 6xATR capped at 10% (`0` disables)
- `TIME_STOP_BARS` / `TIME_STOP_LONG_BARS` - time stop ceiling: shorts 60 bars, longs 144 bars (Round-9 default; see `backtest/ROUND9_REPORT.md`)
- `BREADTH_THRESHOLD` — breadth above which signals are labeled full-risk and longs qualify as quality A (default: 0.30)
- `BREADTH_GATE` — legacy all-entry breadth floor (Round-8 default: `0`, disabled)
- `LONG_BTC_RSI_MIN` — BTC RSI(14) floor for new longs (default: 70; see `backtest/ROUND8_REPORT.md`)
- `LONG_MAX_EMA_DIST` — maximum close/EMA200 - 1 extension for longs (default: 0.15; use 999 to disable)
- `SHORT_BTC_RET60_MAX` — skip shorts above this BTC 60-bar return (default: 0.02; use 999 to disable)
- `RANK_BY_VOLUME` — within the same quality tier, fill limited slots by highest relative volume first (default: true)
- `QUALITY_FILTER` — traded quality tiers (default `A,B`; `all` disables)
- `SKIP_STRONG_RS_LONGS` - skip strong-RS longs entirely (Round-9 default: true; false restores the 0.5x margin tier)
- `SHORT_ADX_MAX` / `SHORT_ATR_MIN_PCT` - shorts require ADX14 <= this max (default 30; 100 disables) and ATR10% >= this floor (default 2.2%; 0 disables)
- `SHORT_MIN_RET20` / `LONG_MIN_RANGE_ATR` - skip shorts after a 20-bar symbol return below -12% (`-1` disables); longs require flip-candle range >= 0.8 x ATR10 (`0` disables)
- `RS_FILTER_EMA` / `RS_STRONG_LONG_RISK` — RS-vs-BTC tier (EMA 50, strong longs 0.5× margin; `RS_FILTER_EMA=0` disables)
- `SKIP_SUNDAY_ENTRIES` — skip flip candles opening on Sunday (default: true)
- `MAX_OPEN_POSITIONS` — virtual portfolio cap (default: 10)
- `EXECUTION_MODE` — off / dry / live futures execution (off by default; leverage capped at 5x, isolated margin; `EXECUTION_MAX_POSITIONS` default 25)
- `EXECUTION_SIZING` - `risk` (default, equal-risk from account equity) or `fixed`; falls back to fixed if equity unavailable
- `RISK_PCT_FULL` / `RISK_PCT_HALF` - per-trade equity risk fractions (defaults 0.005 / 0.0025; corrected after Round-10 portfolio audit)
- `EXECUTION_MARGIN_USDT` — fixed margin committed per trade (default: $4; notional = margin × leverage, so $4 × 5x = $20, scaled by risk tiers)
- `SIGNAL_COOLDOWN_HOURS` — dedup window for legacy rows without a candle_time (default: 4)
- `API_TOKEN` — optional shared token required on `/api/*` when the API binds beyond loopback
- `ENTRY_MAX_AGE_MIN` — drop signals whose flip candle closed longer ago than this (default: 30; `0` disables)

---

## 📚 Documentation

- **`backtest/ROUND10_REPORT.md`** - latest live-parity research: short vol/capitulation filters, decisive long candles and 10% disaster cap (selected Round-10 configuration)
- **`backtest/ROUND9_REPORT.md`** - prior research: strong-RS purge, short ADX/ATR filters and directional time stops
- **`backtest/ROUND8_REPORT.md`** - prior live-parity research and crash-OOS validation
- **`AI_CONTEXT.md`** — full architecture, data models, API reference (read this first)
- **`CLAUDE.md`** — agent rules and dev workflow
- **`SYSTEM_DOCUMENTATION.md`** — system overview and component reference
- **`DESIGN.md`** — visual design system
- **`PRODUCT.md`** — product positioning

---

## ⚠️ Disclaimer

This bot is for informational purposes only. Not financial advice. Always do your own research and manage your risk.

---

## 📄 License

[MIT](LICENSE) — © 2026 Sabbir Hossain. Signals are informational; you are
responsible for anything you trade.
