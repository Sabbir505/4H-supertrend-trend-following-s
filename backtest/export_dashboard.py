"""Export the Round-10 research results to the frontend static JSON.

Payload keys keep the existing dashboard schema:
  deployed  -> previous Round-9 config (on the live-parity harness)
  proposal  -> Round-10 config (now live)

Run from project root or backtest/:  python backtest/export_dashboard.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

BACKTEST_DIR = Path(__file__).parent
sys.path.insert(0, str(BACKTEST_DIR))

import lab_z
from lab_x import portfolio

OUT_FILE = BACKTEST_DIR.parent / "frontend" / "public" / "data" / "backtest_results.json"
RISK = 0.005


def equity_curve(flat: pd.DataFrame, risk: float = RISK) -> pd.Series:
    d = flat.sort_values("exit_time")
    eq = [1.0]
    for r, w in zip(d["net_r"], d["weight"]):
        eq.append(eq[-1] * (1.0 + risk * w * r))
    s = pd.Series(eq[1:], index=pd.DatetimeIndex(d["exit_time"]))
    return s.resample("1D").last().ffill()


def yearly_folds(flat: pd.DataFrame) -> list:
    d = flat.copy()
    d["entry_time"] = pd.to_datetime(d["entry_time"])
    d["year"] = d["entry_time"].dt.year
    out = []
    for y, g in d.groupby("year"):
        m = portfolio(g.reset_index(drop=True), g["weight"].to_numpy(), RISK)
        out.append({"name": str(y), "return_pct": m["ret"],
                    "dd_pct": m["dd"], "sharpe": m["sharpe"]})
    return out


def main():
    market = lab_z.load_market()
    c = market["cands"]

    # Previous Round-9 deployed config, re-run on the live-parity harness.
    prev_mask = lab_z.default_entry_mask(c, {
        "breadth_gate": 0.0,
        "long_btc_rsi_min": 70.0,
        "long_max_ema_dist": 0.15,
        "short_btc_ret60_max": 0.02,
        "skip_strong_rs_longs": True,
        "short_adx_max": 30.0,
        "short_atr_min_pct": 1.5,
        "long_min_range_atr": None,
        "short_min_ret20": None,
    })
    prev_exit = dict(
        lab_z.DEFAULT_EXIT,
        disaster_cap=0.12,
        direction_exits={"LONG": {"time_stop": 144},
                         "SHORT": {"time_stop": 60}},
    )
    prev = lab_z.evaluate(market, exit_cfg=prev_exit, mask_override=prev_mask,
                          name="previous", max_total=25, rank_mode="high_vol",
                          verbose=False)
    r10 = lab_z.evaluate(market, name="round10", max_total=25, verbose=True)

    wins = ("full", "train", "holdout", "recent")
    headline = {w: r10[w] for w in wins}
    metrics = {w: {"deployed": prev[w], "proposal": r10[w]} for w in wins}

    flat_prev = prev["_flat"]
    flat_r10 = r10["_flat"]
    eq_prev = equity_curve(flat_prev)
    eq_r10 = equity_curve(flat_r10)
    idx = eq_r10.index.union(eq_prev.index)
    eq_prev = eq_prev.reindex(idx).ffill()
    eq_r10 = eq_r10.reindex(idx).ffill()
    common = eq_prev.dropna().index.intersection(eq_r10.dropna().index)
    start = common[0]
    eq_prev = eq_prev.loc[start:]
    eq_r10 = eq_r10.loc[start:]

    btc = pd.read_parquet(lab_z.CACHE / "BTCUSDT.parquet")["close"].resample("1D").last().dropna()
    btc = btc[(btc.index >= eq_r10.index[0]) & (btc.index <= eq_r10.index[-1])]
    btc_hold = (btc / btc.iloc[0]).reindex(eq_r10.index).ffill()

    curve = pd.DataFrame({
        "deployed": eq_prev.reindex(eq_r10.index).ffill(),
        "proposal": eq_r10,
        "btc_hold": btc_hold,
    }).dropna()
    curve = curve / curve.iloc[0]
    peak = curve["proposal"].cummax()
    dd = (1 - curve["proposal"] / peak) * 100
    equity = [
        {"date": d.strftime("%Y-%m-%d"),
         "deployed": round(float(r["deployed"]) * 100, 2),
         "proposal": round(float(r["proposal"]) * 100, 2),
         "btc_hold": round(float(r["btc_hold"]) * 100, 2)}
        for d, r in curve.iterrows()
    ]
    drawdown = [{"date": d.strftime("%Y-%m-%d"), "dd": round(float(v), 2)}
                for d, v in dd.items()]

    cost_rows = []
    for mult in (1.0, 2.0, 3.0):
        stressed = flat_r10.copy()
        stressed["net_r"] = (flat_r10["net_r"]
                             - (mult - 1.0) * 0.0016 / flat_r10["sl_frac"])
        p = portfolio(stressed.reset_index(drop=True),
                      stressed["weight"].to_numpy(), RISK)
        cost_rows.append({"label": f"{mult:g}× ({0.16 * mult:.2f}% RT)",
                          "return_pct": p["ret"], "pf": p["pf"]})

    payload = {
        "generated_at": pd.Timestamp.now(tz="UTC").isoformat(),
        "config": {
            "name": "4H Supertrend Trend-Ride — Round 10 live (Dec 2026)",
            "params": {
                "entry": "Supertrend(10, 3.5) flip · ATR% band 0.5–5.0 · Sunday skip",
                "long_gate": "weak-RS only (skip strong-RS) · close > EMA200 · quality A · BTC RSI14 ≥ 70 · close ≤ EMA200×1.15 · flip range ≥ 0.8×ATR10",
                "short_gate": "BTC ST bearish · quality B · BTC 60-bar return ≤ +2% · ADX14 ≤ 30 · ATR10% ≥ 2.2 · symbol 20-bar return ≥ -12%",
                "initial_stop": "3.0 ×ATR(10) · min 2% of price",
                "trail": "close-triggered 2.75 ×ATR(14), rolling; arms at +0.5R",
                "disaster_net": "static 6 ×ATR stop, capped at 10% (resting order)",
                "exits": "opposite flip · long 144-bar / short 60-bar time stop",
                "filters": "breadth gate off · quality A/B · volume-ranked cap priority",
                "risk": "0.5%/0.25% — breadth tier × RS tier (strong-RS longs skipped)",
                "portfolio": "max 25 concurrent positions",
                "universe": "top-100 volume + top-100 market cap (~166 symbols)",
                "window": "2023-10-01 → 2026-12-16 (train ≤ 2025-04, fresh post 2026-10-27)",
            },
        },
        "headline": headline,
        "metrics": metrics,
        "equity": equity,
        "drawdown": drawdown,
        "folds": yearly_folds(flat_r10),
        "cost_stress": cost_rows,
        "rounds": [
            {"round": "R1", "title": "8 strategy families swept (~110 configs)",
             "result": "Only the Supertrend-trail family showed positive expectancy."},
            {"round": "R2", "title": "Confluence + exit engineering",
             "result": "Adopted: BTC-ST short gate, time stop. Rejected: partial TPs, break-even, squeeze breakouts."},
            {"round": "R3", "title": "Filters, ensemble, robustness",
             "result": "ADX/RSI hard entry filters lateral; edge survives 3A- costs."},
            {"round": "R4", "title": "Breadth-scaled risk",
             "result": "Adopted full/half risk by breadth; later kept as the live margin tier."},
            {"round": "R5", "title": "3-year OOS + quality tiers",
             "result": "Adopted Sunday skip, quality A/B, daily EMA/volume cross v2."},
            {"round": "R6", "title": "Exit engineering",
             "result": "Adopted close-triggered rolling-ATR chandelier + 6xATR/12% disaster net; rejected re-entry."},
            {"round": "R7", "title": "Portfolio cap & RS tier",
             "result": "Adopted 25-position cap + strong-RS longs at half margin."},
            {"round": "R8", "title": "Live-parity research, crash OOS, risk-adjusted optimisation",
             "result": "Same-close breadth + min-history parity; removed breadth entry gate; BTC RSI/extension/BTC-bounce gates; 2.75xATR trail armed at +0.5R; 60-bar time stop; volume-ranked cap priority. Full +1674%/DD 16.9/Sharpe 2.74."},
            {"round": "R9", "title": "Strong-RS purge, short trend-age/vol filters, directional time stops",
             "result": "Skip strong-RS longs; shorts require ADX14 ≤ 30 and ATR10% ≥ 1.5; longs get a 144-bar time stop (shorts 60). Full +3109%/DD 13.5/Sharpe 2.53, win 56.3%/PF 2.64; drop-top-1 +2174% / Sharpe 3.10; holdout +333%/DD13.5/Sharpe 2.78."},
            {"round": "R10", "title": "Short vol/capitulation filters, decisive long candles, 10% disaster cap",
             "result": "Corrected entry-time portfolio accounting + next-open exits: full +2284%/DD 11.8/Sharpe 2.79/win 58.7%/PF 3.19; holdout +326%/DD 10.5/Sharpe 3.06; fresh post +19.5%/DD 1.1/Sharpe 8.36; delisted-symbol stress +2072%."},
        ],
        "rejected": [
            {"idea": "Partial take-profits / break-even stop", "reason": "win rate rises but ROI and Sharpe fall — truncates the fat tail"},
            {"idea": "Wick-triggered stops / no disaster net", "reason": "wick stops cut return; no disaster raises liquidation tail risk"},
            {"idea": "Re-entry after stop-outs (all flavors)", "reason": "lose on every window; stop-out is informative"},
            {"idea": "Longs-only / no Sunday skip / quality filter off", "reason": "worse return and holdout Sharpe"},
            {"idea": "ADX or volume as global hard entry gates", "reason": "hurts long side; Round-9/10 only apply direction-specific ADX/ATR/ret20 tails"},
            {"idea": "Short below-EMA200 mirror gate / BTC-below-EMA200 short gate", "reason": "reduces short expectancy and holdout returns"},
            {"idea": "Long extension cap below 0.08 / tiny-candle removal", "reason": "cuts too much ROI; range floor 0.8xATR captures the weak low-range tail without starving the long side"},
            {"idea": "Higher-ATR trail / conditional time stops / RS risk overlays", "reason": "wider trails leaned on one outlier; risk-weight overlays lowered ROI or needed extra exchange tiers"},
            {"idea": "Direction- or hour-of-day entry cuts", "reason": "suppress too much return; session/hour bucket edges were not stable across years"},
            {"idea": "30m/1h strategies from earlier rounds", "reason": "no edge after costs on 3-year OOS"},
        ],
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT_FILE, "w", encoding="utf-8") as f:
        json.dump(payload, f)
    print(f"wrote {OUT_FILE} ({OUT_FILE.stat().st_size / 1024:.0f} KB)")
    print("previous full:", prev["full"])
    print("round10 full:", r10["full"])


if __name__ == "__main__":
    main()
