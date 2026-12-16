# Long-Term Watcher — Strategy Research & Design

> Basis for `longterm_watcher.py`. Compiled September 2026.

## Objective

A long-only "watcher" for **BTC, ETH, SOL, BNB, stocks (SPY/QQQ) and gold**
that raises a BUY alert when the asset enters a long-term bullish regime,
using the same Telegram message format as the 4H Supertrend bot's entry
alerts.

## What the evidence says

Three families of long-term strategies have durable, cross-asset evidence:

1. **Long-term moving-average regime filter (chosen)** — the canonical rule is
   the **200-day SMA** (the daily equivalent of Meb Faber's **10-month SMA**).
   Hold while the asset closes above it, stand aside when it closes below.
   - Faber, *"A Quantitative Approach to Tactical Asset Allocation"* (2007,
     SSRN — one of the most-downloaded finance papers ever). On 1900–2007 US
     equity data the filter kept roughly equity-like returns while cutting
     volatility and max drawdown by a half to two-thirds; the 10-year
     out-of-sample update (2017) confirmed the effect.
   - Works across asset classes — US/foreign equities, bonds, REITs,
     commodities and **gold** — which is exactly the multi-asset mix wanted
     here (Faber's GTAA 5/13 models; see mebfaber.com/timing-model).
   - In crypto, the 200-day line is the de-facto bull/bear border: BTC has
     respected it through every cycle (long periods above it in 2015–17,
     2020–21, 2023–25 bull runs; breaks of it marked the bear regimes), and
     the 50/200 "golden cross" is the most-watched long signal on BTC/ETH.
   - Independent reviews (CXO Advisory, Allocate Smartly, Alpha Architect)
     all reach the same nuance: the benefit is **tail-risk reduction and
     avoided catastrophes** (1929, 2000–02, 2008, 2022), not per-trade
     alpha. Whipsaws in sideways markets are the main cost.
2. **Golden cross (50-day crosses above 200-day)** — popular and intuitive,
   but strictly noisier than the plain close-vs-200-day rule: two lagging
   averages instead of one, later entries, similar whipsaw count. Backtests
   on BTC/SPX/gold (TradingView, Crypto.com, MDPI 2025 adaptive-MA study)
   show it captures major bull legs but adds nothing the SMA200 regime
   doesn't already give.
3. **Dual / time-series momentum (Antonacci; Moskowitz-Ooi-Pedersen)** —
   academically strongest, but needs a panel of assets for relative ranking
   and a risk-free benchmark; awkward for a per-asset watcher and easier to
   overfit.

**Decision:** implement the **200-day SMA regime filter** — simplest rule
with the best cross-asset (stocks, gold, crypto) evidence, naturally
long-only, and directly suited to "alert me when a long-term uptrend starts".

## Signal rule (implemented)

Per asset, evaluated once per day on **confirmed daily closes**:

- `sma = 200-day simple moving average` of confirmed daily closes
- `buffer = 1%` hysteresis band (env `LT_BUFFER_PCT`) — the well-known
  practical fix for the strategy's main weakness (whipsaw around the line):
  - flip **risk-on** (BUY) when `close ≥ sma × (1 + buffer)`
  - flip **risk-off** when `close ≤ sma × (1 − buffer)`
  - inside the band, keep the previous regime (no flip, no alert)
- A **BUY alert fires only on a below→above transition** — one message per
  regime change, never repeated while the asset stays above its SMA200.
  Risk-off transitions are recorded in the state file only (buys-only
  alerts, per requirement).

Assets: BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT (Binance klines); SPY, QQQ and
COMEX gold `GC=F` (Yahoo Finance chart API, with Binance PAXGUSDT —
1-token-1-ounce physical gold — as the gold fallback).

## Operational notes

- **Schedule:** daily after all markets close — default 23:00 UTC
  (env `LT_CHECK_HOUR_UTC`). Crypto daily candles close 00:00 UTC, US
  equities ~21:00 UTC, gold futures ~22:30 UTC.
- **Confirmed closes only:** the in-progress daily candle is never used
  (Binance rows whose closeTime is in the future are dropped; Yahoo's
  same-UTC-date bar is dropped). A manual intraday run therefore evaluates
  yesterday's close — correct behaviour for a daily-granularity signal.
- **State:** `data/longterm_watcher_state.json` remembers each asset's
  regime; first sight of an asset initializes silently (no alert storm).
- **Alert format:** identical template to `TelegramBot.send_entry_alert`
  (🟢 LONG ENTRY header, divider rules, Trade Plan / Position Risk /
  Detected sections, disclaimer), with the SMA200 rule in place of the 4H
  Supertrend fields. "Quality" is rendered as trend strength (distance of
  close above SMA200).

## Sources

- Meb Faber — *A Quantitative Approach to Tactical Asset Allocation*
  (2007) & *Revisited 10 Years Later* (2017); mebfaber.com/timing-model
- CXO Advisory review of the SMA10 timing model (cxoadvisory.com)
- Allocate Smartly / Alpha Architect independent tests of GTAA timing
- Golden cross in crypto: Crypto.com University, ChartScout, Bybit Learn
- Adaptive dual moving-average study: MDPI Mathematics 13(16):2629 (2025)
- Time-series momentum: Moskowitz, Ooi & Pedersen (2012, JFE);
  Dual Momentum: Gary Antonacci (2014)

*Informational only — not financial advice.*
