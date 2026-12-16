# Round 10 — corrected 100x investigation, filters and equal-risk live sizing

**Date:** 2026-12-17
**Harness:** `backtest/lab_z.py` after fixing `lab_x.portfolio` to entry-time risk sizing and `exit_next_open=True` for close/time exits.
**Data:** refreshed 4h cache 2023-06-22 -> 2026-12-16 (168 symbols), plus optional 37 delisted-symbol parquet files in `backtest/data_cache/4h_delisted/`.

The previous +113,070% headline was not real: `lab_x.portfolio` retroactively compounded open trades with exit-time equity. See `backtest/ROUND10_AUDIT.md` for the bug, fix and corrected risk attribution.

## Selected configuration
Entry: skip strong-RS longs; shorts require ADX14 <= 30, ATR10% >= 2.2% and 20-bar symbol return >= -12%; longs require flip high-low range >= 0.8 x ATR10; quality A/B, Sunday skip, ATR band 0.5-5%, long BTC RSI14 >= 70 and close <= EMA200 x 1.15, short BTC 60-bar return <= +2%, no breadth gate, high-`vol_ratio` cap priority, max 25 positions.
Exit: min(6 x ATR, 10% of entry) disaster cap; 3 x ATR initial stop (2% floor), 2.75 x ATR rolling ATR(14) close-triggered chandelier armed at +0.5R, opposite-flip exit, long 144 / short 60 time stops. Close-triggered and time exits fill at the next bar open.
Risk: default **0.5% full / 0.25% half** per trade (`RISK_PCT_FULL=0.005`, `RISK_PCT_HALF=0.0025`), scaled by breadth/RS tiers. Live executor `EXECUTION_SIZING=risk` uses same formula; fixed margin is fallback/explicit mode.

## Corrected results (default 0.5%/0.25% risk)
| Window | Return | Max DD | Sharpe | Win | PF |
|---|---:|---:|---:|---:|---:|
| Full | **+2,283.7%** | 11.8% | 2.79 | 58.7% | 3.19 |
| Train | +459.8% | 11.8% | 2.71 | 63.3% | 4.43 |
| Holdout | +325.8% | 10.5% | 3.06 | 56.0% | 2.56 |
| Recent | +109.9% | 8.7% | 4.13 | 57.7% | 3.55 |
| Fresh post-OOS | +19.5% | 1.1% | 8.36 | 73.9% | 6.25 |

Stress (`round10_stress.json`): drop top trade +1,736.2% / 11.8% DD / 3.33 Sharpe; drop top 5 +1,072.4% / 3.29; drop top 20 +548.1% / 2.96; costs x2 +2,082.4% / 12.2% / 2.72; costs x3 +1,897.7% / 12.6% / 2.65; funding 0.01%/8h +2,035.6% / 12.1% / 2.71; funding 0.03%/8h +1,612.6% / 12.7% / 2.55; fixed-notional normalized +2,149.9% / 14.4% / 3.02.

Corrected risk frontier (`round10_stress.json`, same trades, entry-time sizing):
| Full risk | Full return | DD | Sharpe | Holdout return/DD/Sharpe | Post |
|---:|---:|---:|---:|---|---:|
| 0.50% | +2,284% | 11.8% | 2.79 | +326% / 10.5% / 3.06 | +19.5% / 1.1% / 8.36 |
| 0.75% | +8,411% | 17.3% | 2.79 | +683% / 15.4% / 3.00 | +29.9% / 1.7% / 8.32 |
| 1.00% | +26,266% | 22.7% | 2.79 | +1,257% / 20.2% / 2.94 | +40.5% / 2.3% / 8.28 |
| 1.25% | +72,734% | 28.0% | 2.79 | +2,136% / 24.8% / 2.89 | +51.6% / 2.9% / 8.24 |
| 1.50% | +182,700% | 33.1% | 2.79 | +3,429% / 29.2% / 2.84 | +63.0% / 3.4% / 8.20 |

Old Round-7 baseline corrected: 0.5% risk +506% / 25.2% DD / 1.72 Sharpe; 1.0% risk +1,995% / 45.2% DD / 1.67. Round 10 at equal 0.5% risk gives ~4.5x return and less than half DD; the risk preset multiplies leverage, not alpha.

## Validation beyond full sample (corrected)
`validate_round10.py` -> `round10_validation.json` / `.log`:
- Yearly: 2023 +65.4% / 1.8% DD / 5.82; 2024 +214.7% / 11.8% / 2.39; 2025 +40.3% / 10.5% / 1.86; 2026 +226.2% / 8.7% / 3.82.
- Rolling 12m: 27 windows, 100% positive, worst +40.3%, Sharpe min 1.63, worst DD 12.0%.
- Monthly 6m-block bootstrap (39 months, 2000 draws): P(ret>0)=100%, p05/p50/p95 3y return +1,002% / +3,619% / +12,778%, Sharpe p05/p50 1.53/2.08, DD p50/p95 4.7%/6.6%.
- Drop symbols: XLM +1,712.7% / 3.33; QNT +1,861.9% / 2.75; XRP +2,047.9% / 3.01; RAY +2,107.8% / 2.74; VET +2,080.2% / 2.75; top-5 together +1,007.4% / 3.29 Sharpe.
- Shorts-only cap-aware +160.9% / 17.0% DD / 2.10 full, holdout +74.4% / 2.01, post +19.5% / 8.36; top-50 liquidity subset +1,644.6% / 11.8% / 3.29, holdout +322.2% / 3.05.
- Parameter neighborhood (12 one-step changes): all positive, holdout Sharpe 3.00-3.07, post 7.54-8.77.
- Delisted-symbol stress (`round10_delisted_validation.json`): 205 symbols incl. 37 delisted Binance spot pairs, 17,336 candidates; full +2,072.2% / 14.5% DD / 2.70 Sharpe, train +437.7% / 14.5% / 2.64, holdout +304.0% / 12.1% / 2.92, recent +109.9%, post +19.5% / 1.1% / 8.36. Delisted symbols produced 153 trades totaling +4.4R (not the source of edge).

## Live sizing and bounded plan
`EXECUTION_SIZING=risk`, default `RISK_PCT_FULL=0.005`, `RISK_PCT_HALF=0.0025` in `.env`; `EXECUTION_MODE=off`. Risk sizing uses 60s-cached `/fapi/v2/account` `totalMarginBalance`, entry stop distance and breadth/RS tier; persisted via `PositionTracker.set_execution_sizing` and used by `api_server._notional_for`; fixed margin fallback if equity unavailable. Real read-only account snapshot: equity 102.2328 USDT, available 92.0030 USDT. With cached XLMUSDT close 0.1153 and a 10% stop, default full risk = qty 44.0, notional $5.07, margin $1.01, risk $0.51; half risk falls below the $5 exchange minimum on this account and is skipped by the existing safety cap. End-to-end dry `open_position` path verified without network orders. Bounded rollout in `LIVE_EXECUTION_PLAN.md`.

## Reproduce
```bash
python backtest/lab_z.py
python backtest/validate_round10.py
python backtest/export_dashboard.py
python -m pytest -q
```
Artifacts: `backtest/ROUND10_REPORT.md`, `backtest/ROUND10_AUDIT.md`, `LIVE_EXECUTION_PLAN.md`, `backtest/results/round10_*.json/.log`, `backtest/results/delisted_download.log`, `backtest/data_cache/4h_delisted/`.
