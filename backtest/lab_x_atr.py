"""ATR-period comparison for the round-6 exit engine.

Live divergence (flagged in the round-6 rollout): the scanner's signal ATR —
the basis for the ATR% band, the 3xATR initial stop and the disaster stop —
is ATR(10) (the Supertrend period), while the round-6 backtests and the
deployed rolling trail use ATR(14). This harness isolates what each piece
costs/gains:

  prod14          legacy wick engine, everything ATR14  (lab baseline)
  prod10          legacy wick engine, everything ATR10  (what live RAN before)
  roll14          close + rolling ATR14 trail, entries ATR14   (lab winner)
  roll14_d        roll14 + 6xATR/12% disaster net
  hybrid_deployed entries ATR10 (band+initial+disaster) + rolling ATR14 trail
                  + disaster net — the EXACT model running in production now
  roll10_trail    entries ATR14 + rolling ATR10 trail (TRAIL_ATR_PERIOD=10)
  roll10_full     everything ATR10 (full live parity, no disaster)
  roll10_full_d   everything ATR10 + disaster net

Usage:  python lab_x_atr.py
"""

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

BT = Path(__file__).parent
sys.path.insert(0, str(BT))
sys.path.insert(0, str(BT.parent))

import indicators as ind
from lab_x import (CACHE, TRAIN_END, RECENT_START, RISK_FULL,
                   BREADTH_THRESHOLD, INIT_MULT, INIT_FLOOR,
                   breadth_series, btc_st_series, build_plans, load_symbol,
                   simulate, portfolio)

DISASTER = dict(stop_mode="close_disaster", disaster_mult=6.0,
                disaster_cap=0.12)

RUNS = (
    ("prod14",        14, 14, {}),
    ("prod10",        10, 10, {"stop_mode": "wick"}),
    ("roll14",        14, 14, {"stop_mode": "close", "trail_atr": "rolling"}),
    ("roll14_d",      14, 14, {"stop_mode": "close", "trail_atr": "rolling",
                               **DISASTER}),
    ("hybrid_deployed", 10, 14, {"stop_mode": "close", "trail_atr": "rolling",
                                 **DISASTER}),
    ("roll10_trail",  14, 10, {"stop_mode": "close", "trail_atr": "rolling"}),
    ("roll10_full",   10, 10, {"stop_mode": "close", "trail_atr": "rolling"}),
    ("roll10_full_d", 10, 10, {"stop_mode": "close", "trail_atr": "rolling",
                               **DISASTER}),
)
# tuple = (name, plan_atr_period, trail_atr_period, simulate cfg)


def main():
    t0 = time.time()
    breadth = breadth_series()
    btc = btc_st_series()
    symbols = sorted(p.stem for p in CACHE.glob("*.parquet"))

    data = {}
    for sym in symbols:
        df, btc_dir, bk = load_symbol(sym, breadth, btc)
        plans14, dirv = build_plans(df, btc_dir, bk, atr_period=14)
        plans10, _ = build_plans(df, btc_dir, bk, atr_period=10)
        data[sym] = {
            "df": df, "dirv": dirv,
            "atr10": ind.atr(df, 10).to_numpy(),
            "atr14": ind.atr(df, 14).to_numpy(),
            "plans14": plans14, "plans10": plans10,
        }
    print(f"loaded {len(data)} symbols in {time.time()-t0:.0f}s")

    rows, reasons, cohort, trades_by = [], {}, [], {}
    cohort_syms = {"ETHFIUSDT", "SYRUPUSDT", "JTOUSDT"}
    for name, p_period, t_period, cfg in RUNS:
        trades = []
        for sym, d in data.items():
            plans = d[f"plans{p_period}"]
            atr_arr = d[f"atr{t_period}"]
            for tr in simulate(d["df"], plans, d["dirv"], atr_arr=atr_arr,
                               **cfg):
                tr["symbol"] = sym
                trades.append(tr)
        tdf = pd.DataFrame(trades)
        trades_by[name] = tdf
        bmap = {}
        for sym, d in data.items():
            for p in d[f"plans{p_period}"]:
                bmap[(sym, p["idx"])] = p["breadth"]
        b = np.array([bmap.get((s, int(oi)), 0.3)
                      for s, oi in zip(tdf["symbol"], tdf["orig_idx"])])
        w = np.where(b >= BREADTH_THRESHOLD, 1.0, 0.5)
        et = pd.DatetimeIndex(tdf["entry_time"])
        for wname, mask in (("full", np.ones(len(tdf), bool)),
                            ("train", et < TRAIN_END),
                            ("holdout", et >= TRAIN_END),
                            ("recent", et >= RECENT_START)):
            m = portfolio(tdf[mask].reset_index(drop=True), w[mask], RISK_FULL)
            rows.append({"variant": name, "window": wname, **m})
        reasons[name] = tdf["exit_reason"].value_counts().to_dict()
        is_coh = tdf["symbol"].isin(cohort_syms) & (tdf["reentry_no"] == 0) & \
            (et >= pd.Timestamp("2026-09-26", tz="UTC")) & \
            (et < pd.Timestamp("2026-09-28", tz="UTC"))
        keys = set(zip(tdf.loc[is_coh, "symbol"], tdf.loc[is_coh, "orig_idx"]))
        for _, t in tdf[[((s, oi) in keys) for s, oi in
                         zip(tdf["symbol"], tdf["orig_idx"])]].iterrows():
            cohort.append({"variant": name, "symbol": t["symbol"],
                           "exit": round(float(t["exit"]), 5),
                           "reason": t["exit_reason"],
                           "exit_time": str(t["exit_time"])[:16],
                           "net_r": round(float(t["net_r"]), 3)})
        print(f"[{name}] {len(tdf)} trades")

    res = pd.DataFrame(rows)
    res.to_csv(BT / "results" / "lab_x_atr_summary.csv", index=False)
    print("\n=== full / train / holdout / recent : ret% / dd% / sharpe ===")
    for name, p_period, t_period, _cfg in RUNS:
        row = res[res["variant"] == name].set_index("window")
        cells = []
        for wname in ("full", "train", "holdout", "recent"):
            r = row.loc[wname]
            cells.append(f"{wname} {r['ret']:+.0f}/{r['dd']:.0f}/"
                         f"{r['sharpe']:.2f} n={int(r['trades'])} "
                         f"aR={r['avg_r']:+.3f}")
        print(f"{name:15s} " + " | ".join(cells))

    print("\n=== exit reasons (full) ===")
    for name, vc in reasons.items():
        print(f"{name:15s} {vc}")

    print("\n=== paired net_r diffs (same entries where they exist) ===")
    base = trades_by["roll14"]
    for name in ("roll10_trail", "roll14_d", "hybrid_deployed",
                 "roll10_full_d"):
        t = trades_by[name]
        m = base.merge(t, on=["symbol", "orig_idx", "direction"],
                       suffixes=("_a", "_b"))
        d = m["net_r_b"] - m["net_r_a"]
        se = d.std() / np.sqrt(len(d))
        print(f"{name:15s} vs roll14: pairs={len(d)} "
              f"mean={d.mean():+.4f}R t={d.mean()/se:+.1f} "
              f"better={(d>0).mean()*100:.0f}%")

    print("\n=== Sep-26 cohort ===")
    print(pd.DataFrame(cohort).to_string(index=False))


if __name__ == "__main__":
    main()
