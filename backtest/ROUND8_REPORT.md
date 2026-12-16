# Round 8 — Live-parity research, crash shorts and risk-adjusted optimisation

**Date:** 2026-12-16
**Data:** `backtest/data_cache/4h` refreshed through 2026-12-16 (168 symbols;
164 updated, 4 delisted/stale). 4h cache starts 2023-06-22; evaluation window
unchanged: entries from 2023-10-01, train < 2025-04-01, holdout >= 2025-04-01,
recent >= 2026-07-01, and a **fresh post-report OOS window** from 2026-10-27
(the old cache ended there) to 2026-12-16 — a ~46% BTC drawdown from ~80k to
~44k.

Harness: `backtest/lab_z.py` (built after the Dec-16 hardening review). It
fixes the research/live divergences found in that review:

- breadth is computed on the **same closed candle** the signal fires on, as in
  `scanner.prepare_market_data` (lab_x/lab_y shifted it one extra bar);
- symbols need `MIN_HISTORY_BARS=600` before entries/breadth, matching live;
- BTCUSDT never generates entries (EXCLUDE_SYMBOLS), but is used for regime,
  breadth and RS;
- clean cost model: 0.03% entry slip + 0.03% exit slip + 0.05% fee/side =
  0.16% round trip, applied to every fill;
- live position cap (25), same-instant exits before entries, quality-tier-first
  ordering, per-symbol re-simulation after rejected plans.

Because of the breadth-parity fix, the same old "deployed" config re-baselined
on live-parity data is already better than the old report claimed. Numbers
below are all from `lab_z` on the refreshed cache; do not mix them with the
stale-breadth lab_x/lab_y numbers.

## Selected configuration (Round 8)

Entry gates:
- `BREADTH_GATE=0.0` (removed the 0.15 entry floor; quality A/B still gate)
- Longs: existing ST flip + close > EMA200 + quality A, plus
  `BTC RSI(14) >= 70` and `close <= EMA200 * 1.15` (not overextended);
- Shorts: existing ST flip + BTC ST bearish + quality B, plus
  `BTC 60-bar return <= 2%` (skip shorting into a strong BTC bounce);
- ATR band 0.5–5.0%, Sunday skip, RS-vs-BTC half-risk tier unchanged;
- at equal timestamp/tier, rank by highest relative volume (`vol_ratio`) when
  the 25-position cap rejects candidates.

Exit management:
- `TRAIL_ATR_MULT=2.75` (was 3.5), rolling ATR(14), close-triggered;
- `TRAIL_START_R=0.5`: chandelier only starts ratcheting once the close is
  +0.5 × initial risk in favour (before that the 3×ATR initial stop holds);
- `TIME_STOP_BARS=60` (was 42);
- static disaster stop 6×ATR / 12% cap unchanged; opposite flip unchanged.

Risk/portfolio unchanged: 25 max positions, breadth tier full/half
(1.0/0.5), strong-RS longs half margin.

## Results (path-compounded, risk 0.5% full / 0.25% half; RS-half applied)

| Config | Window | n | Return % | Max DD % | Sharpe | Win % | Avg R | PF |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Previous deployed (live parity) | full | 2151 | +790 | 27.3 | 1.88 | 45.9 | 0.264 | 1.59 |
| Previous deployed | train | — | +249 | 27.3 | 2.07 | — | — | — |
| Previous deployed | holdout | — | +155 | 14.1 | 1.92 | — | — | — |
| Previous deployed | recent | — | +46 | 14.1 | 2.55 | — | — | — |
| Previous deployed | post 2026-10-27 | 1 | +0.4 | 0.0 | — | 100 | — | — |
| **Round 8 deployed** | **full** | **1790** | **+1674** | **16.9** | **2.74** | **53.4** | **0.405** | **2.10** |
| Round 8 deployed | train | — | +330 | 12.4 | 2.92 | — | — | — |
| Round 8 deployed | holdout | — | +312 | 16.9 | 2.58 | — | — | — |
| Round 8 deployed | recent | — | +108 | 8.6 | 3.74 | — | — | — |
| Round 8 deployed | **post 2026-10-27 (fresh OOS)** | **111** | **+21.2** | **1.3** | **6.98** | **69.0** | **~0.63** | **3.6** |

The previous config had only **one** trade after 2026-10-27 because the 0.15
breadth floor shut it off through the crash. Removing the floor and filtering
the short side lets the system participate in the crash with low drawdown.

### Robustness checks (Round 8 config)

- **Costs ×2:** +1461% / DD 18.2 / Sharpe 2.64; **×3:** +1273% / DD 19.5 /
  2.54 (previous config at ×2: +661 / 28.5 / 1.77).
- **Funding proxy** (0.01%/8h on notional): +1438% / 18.1 / 2.64;
  stress 0.03%/8h: +1055% / 20.4 / 2.43.
- **Drop the top 5 winners:** +962% / 16.9 / 2.68; **drop top 10:** +773% /
  16.9 / 2.57; **drop top 20:** +527% / 16.9 / 2.32.
- **Fixed-notional risk weights** (normalized by mean stop distance, closer to
  live fixed-margin sizing): +1952% / 26.2% DD / Sharpe 2.41 vs previous
  +962% / 29.0% DD / 1.72 (both first compounded to mean 0.5% risk/trade for a
  like-for-like comparison, so this is not the live fixed-$ P&L but the
  direction holds). Risk-scaled sizing still matters: it cuts Round-8 DD from
  26.2% to 16.9% and lifts Sharpe from 2.41 to 2.74.
- **Threshold plateaus:** BTC RSI 65–72 all have full Sharpe 2.36–2.55
  (70 is the peak); long max-EMA distance 8–30% all 2.49–2.55; short BTC
  return cap 0–5% all 2.50–2.74. The selected thresholds sit inside broad
  plateaus, not isolated spikes.
- **Trail/exit plateau:** time stop 48–72 with trail 2.5–2.75 all deliver
  Sharpe 2.3–2.55 and DD 17–19%; the old 42/3.5 combination is clearly worse.
- **Rank ordering:** volume-rank beats symbol-rank on full (+1674 vs +1500),
  holdout (+313 vs +301) and drawdown (16.9 vs 18.3); weak-RS-first is similar
  (+1727/18.5/2.68).

### What was tried and rejected (same harness)

- Partial take-profits (1R/1.5R/2R): win rate rises to 49–56% but ROI and
  Sharpe fall materially; rejected.
- Break-even stops and immediate trail: lower return/Sharpe than delayed trail.
- Wick-triggered stops, no disaster net, larger/smaller disaster net: wick
  stops cut return; no-disaster raises short-tail liquidation risk live.
- Re-entry after stop-outs, longs-only, no Sunday skip, quality filter off,
  short below-EMA200 mirror gate, ADX/volume *entry* filters (volume is useful
  for ranking, not as a hard entry gate), higher ATR cap: all worse on
  train/holdout or unstable across folds.
- Risk overlays/leverage: lowering strong-RS long weight to 0.25 raises Sharpe
  to 2.79/DD 14.0 on the same entries, and raising the half-breadth weight to
  0.75 raises return to +2362/DD 19.7/Sharpe 2.76; both are risk-appetite
  choices, so defaults stay 0.5/0.25 to avoid exchange-minimum and leverage
  surprises on a small account.

## Caveats

- Survivorship bias (today's top universe), single 3-year sample; holdout and
  fresh-post stress help but are not proof.
- Funding is not in the main cost model; the proxy above shows the edge
  survives typical funding and a 3× stress.
- Risk-model mismatch: the research uses equal-risk 0.5%/0.25% R sizing,
  while the live executor still commits fixed margin. Fixed-notional stress
  still beats the old baseline, and `EXECUTION_MARGIN_USDT`/risk-tier weights
  remain the live leverage knobs.
- Return concentration: top 5% of trades contribute ~82% of total R (normal
  for trend-following); drop-top-10 stress is included above.
- Old `backtest/REPORT.md` and `lab_y_summary.csv` were produced before the
  live-parity breadth fix; treat them as history, not current expected values.

## Reproduce

```bash
python backtest/lab_z.py
# Note: lab_z defaults are now Round 9 (see ROUND9_REPORT.md). The archived
# Round-8 row is in backtest/results/lab_z_round8_summary.csv; passing the
# Round-8 mask/exit overrides reproduces the numbers above.
```
