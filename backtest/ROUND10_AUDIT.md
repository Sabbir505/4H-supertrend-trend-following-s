# Round-10 audit: why the reported ROI was impossible

**Finding: the user was right. The +113,070% (1,131x) headline was inflated by a portfolio accounting bug.**

## Bug 1: retroactive compounding in `lab_x.portfolio` (dominant)
Old code sorted trades by `exit_time` and compounded sequentially:

```python
for r, w in zip(trades_by_exit["net_r"], weights):
    eq *= 1.0 + risk * w * r
```

A trade's return was applied to the equity at its **exit** time, so gains realized by other positions while it was open were retroactively reinvested into it. With up to 25 concurrent positions (average 11.5 open in Round 10) and long holds (e.g. XLM 110 bars), this fabricated huge compounding.

Fix in `backtest/lab_x.py`: event-driven accounting with each trade's dollar risk fixed from equity at its **entry** time; exits realize P&L and same-timestamp exits free slots before entries. `lab_z.report_windows`, dashboard, validation and stress scripts all use the corrected function.

Effect at 1.0% risk, same Round-10 trades:
- old exit-compounded: +113,069.5% / 21.8% DD / 2.62 Sharpe
- corrected entry-sized: +26,688.5% / 22.8% DD / 2.78 Sharpe (close fill)

## Bug 2: close-triggered exits filled at the historical close
`simulate_symbol` filled close-triggered chandelier and time-stop exits at the signal candle's close. The live bot scans 5 minutes after candle close and sends a market order near the next bar open. `lab_z.DEFAULT_EXIT` now sets `exit_next_open=True`, filling those exits at the next open (flip exits already used next open). Effect is small (1.0% risk: +26,688% -> +26,266%) but removes an unexecutable same-close fill.

## Corrected Round-10 default (risk 0.5% / 0.25%, next-open close exits)

| Window | Corrected return | Max DD | Sharpe | Win | PF |
|---|---:|---:|---:|---:|---:|
| Full | **+2,283.7%** (23.8x capital) | 11.8% | 2.79 | 58.7% | 3.19 |
| Train | +459.8% | 11.8% | 2.71 | 63.3% | 4.43 |
| Holdout | +325.8% | 10.5% | 3.06 | 56.0% | 2.56 |
| Recent | +109.9% | 8.7% | 4.13 | 57.7% | 3.55 |
| Fresh post-OOS | +19.5% | 1.1% | 8.36 | 73.9% | 6.25 |

Corrected risk frontier (same rules; not extra alpha):
| Full risk | Full return | DD | Sharpe | Holdout return/DD/Sharpe | Post |
|---:|---:|---:|---:|---|---:|
| 0.50% | +2,284% | 11.8% | 2.79 | +326% / 10.5% / 3.06 | +19.5% / 1.1% / 8.36 |
| 0.75% | +8,411% | 17.3% | 2.79 | +683% / 15.4% / 3.00 | +29.9% / 1.7% / 8.32 |
| 1.00% | +26,266% | 22.7% | 2.79 | +1,257% / 20.2% / 2.94 | +40.5% / 2.3% / 8.28 |
| 1.25% | +72,734% | 28.0% | 2.79 | +2,136% / 24.8% / 2.89 | +51.6% / 2.9% / 8.24 |
| 1.50% | +182,700% | 33.1% | 2.79 | +3,429% / 29.2% / 2.84 | +63.0% / 3.4% / 8.20 |

Corrected attribution: old Round-7 baseline corrected at 0.5% risk is +506% / 25.2% DD / 1.72 Sharpe (entry-sized, next-open). Round 10 at 0.5% risk is +2,284% / 11.8% DD / 2.79: ~4.5x return with less than half the DD, so the edge improvement is real but much smaller than the buggy figure. Raising the risk preset from 0.5% to 1.0% multiplies corrected return ~11.5x (and DD ~1.9x); it is leverage, not alpha. Default was reset to 0.5%/0.25% for the low-MDD mandate.

## What still holds after correction
- Corrected full stress: drop top trade +1,736% / 11.8% DD / 3.33 Sharpe; costs x2 +2,082% / 12.2% / 2.72; costs x3 +1,898% / 12.6% / 2.65; funding 0.03%/8h +1,613% / 12.7% / 2.55; fixed-notional normalized +2,150% / 14.4% / 3.02.
- Corrected validation: yearly all positive (+65.4%, +214.7%, +40.3%, +226.2%); 27 rolling 12-month windows 100% positive, worst +40.3%, Sharpe min 1.63; 6-month block bootstrap median 3y return +3,619%, Sharpe p05 1.53; drop XLM +1,713% / 3.33 Sharpe; drop top-5 symbols +1,007% / 3.29.
- Corrected delisted-symbol stress (205 symbols incl. 37 delisted pairs): full +2,072.2% / 14.5% DD / 2.70 Sharpe, holdout +304% / 12.1% / 2.92, post +19.5% / 1.1% / 8.36; delisted symbols contributed 153 trades and +4.4R. Survivorship stress passes, though the available delisted sample is partial (A-D prefixes with data).
- XLM is still an outlier (+82.25R, 2024-11-06 to 2024-11-24, ~+370% move in a real 2024 XLM rally, 110 bars), so concentration is real; drop-XLM stress remains positive.

## Live sizing
`EXECUTION_SIZING=risk` remains default with `RISK_PCT_FULL=0.005`, `RISK_PCT_HALF=0.0025` restored. Real read-only account snapshot was 102.2328 USDT; with cached XLMUSDT close 0.1153 and a 10% stop, full risk sizes 44 contracts ($5.07 notional, $1.01 margin, $0.51 risk); half risk falls below the $5 exchange minimum at this account size and is skipped by the existing safety cap, documented in `LIVE_EXECUTION_PLAN.md`. Dry end-to-end `open_position` verification passes with zero network orders.
