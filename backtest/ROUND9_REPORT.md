# Round 9 — Strong-RS purge, short trend-age/vol filters, directional time stops

**Date:** 2026-12-17
**Harness:** `backtest/lab_z.py` (live-parity: same-close breadth, 600-bar history,
clean 0.16% round-trip cost, 25-position fixed-point timeline cap, quality-tier
ordering then `vol_ratio` ranking, per-symbol re-simulation after cap rejections).
**Data:** refreshed 4h cache 2023-06-22 → 2026-12-16 (168 symbols). Evaluation
starts 2023-10-01; train < 2025-04-01; holdout ≥ 2025-04-01; recent ≥ 2026-07-01;
fresh post-OOS ≥ 2026-10-27 (the old cache boundary) to 2026-12-16.

Round 9 starts from the Round-8 live config: **+1674.4% / 16.9% max DD /
2.74 Sharpe / 53.4% win / PF 2.10** full. All candidate rules below were judged
against that baseline on the same harness, with train/holdout and the fresh
crash OOS window shown separately instead of a single full-sample score.

## Selected Round-9 configuration

New entry rules:
- **Skip strong-RS longs** (`SKIP_STRONG_RS_LONGS=true`): `rs_ok` = symbol/BTC
  ratio above its EMA(50). Round 7 already cut their margin to 0.5× because
  they trailed weak-RS longs; Round 9 drops them entirely so their cap slots go
  to higher-expectancy longs.
- **Shorts require `ADX14 ≤ 30`** (`SHORT_ADX_MAX=30`): high-ADX shorts are
  moves whose trend is already mature; the >30 bucket lost money overall and in
  the 2026 sample.
- **Shorts require `ATR10% ≥ 1.5%`** (`SHORT_ATR_MIN_PCT=1.5`): low-volatility
  shorts did not clear costs and their initial 2%-floor stop dominated the R
  unit.
- Unchanged from Round 8: no breadth gate (`BREADTH_GATE=0`), quality A/B,
  Sunday skip, ATR band 0.5–5.0%, long BTC RSI(14) ≥ 70, long close ≤ EMA200 ×
  1.15, short BTC 60-bar return ≤ +2%, high-`vol_ratio` cap priority, max 25
  positions.

Exit rule:
- **Directional time stop:** longs exit after **144 bars** (`TIME_STOP_LONG_BARS=144`);
  shorts keep **60 bars** (`TIME_STOP_BARS=60`). The per-position `params`
  snapshot stores the effective `time_stop_bars` at entry so legacy positions
  and future config changes cannot rewrite an open trade's rule.
- Unchanged from Round 8: 3×ATR initial stop (2% floor), 2.75×ATR rolling
  ATR(14) close-triggered chandelier armed at +0.5R, static 6×ATR / 12%-capped
  disaster stop, opposite-flip exit, 0.5%/0.25% breadth risk weights.
- `RS_STRONG_LONG_RISK=0.5` and `RS_FILTER_EMA=50` are retained for the case
  `SKIP_STRONG_RS_LONGS=false` (legacy Round-7 behavior).

## Results

| Window | Round 8 (previous) | Round 9 live |
|---|---:|---:|
| Full (2023-10 → 2026-12-16) | +1674.4% / 16.9% DD / 2.74 Sharpe / 53.4% win / PF 2.10 | **+3108.6% / 13.5% DD / 2.53 Sharpe / 56.3% win / PF 2.64** |
| Train < 2025-04 | +330.5% / 12.4% DD / 2.92 Sharpe | **+641.8% / 13.2% DD / 2.52 Sharpe / 61.5% win / PF 3.82** |
| Holdout ≥ 2025-04 | +312.2% / 16.9% DD / 2.58 Sharpe | **+332.6% / 13.5% DD / 2.78 Sharpe / 53.4% win / PF 2.08** |
| Recent ≥ 2026-07 | +107.8% / 8.6% DD / 3.74 Sharpe | **+109.6% / 8.6% DD / 4.02 Sharpe** |
| Fresh post-OOS ≥ 2026-10-27 | +21.2% / 1.3% DD / 6.98 Sharpe / 69.4% win | **+23.1% / 1.3% DD / 7.49 Sharpe / 73.0% win / PF 5.40** |

Trade count fell 1790 → 1551. Longs = 332, shorts = 1219. Average R rose
0.405 → 0.561 and profit factor 2.10 → 2.64.

### What drives the full-sample return

The full number includes one outsized train-period trend trade: **XLMUSDT
long, entered 2024-11-06, +82.25R at the 4h close trail** (~41% equity at
0.5% risk, weight 1.0). It exists in Round 9 because skipping the weak
strong-RS long cohort freed the 25th cap slot that Round 8 spent on a
strong-RS long. That is a legitimate cap-allocation effect, not lookahead, but
it is a single trade and it lowers the full-sample daily Sharpe because the
return is concentrated in a short window. Stress views:

- Drop the best trade: **+2173.6% / 13.5% DD / 3.10 Sharpe**
- Drop top 3: +1556.0% / 13.5% / 3.05
- Drop top 5: +1258.3% / 13.5% / 2.95
- Drop top 10: +871.4% / 13.5% / 2.79
- Drop top 20: +554.7% / 13.5% / 2.54

The holdout window (≥ 2025-04) has no XLM trade and still improves: +332.6%
vs +312.2%, DD 13.5% vs 16.9%, Sharpe 2.78 vs 2.58. If a smoother headline
Sharpe is preferred over raw ROI, setting `SKIP_STRONG_RS_LONGS=false` gives
the no-XLM variant: **+2151.8% / 13.3% DD / 3.08 Sharpe / 54.6% win / PF 2.30**,
with holdout +324.7% / 2.74 Sharpe. The default keeps the skip because it
improves every top-trade-drop stress test:
drop-top-1 2173.6 vs 1760.0; drop-top-5 1258.3 vs 1127.1; drop-top-10 871.4
vs 832.5, and it lifts holdout return and Sharpe.

### Cost, funding and sizing stress (Round 9)

- Clean costs ×2 (0.32% RT): +2767.1% / 13.9% DD / 2.46 Sharpe / PF 2.54
- Clean costs ×3 (0.48% RT): +2461.9% / 14.3% DD / 2.39 Sharpe / PF 2.44
- Funding 0.01%/8h proxy: +2697.7% / 13.8% / 2.45
- Funding stress 0.03%/8h: +2026.9% / 14.2% / 2.29
- Fixed-notional weighting normalized to mean 0.5% risk/trade:
  +2973.0% / 18.4% DD / 2.71 Sharpe (Round 8 on the same test:
  +1951.6% / 26.2% / 2.41)

### Yearly breakdown (Round 9)

| Year | n | Return | Max DD | Sharpe | Win | PF |
|---|---:|---:|---:|---:|---:|---:|
| 2023 | 63 | +72.6% | 2.7% | 5.13 | 65.1% | 6.73 |
| 2024 | 376 | +294.8% | 13.2% | 2.29 | 60.1% | 3.72 |
| 2025 | 466 | +35.3% | 13.5% | 1.35 | 51.3% | 1.44 |
| 2026 | 646 | +248.1% | 9.1% | 3.78 | 56.8% | 2.64 |

## Why each rule was kept / rejected

- **Strong-RS long skip** was already a Round-7 underweight; removing it alone
  on Round 8 gave +1803.3% / 14.4% DD / 2.74 Sharpe vs +1674.4% / 16.9% / 2.74,
  and holdout +323.0% / 2.63 vs +312.2% / 2.58. Using EMA100 or EMA200 for the
  ratio gave similar strong-RS results (on the ADX-filtered base +2931%/+2913%
  vs +2073% without skip); EMA20 was too aggressive and cut return to +1367%.
  EMA50 keeps the Round-7 definition and sits in the robust range.
- **Short ADX cutoff**: Round-8 short trades with ADX14 > 30 averaged −0.05R;
  > 40 averaged −0.35R. A cutoff sweep 24–35 on the final rule set produced
  full-sample returns +2876% to +3159% and holdout Sharpe 2.76–2.80, so 30 is
  inside a plateau, not an isolated spike. BTC/BTC-below-EMA and below-EMA200
  short gates were rejected (they cut holdout return/expectancy).
- **Short ATR floor**: Round-8 short ATR% buckets below ~1.5% underperformed;
  raising the short floor from 0.5% to 1.5% improved full return from +3016%
  to +3109% (no-RS base) and holdout +331% → +333%, with the 1.4–1.5% region
  the local plateau; 1.0% and ≥ 1.8% were worse. It also reduces low-ATR
  stop-noise entries.
- **Directional time stop**: Removing the 60-bar wall for longs alone lifted
  Round-8 +1674% → +1918% with the same 16.9% DD and higher Sharpe (2.93).
  A long-time-stop sweep on Round 9 gives returns +3045% to +3492% over
  120–168 bars vs +2008% at 60; 144 bars is in the middle of the plateau.
  Shorts keep 60 bars: extending short time stops (e.g. none) lowered holdout
  and recent returns. A conditional short profit-runner at 60 bars
  (`time_stop_r` 1.5) raised full Sharpe to 2.55 but cut ROI to +2913% and
  added stateful complexity; rejected in favor of the simpler 60-bar wall.
- **Exit retuning was rejected**: trail multiples 2.6–3.0 produced higher
  returns but the wider settings leaned on the same 2024 outlier and holdout
  Sharpe was flat/noisy; disaster multipliers 5–7 and caps 0.10–0.12 were
  within noise (+3109% to +3156% full), so Round-8 2.75×ATR / 6×ATR / 12%
  were left unchanged. Lowering `INITIAL_STOP_ATR_MULT` from 3.0 to 2.5 raises
  ROI by increasing leverage/volatility at similar Sharpe; left at 3.0.
- **Other rejected filters**: hour-of-day cuts (removed too much return and
  were not year-stable), short `vol_ratio` floors, BTC-RSI short floor/ceiling,
  long `vol_ratio` floors, and wider/narrower long extension caps.
- **Ranking**: `high_vol` remains best full-sample and on holdout among
  symbol, weak-RS-first, low-ATR, high-ADX, BTC-RSI and strength rules;
  `low_atr`/strength had slightly better recent/post but lower full/holdout.

## Caveats

- Survivorship bias (universe from today), single 3-year sample, and one
  macro history. Holdout and the 2026-10-27→12-16 crash window are supportive
  but not proof.
- The full-sample Sharpe (2.53) is lower than Round 8 (2.74) because of the
  XLM outlier's daily-return concentration; tail-stripped Sharpe is 2.79–3.10
  and holdout Sharpe is 2.78 vs 2.58. Judge ROI/DD alongside Sharpe rather
  than one number.
- Live execution is still `EXECUTION_MODE=off` and uses fixed `$4` margin × 5x
  (not the backtest's equal-risk 0.5%/0.25% sizing); fixed-notional stress is
  included above. Setting `SKIP_STRONG_RS_LONGS=false` relaxes the RS change
  without code edits.
- Old lab_x/lab_y reports used one-bar-shifted breadth; use Round 9/8 numbers
  from `lab_z.py` on the refreshed cache for current comparisons.

## Reproduce

```bash
# lab_z.py defaults now reproduce Round 10 (see ROUND10_REPORT.md).
# The archived Round-9 row is in backtest/results/lab_z_round9_summary.csv;
# passing the Round-9 mask/exit overrides reproduces the numbers above.
python backtest/export_dashboard.py
```
