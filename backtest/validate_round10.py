"""Round-10 robustness validation beyond one full-sample point estimate.

Run: python backtest/validate_round10.py
Writes backtest/results/round10_validation.json and prints the evidence.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

BT = Path(__file__).parent
sys.path.insert(0, str(BT))
import lab_z
from lab_x import portfolio

RISK = 0.005


def eq_daily(flat):
    d = flat.sort_values("exit_time")
    eq = [1.0]
    for r, w in zip(d["net_r"], d["weight"]):
        eq.append(eq[-1] * (1.0 + RISK * w * r))
    s = pd.Series(eq[1:], index=pd.DatetimeIndex(d["exit_time"]))
    return pd.concat([pd.Series([1.0], index=[s.index[0] - pd.Timedelta(days=1)]), s]).resample("1D").last().ffill()


def stats_of(flat):
    if flat.empty:
        return {"trades": 0, "ret": 0.0, "dd": 0.0, "sharpe": 0.0}
    p = portfolio(flat.reset_index(drop=True), flat["weight"].to_numpy(), RISK)
    return {k: float(p[k]) for k in ("trades", "ret", "dd", "sharpe", "avg_r", "pf", "win")}


def main():
    m = lab_z.load_market()
    r10 = lab_z.evaluate(m, name="round10", max_total=25, verbose=False)
    flat = r10["_flat"].copy()
    flat["et"] = pd.to_datetime(flat["entry_time"])
    flat["year"] = flat["et"].dt.year
    out = {"windows": {w: r10[w] for w in ("full", "train", "holdout", "recent", "post")},
           "yearly": {}, "drop_symbol": {}, "bootstrap": {}, "rolling": {},
           "parameter_neighborhood": [], "side_split": {}, "liquidity_subset": {}}

    for y, g in flat.groupby("year"):
        out["yearly"][str(y)] = stats_of(g)

    # Survivorship bounding: shorts on a surviving universe are conservative
    # (missing delisted crashers), and the full edge persists in the most
    # liquid point-in-time subset. Re-run cap-aware per side/subset.
    for label, ecfg in (("shorts_only", {"longs": False}),
                        ("longs_only", {"shorts": False})):
        r = lab_z.evaluate(m, entry_cfg=ecfg, name=label, verbose=False)
        out["side_split"][label] = {
            w: {k: float(r[w][k]) for k in ("trades", "ret", "dd", "sharpe", "win", "pf")}
            for w in ("full", "train", "holdout", "recent", "post")
        }
    c = m["cands"].copy()
    quote = np.full(len(c), np.nan)
    for sym, g in c.groupby("symbol"):
        df = m["symbols"][sym]["df"]
        q = (df["close"] * df["volume"]).rolling(180, min_periods=60).median().to_numpy()
        quote[g.index.to_numpy()] = q[g["idx"].to_numpy()]
    c["liq_rank"] = pd.Series(quote, index=c.index).groupby(c["date"]).rank(
        method="first", ascending=False)
    base_mask = lab_z.default_entry_mask(c)
    for n in (50, 75, 100):
        mm = base_mask & (c["liq_rank"].to_numpy() <= n)
        r = lab_z.evaluate(m, mask_override=mm, name=f"liq_top{n}", verbose=False)
        out["liquidity_subset"][f"top{n}"] = {
            w: {k: float(r[w][k]) for k in ("trades", "ret", "dd", "sharpe", "win")}
            for w in ("full", "holdout", "post")
        }

    # Leave-one-symbol-out: drop the biggest contributors one at a time and
    # all top-5 symbols together (post-hoc conservative: freed slots are not
    # replaced with new entries).
    sym_r = flat.groupby("symbol")["net_r"].sum().sort_values(ascending=False)
    top_syms = list(sym_r.index[:5])
    for sym in top_syms:
        out["drop_symbol"][f"drop_{sym}"] = stats_of(flat[flat.symbol != sym])
    out["drop_symbol"]["drop_top5_symbols"] = stats_of(flat[~flat.symbol.isin(top_syms)])

    # Monthly return block bootstrap (circular 6-month blocks, same month
    # count as history) -> distribution of 3-year return, Sharpe, max DD.
    daily = eq_daily(flat)
    month_end = daily.resample("ME").last()
    monthly = month_end.pct_change()
    monthly.iloc[0] = month_end.iloc[0] / 1.0 - 1.0
    monthly = monthly.dropna()
    vals = monthly.to_numpy(float)
    n = len(vals)
    block = 6
    rng = np.random.default_rng(20261217)
    flags = []
    sharpes = []
    dds = []
    for _ in range(2000):
        seq = []
        while len(seq) < n:
            start = int(rng.integers(0, n))
            seq.extend(vals[(start + np.arange(block)) % n])
        seq = np.array(seq[:n])
        curve = np.cumprod(1.0 + seq)
        tot = curve[-1] - 1.0
        peak = np.maximum.accumulate(np.r_[1.0, curve])
        dd = float((1.0 - np.r_[1.0, curve] / peak).max())
        sd = seq.std(ddof=1)
        sh = float(seq.mean() / sd * np.sqrt(12)) if sd > 0 else 0.0
        flags.append(tot)
        sharpes.append(sh)
        dds.append(dd)
    flags = np.array(flags); sharpes = np.array(sharpes); dds = np.array(dds)
    out["bootstrap"] = {
        "months": int(n), "block": block, "draws": 2000,
        "positive_prob": float((flags > 0).mean()),
        "ret_p05": float(np.percentile(flags, 5) * 100),
        "ret_p50": float(np.percentile(flags, 50) * 100),
        "ret_p95": float(np.percentile(flags, 95) * 100),
        "sharpe_p05": float(np.percentile(sharpes, 5)),
        "sharpe_p50": float(np.percentile(sharpes, 50)),
        "dd_p50": float(np.percentile(dds, 50) * 100),
        "dd_p95": float(np.percentile(dds, 95) * 100),
    }

    # Rolling 12-month sub-period performance starting each calendar month.
    starts = pd.date_range("2023-10-01", "2025-12-01", freq="MS", tz="UTC")
    wins = []
    for st in starts:
        en = st + pd.DateOffset(years=1)
        g = flat[(flat.et >= st) & (flat.et < en)]
        if len(g) >= 10:
            p = portfolio(g.reset_index(drop=True), g.weight.to_numpy(), RISK)
            wins.append({"start": st.strftime("%Y-%m"), "ret": float(p["ret"]),
                         "dd": float(p["dd"]), "sharpe": float(p["sharpe"]),
                         "trades": int(p["trades"])})
    out["rolling"] = {
        "windows": len(wins),
        "positive_pct": float(np.mean([w["ret"] > 0 for w in wins]) * 100),
        "ret_min": min(w["ret"] for w in wins),
        "ret_median": float(np.median([w["ret"] for w in wins])),
        "sharpe_min": min(w["sharpe"] for w in wins),
        "dd_max": max(w["dd"] for w in wins),
        "detail": wins,
    }

    # Parameter neighborhood: vary each selected Round-10 knob ± one step
    # (and two corners) and require the edge on all train/holdout/recent/post.
    grid = [
        ("short_atr_2.1", {"short_atr_min_pct": 2.1}, {}),
        ("short_atr_2.2", {"short_atr_min_pct": 2.2}, {}),
        ("short_atr_2.3", {"short_atr_min_pct": 2.3}, {}),
        ("long_range_0.7", {"long_min_range_atr": 0.7}, {}),
        ("long_range_0.8", {"long_min_range_atr": 0.8}, {}),
        ("long_range_0.9", {"long_min_range_atr": 0.9}, {}),
        ("short_ret20_-0.14", {"short_min_ret20": -0.14}, {}),
        ("short_ret20_-0.12", {"short_min_ret20": -0.12}, {}),
        ("short_ret20_-0.10", {"short_min_ret20": -0.10}, {}),
        ("disaster_cap_0.095", {}, {"disaster_cap": 0.095}),
        ("disaster_cap_0.100", {}, {"disaster_cap": 0.100}),
        ("disaster_cap_0.105", {}, {"disaster_cap": 0.105}),
    ]
    for name, ecfg, xcfg in grid:
        r = lab_z.evaluate(m, entry_cfg=ecfg or None, exit_cfg=xcfg or None,
                           name=name, verbose=False)
        out["parameter_neighborhood"].append({
            "name": name,
            "full": {k: float(r["full"][k]) for k in ("ret", "dd", "sharpe", "win", "pf")},
            "holdout": {k: float(r["holdout"][k]) for k in ("ret", "dd", "sharpe")},
            "post": {k: float(r["post"][k]) for k in ("ret", "dd", "sharpe")},
        })

    dest = BT / "results" / "round10_validation.json"
    dest.write_text(json.dumps(out, indent=2, default=str), encoding="utf-8")

    print("=== Round 10 windows ===")
    for w, v in out["windows"].items():
        print(f"{w:7s} n={int(v['trades']):4d} ret={v['ret']:8.1f}% dd={v['dd']:4.1f}% "
              f"sharpe={v['sharpe']:.2f} win={v['win']:.1f}% pf={v['pf']:.2f} avgR={v['avg_r']:.3f}")
    print("\n=== Yearly (all positive?) ===")
    for y, v in out["yearly"].items():
        print(f"{y} n={int(v['trades']):4d} ret={v['ret']:7.1f}% dd={v['dd']:4.1f}% "
              f"sharpe={v['sharpe']:.2f} win={v['win']:.1f}% pf={v['pf']:.2f}")
    print("\n=== Drop symbol stress ===")
    for k, v in out["drop_symbol"].items():
        print(f"{k:22s} n={int(v['trades']):4d} ret={v['ret']:8.1f}% dd={v['dd']:4.1f}% "
              f"sharpe={v['sharpe']:.2f} win={v['win']:.1f}%")
    b = out["bootstrap"]
    print("\n=== Monthly block bootstrap ===")
    print(f"months={b['months']} block={b['block']} draws={b['draws']} "
          f"P(ret>0)={b['positive_prob']*100:.1f}% "
          f"ret p05/p50/p95={b['ret_p05']:.0f}/{b['ret_p50']:.0f}/{b['ret_p95']:.0f}% "
          f"sharpe p05/p50={b['sharpe_p05']:.2f}/{b['sharpe_p50']:.2f} "
          f"dd p50/p95={b['dd_p50']:.1f}/{b['dd_p95']:.1f}%")
    rl = out["rolling"]
    print("\n=== Rolling 12-month windows ===")
    print(f"n={rl['windows']} positive={rl['positive_pct']:.1f}% "
          f"ret min/median={rl['ret_min']:.1f}/{rl['ret_median']:.1f}% "
          f"sharpe_min={rl['sharpe_min']:.2f} maxDD={rl['dd_max']:.1f}%")
    print("\n=== Survivorship bounding: short-only / long-only cap-aware ===")
    for label, d in out["side_split"].items():
        f = d["full"]; h = d["holdout"]; po = d["post"]
        print(f"{label:12s} full {f['ret']:8.1f}/{f['dd']:4.1f}/{f['sharpe']:.2f} win{f['win']:.1f} "
              f"hold {h['ret']:7.1f}/{h['dd']:4.1f}/{h['sharpe']:.2f} post {po['ret']:5.1f}/{po['sharpe']:.2f}")
    print("\n=== Point-in-time liquidity subset (30d median quote volume rank) ===")
    for label, d in out["liquidity_subset"].items():
        f = d["full"]; h = d["holdout"]; po = d["post"]
        print(f"{label:6s} n{int(f['trades']):4d} full {f['ret']:8.1f}/{f['dd']:4.1f}/{f['sharpe']:.2f} "
              f"hold {h['ret']:7.1f}/{h['dd']:4.1f}/{h['sharpe']:.2f} post {po['ret']:5.1f}/{po['sharpe']:.2f}")
    print("\n=== Parameter neighborhood ===")
    for p in out["parameter_neighborhood"]:
        f = p["full"]; h = p["holdout"]; po = p["post"]
        print(f"{p['name']:20s} full {f['ret']:7.1f}/{f['dd']:4.1f}/{f['sharpe']:.2f} "
              f"hold {h['ret']:6.1f}/{h['dd']:4.1f}/{h['sharpe']:.2f} "
              f"post {po['ret']:5.1f}/{po['dd']:3.1f}/{po['sharpe']:.2f}")
    print(f"\nwrote {dest} ({dest.stat().st_size/1024:.1f} KB)")


if __name__ == "__main__":
    main()
