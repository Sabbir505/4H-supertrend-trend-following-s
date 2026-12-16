"""Portfolio-level research lab (round 7).

The six prior rounds tuned ENTRIES and EXITS; the portfolio layer was always
simulated as pooled compounding with no concurrency control (REPORT §8:
"Concurrency approximated"). Live evidence says that layer now matters most:
on Sep 28 2026 the book took 12 correlated shorts in one scan and on Sep 26-28
three A-quality longs (ETHFI/SYRUP/JTO) stopped out together. This lab tests
four dimensions the ledger has never touched:

  Y1  timeline caps    — max concurrent positions per direction / total heat,
                         applied on a true chronological timeline with
                         per-symbol re-simulation when a cap rejects a trade
                         (fixed-point: a rejected entry frees the symbol for
                         its next flip, exactly like the live scanner).
  Y2  flip dynamics    — whipsaw conditioning at entry: ST flip count in the
                         trailing window and the length of the regime that
                         just ended (short regime = likely chop, long regime =
                         possibly exhaustion).
  Y3  RS vs BTC        — longs only when symbol/BTC ratio > its own EMA
                         (trade relative strength, not just absolute trend).
  Y4  regime overlays  — BTC-vol percentile risk scaling and drawdown-adaptive
                         risk (half risk while equity is below its own MA).

Baseline = the DEPLOYED hybrid (round 6b): entry ATR(10) band+initial stop,
close-triggered chandelier with rolling ATR(14), 6xATR/12% disaster net,
Sunday skip, breadth gate 0.15, quality A/B, breadth-scaled risk 0.5%/0.25%.
Window = round-5b 3y OOS (entries >= 2023-10-01); train <= 2025-04-01,
holdout after (round-5d split). Selection looks at train; holdout is only
touched by finalists, as before.

Usage:  python lab_y.py            # all parts
        python lab_y.py caps       # only Y1
        python lab_y.py cond       # only Y2/Y3 conditioning study
        python lab_y.py overlay    # only Y4 overlays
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
from lab_x import (CACHE, EVAL_START, TRAIN_END, RECENT_START, BREADTH_GATE,
                   BREADTH_THRESHOLD, RISK_FULL, breadth_series, btc_st_series,
                   load_symbol, build_plans, simulate, portfolio)

RESULTS = BT / "results"

# Deployed exit mode (config.py defaults + .env): close-triggered chandelier,
# rolling ATR(14) ratchet, static 6xATR disaster stop capped at 12%.
DEPLOYED_EXITS = dict(stop_mode="close_disaster", disaster_mult=6.0,
                      disaster_cap=0.12, trail_atr="rolling")


# ── shared symbol context ───────────────────────────────────────────────────

def build_all(atr_entry_period: int = 10):
    """Load every symbol, build deployed entry plans, simulate deployed exits.
    Returns {sym: (df, plans, dirv, atr14, trades_df)} plus a flat trade frame
    with symbol, breadth weight and per-trade features needed by Y2/Y3."""
    breadth = breadth_series()
    btc = btc_st_series()
    btc_df = pd.read_parquet(CACHE / "BTCUSDT.parquet")
    # BTC context series on the shared 4h open-time grid (all symbols share it)
    btc_close = btc_df["close"]
    btc_atr_pct = (ind.atr(btc_df, 14) / btc_df["close"] * 100)
    # BTC ST flip density: rolling count of direction changes over 20 bars
    _, btc_d = ind.supertrend(btc_df, 10, 3.5)
    btc_flip = (btc_d != btc_d.shift(1)).astype(float)
    btc_flips20 = btc_flip.rolling(20).sum()

    out, rows = {}, []
    syms = sorted(p.stem for p in CACHE.glob("*.parquet"))
    t0 = time.time()
    for sym in syms:
        df, btc_dir, bk = load_symbol(sym, breadth, btc)
        plans, dirv = build_plans(df, btc_dir, bk, atr_period=atr_entry_period)
        if not plans:
            continue
        atr14 = ind.atr(df, 14).to_numpy()

        # per-plan features (causal: only bars <= idx)
        st_flip = (dirv != np.roll(dirv, 1)).astype(float)
        st_flip[0] = 0.0
        flips20 = pd.Series(st_flip, index=df.index).rolling(20).sum()
        # length of the regime that just ended = bars since previous flip
        regime_len = np.full(len(df), np.nan)
        flip_is = np.flatnonzero(st_flip)
        for k, i in enumerate(flip_is):
            if k > 0:
                regime_len[i] = i - flip_is[k - 1]
        regime_len = pd.Series(regime_len, index=df.index)
        # market-wide chop: BTC ST flip density on the same grid
        bf = btc_flips20.reindex(df.index).ffill()

        # RS vs BTC: symbol close / BTC close, ratio vs its own EMA
        ratio = df["close"] / btc_close.reindex(df.index).ffill()
        rs_ok = (ratio > ind.ema(ratio, 50)).to_numpy()

        # BTC vol percentile (trailing 100 bars, inclusive of current)
        bvp = btc_atr_pct.reindex(df.index).ffill()
        vol_pct = bvp.rolling(100).rank(pct=True)

        trades = simulate(df, plans, dirv, atr_arr=atr14, **DEPLOYED_EXITS)
        pmap = {p["idx"]: p for p in plans}
        for tr in trades:
            p = pmap[tr["orig_idx"]]
            i = p["idx"]
            rows.append({
                "symbol": sym, **{k: tr[k] for k in
                                  ("entry_time", "exit_time", "direction",
                                   "net_r", "gross_r", "bars_held",
                                   "exit_reason", "orig_idx")},
                "breadth": p["breadth"],
                "weight": 1.0 if p["breadth"] >= BREADTH_THRESHOLD else 0.5,
                "flips20": float(flips20.iat[i]),
                "regime_len": float(regime_len.iat[i])
                              if np.isfinite(regime_len.iat[i]) else np.nan,
                "btc_flips20": float(bf.iat[i]) if np.isfinite(bf.iat[i])
                               else np.nan,
                "rs_ok": bool(rs_ok[i]),
                "btc_vol_pct": float(vol_pct.iat[i])
                               if np.isfinite(vol_pct.iat[i]) else np.nan,
            })
        out[sym] = (df, plans, dirv, atr14)
    flat = pd.DataFrame(rows)
    flat = flat[flat["entry_time"] >= EVAL_START].reset_index(drop=True)
    print(f"built {len(flat)} baseline trades over {len(out)} symbols "
          f"in {time.time()-t0:.0f}s")
    return out, flat


def tier_rank(direction: str, breadth: float) -> int:
    """Live per-scan sort: A-tier (confirmed longs) before B-tier shorts."""
    if direction == "LONG" and breadth >= BREADTH_THRESHOLD:
        return 0
    return 1


def windows(flat: pd.DataFrame):
    et = pd.DatetimeIndex(flat["entry_time"])
    return {
        "full": np.ones(len(flat), dtype=bool),
        "train": (et < TRAIN_END).to_numpy() if hasattr(et < TRAIN_END, "to_numpy") else np.asarray(et < TRAIN_END),
        "holdout": np.asarray(et >= TRAIN_END),
        "recent": np.asarray(et >= RECENT_START),
    }


def report(flat: pd.DataFrame, w: np.ndarray, name: str) -> list[dict]:
    out = []
    for wname, mask in windows(flat).items():
        m = mask & w if w is not None else mask
        sub = flat[m]
        p = portfolio(sub.reset_index(drop=True),
                      sub["weight"].to_numpy(), RISK_FULL)
        out.append({"variant": name, "window": wname, **p})
    return out


# ── Y1: timeline caps with per-symbol re-simulation ─────────────────────────

def timeline_apply(data: dict, flat: pd.DataFrame,
                   max_per_dir: int | None = None,
                   max_total: int | None = None,
                   max_heat: float | None = None,
                   max_iters: int = 6) -> pd.DataFrame:
    """Chronological portfolio simulation. Entries walk forward in time; a
    candidate is rejected if, at its entry instant, the open set violates a
    cap. Rejections feed back per symbol: the rejected plan is removed and the
    symbol re-simulated (its NEXT flip can now trade, like the live scanner),
    iterated to a fixed point. Heat = sum of breadth weights of open legs."""
    keep_plans = {s: [dict(p) for p in v[1]] for s, v in data.items()}
    cur = flat.copy()
    for _ in range(max_iters):
        # live per-scan order: entries at the same instant are taken
        # quality-tier first (main.py sorts A before B), then by symbol
        cur = cur.assign(
            _tier=[tier_rank(d, b) for d, b in zip(cur["direction"],
                                                   cur["breadth"])])

        def _sort_key(t):
            return (pd.Timestamp(t["entry_time"]), t["_tier"], t["symbol"])

        cur = cur.sort_values(["entry_time", "_tier", "symbol"],
                              kind="stable").reset_index(drop=True)
        open_exit, open_dir, open_w = [], [], []
        rejected = {}                      # (symbol, orig_idx) -> True
        for _, t in cur.iterrows():
            et = pd.Timestamp(t["entry_time"])
            # exits processed before entries at the same instant (main.py
            # order: process_exits then check_entries)
            while open_exit and min(open_exit) <= et:
                j = int(np.argmin(open_exit))
                open_exit.pop(j), open_dir.pop(j), open_w.pop(j)
            d = 1 if t["direction"] == "LONG" else -1
            same = sum(1 for x in open_dir if x == d)
            heat = sum(open_w)
            ok = True
            if max_per_dir is not None and same >= max_per_dir:
                ok = False
            elif max_total is not None and len(open_exit) >= max_total:
                ok = False
            elif max_heat is not None and heat + t["weight"] > max_heat + 1e-9:
                ok = False
            if ok:
                open_exit.append(pd.Timestamp(t["exit_time"]))
                open_dir.append(d)
                open_w.append(float(t["weight"]))
            else:
                rejected[(t["symbol"], int(t["orig_idx"]))] = True
        if not rejected:
            break
        # remove rejected plans, re-simulate those symbols, rebuild flat
        for (sym, oi), _ in rejected.items():
            keep_plans[sym] = [p for p in keep_plans[sym]
                               if p["idx"] != oi]
        rows = []
        for sym, (df, plans, dirv, atr14) in data.items():
            plans = keep_plans[sym]
            if not plans:
                continue
            trades = simulate(df, plans, dirv, atr_arr=atr14,
                              **DEPLOYED_EXITS)
            pmap = {p["idx"]: p for p in plans}
            for tr in trades:
                p = pmap[tr["orig_idx"]]
                rows.append({
                    "symbol": sym,
                    **{k: tr[k] for k in ("entry_time", "exit_time",
                                          "direction", "net_r", "gross_r",
                                          "bars_held", "exit_reason",
                                          "orig_idx")},
                    "breadth": p["breadth"],
                    "weight": 1.0 if p["breadth"] >= BREADTH_THRESHOLD else 0.5})
        nxt = pd.DataFrame(rows)
        nxt = nxt[nxt["entry_time"] >= EVAL_START].reset_index(drop=True)
        cur = nxt
    return cur


def exposure_stats(flat: pd.DataFrame) -> dict:
    """Concurrent-position distribution of a trade set."""
    events = []
    for _, t in flat.iterrows():
        d = 1 if t["direction"] == "LONG" else -1
        events.append((pd.Timestamp(t["entry_time"]), 1, d))
        events.append((pd.Timestamp(t["exit_time"]), -1, d))
    events.sort(key=lambda e: (e[0], e[1]))
    n = n_long = n_short = mx = 0
    for _, delta, d in events:
        n += delta
        n_long += delta if d == 1 else 0
        n_short += delta if d == -1 else 0
        mx = max(mx, n, n_long, n_short)
    return {"max_conc": mx, "trades": len(flat)}


def part_caps(data: dict, flat: pd.DataFrame) -> list[dict]:
    print("\n=== Y1: timeline caps (deployed hybrid baseline) ===")
    rows = []
    base_w = np.ones(len(flat), bool)
    rows += report(flat, base_w, "base_nocap")
    exp = exposure_stats(flat)
    print(f"base: max concurrent {exp['max_conc']}")
    variants = [
        ("dir3",  dict(max_per_dir=3)),
        ("dir5",  dict(max_per_dir=5)),
        ("dir8",  dict(max_per_dir=8)),
        ("tot10", dict(max_total=10)),
        ("heat4", dict(max_heat=4.0)),
        ("heat6", dict(max_heat=6.0)),
        ("dir5_heat6", dict(max_per_dir=5, max_heat=6.0)),
        ("dir3_heat4", dict(max_per_dir=3, max_heat=4.0)),
    ]
    for name, cfg in variants:
        t0 = time.time()
        sel = timeline_apply(data, flat, **cfg)
        w_mask = np.ones(len(sel), bool)
        rows += report(sel, w_mask, name)
        e = exposure_stats(sel)
        r = {x["window"]: x for x in rows if x["variant"] == name}
        print(f"{name:12s} n={e['trades']:5d} maxconc={e['max_conc']:3d} "
              f"full {r['full']['ret']:+.0f}/{r['full']['dd']:.0f}/"
              f"{r['full']['sharpe']:.2f} "
              f"train {r['train']['ret']:+.0f}/{r['train']['dd']:.0f}/"
              f"{r['train']['sharpe']:.2f} "
              f"hold {r['holdout']['ret']:+.0f}/{r['holdout']['dd']:.0f}/"
              f"{r['holdout']['sharpe']:.2f}  [{time.time()-t0:.0f}s]")
    return rows


# ── Y2/Y3: entry conditioning study ─────────────────────────────────────────

def bucket(flat: pd.DataFrame, col: str, bins, labels) -> pd.DataFrame:
    sub = flat.dropna(subset=[col]).copy()
    sub["bucket"] = pd.cut(sub[col], bins=bins, labels=labels)
    g = sub.groupby("bucket", observed=True).agg(
        n=("net_r", "size"), avg_r=("net_r", "mean"),
        win=("net_r", lambda x: (x > 0).mean() * 100))
    return g.round(3)


def part_cond(flat: pd.DataFrame) -> None:
    print("\n=== Y2: flip-dynamics conditioning (full window) ===")
    longs = flat[flat["direction"] == "LONG"]
    shorts = flat[flat["direction"] == "SHORT"]
    for label, sub in (("ALL", flat), ("LONG", longs), ("SHORT", shorts)):
        g = bucket(sub, "flips20", [0, 1.5, 2.5, 3.5, 4.5, 100],
                   ["<=1", "2", "3", "4", "5+"])
        print(f"-- flips20 (ST flips in trailing 20 bars), {label}:")
        print(g.to_string())
    for label, sub in (("ALL", flat), ("LONG", longs), ("SHORT", shorts)):
        g = bucket(sub, "regime_len", [0, 4.5, 9.5, 19.5, 49.5, 1e9],
                   ["<=4", "5-9", "10-19", "20-49", "50+"])
        print(f"-- regime_len (bars the just-ended regime lasted), {label}:")
        print(g.to_string())
    for label, sub in (("ALL", flat), ("LONG", longs), ("SHORT", shorts)):
        g = bucket(sub, "btc_flips20", [0, 2.5, 4.5, 6.5, 100],
                   ["<=2", "3-4", "5-6", "7+"])
        print(f"-- btc_flips20 (BTC ST flips, trailing 20 bars), {label}:")
        print(g.to_string())

    print("\n=== Y3: RS-vs-BTC long filter (ratio > ratio-EMA50) ===")
    g = longs.groupby("rs_ok").agg(
        n=("net_r", "size"), avg_r=("net_r", "mean"),
        win=("net_r", lambda x: (x > 0).mean() * 100)).round(3)
    print(g.to_string())
    # per-window split for the RS filter
    for wname, mask in windows(longs).items():
        sub = longs[mask]
        if len(sub) == 0:
            continue
        a = sub[sub["rs_ok"]]["net_r"]
        b = sub[~sub["rs_ok"]]["net_r"]
        print(f"  {wname:8s} rs_ok n={len(a):4d} avg={a.mean():+.3f} | "
              f"rs_bad n={len(b):4d} avg={b.mean():+.3f}")

    # per-window split for the regime-length cuts (the pre-registered ones)
    for wname, mask in windows(flat).items():
        sub = flat[mask]
        lo = sub[(sub["direction"] == "LONG") &
                 sub["regime_len"].between(5, 9)]["net_r"]
        sh50 = sub[(sub["direction"] == "SHORT") &
                   (sub["regime_len"] >= 50)]["net_r"]
        print(f"  {wname:8s} long_regime5-9 n={len(lo):4d} "
              f"avg={lo.mean() if len(lo) else float('nan'):+.3f} | "
              f"short_regime50+ n={len(sh50):4d} "
              f"avg={sh50.mean() if len(sh50) else float('nan'):+.3f}")


# ── Y5: pre-registered filters as portfolio runs ────────────────────────────

def part_filters(flat: pd.DataFrame) -> list[dict]:
    """Turn the conditioning findings into filtered trade sets and compound
    them (same portfolio math as everywhere else). Filters were chosen from
    the conditioning tables; holdout numbers are the honest check."""
    print("\n=== Y5: filters as portfolio runs ===")
    rows = []
    rows += report(flat, np.ones(len(flat), bool), "base")

    def keep_mask(df, **kw):
        m = np.ones(len(df), bool)
        if kw.get("no_long_regime_5_9"):
            m &= ~((df["direction"] == "LONG") &
                   df["regime_len"].between(5, 9).fillna(False)).to_numpy()
        if kw.get("no_short_regime_50"):
            m &= ~((df["direction"] == "SHORT") &
                   (df["regime_len"] >= 50).fillna(False)).to_numpy()
        if kw.get("longs_weak_rs_only"):
            m &= ~((df["direction"] == "LONG") &
                   df["rs_ok"].to_numpy()).to_numpy()
        if kw.get("longs_weak_rs_half"):
            w = df["weight"].to_numpy().copy()
            idx = (df["direction"] == "LONG").to_numpy() & df["rs_ok"].to_numpy()
            w[idx] *= 0.5
            return m, w
        return m

    filters = [
        ("no_L5_9", dict(no_long_regime_5_9=True)),
        ("no_S50", dict(no_short_regime_50=True)),
        ("no_L5_9+no_S50", dict(no_long_regime_5_9=True,
                                no_short_regime_50=True)),
        ("longs_weakRS_only", dict(longs_weak_rs_only=True)),
        ("longs_weakRS_half", dict(longs_weak_rs_half=True)),
        ("combo_all", dict(no_long_regime_5_9=True, no_short_regime_50=True,
                           longs_weak_rs_half=True)),
    ]
    for name, kw in filters:
        r = keep_mask(flat, **kw)
        if isinstance(r, tuple):
            m, w = r
        else:
            m, w = r, None
        sub = flat[m].reset_index(drop=True)
        ww = w[m] if w is not None else sub["weight"].to_numpy()
        for wname, mask in windows(sub).items():
            p = portfolio(sub[mask].reset_index(drop=True),
                          ww[mask], RISK_FULL)
            rows.append({"variant": name, "window": wname, **p})
        r2 = {x["window"]: x for x in rows if x["variant"] == name}
        print(f"{name:18s} full {r2['full']['ret']:+8.1f}/"
              f"{r2['full']['dd']:4.1f}/{r2['full']['sharpe']:.2f} "
              f"n={r2['full']['trades']:5d} | train {r2['train']['ret']:+8.1f}/"
              f"{r2['train']['dd']:4.1f}/{r2['train']['sharpe']:.2f} | "
              f"hold {r2['holdout']['ret']:+8.1f}/"
              f"{r2['holdout']['dd']:4.1f}/{r2['holdout']['sharpe']:.2f}")
    return rows

    print("\n=== Y4a: BTC vol percentile at entry ===")
    g = bucket(flat, "btc_vol_pct", [0, 0.25, 0.5, 0.75, 1.01],
               ["q1", "q2", "q3", "q4"])
    print(g.to_string())


# ── Y4: overlays on the timeline ────────────────────────────────────────────

def overlay_dd_adaptive(flat: pd.DataFrame, ma_n: int = 20,
                        scale: float = 0.5) -> pd.DataFrame:
    """Drawdown-adaptive risk, CAUSAL: a trade's size is decided at its ENTRY
    instant, so only equity known at that instant may inform it. Equity is
    marked trade-by-trade in exit-time order (a trade's P&L lands on equity
    when it closes); for each trade we take the last equity mark strictly
    before its entry and compare it to the trailing ma_n-mark mean. (An
    earlier draft decided size in exit order — a lookahead: trades exiting
    after this trade's entry informed its size. That version printed
    +9020%/2.19 Sharpe and was wrong.)"""
    out = flat.copy()
    # equity marks in exit order
    ex_order = np.argsort(pd.DatetimeIndex(out["exit_time"]).to_numpy(),
                          kind="stable")
    ex_sorted = out.iloc[ex_order]
    eq = np.empty(len(out))
    e = 1.0
    for k, r in enumerate(ex_sorted.itertuples()):
        eq[k] = e
        e = e * (1.0 + RISK_FULL * r.weight * r.net_r)
    exit_times = pd.DatetimeIndex(ex_sorted["exit_time"]).to_numpy()
    entry_times = pd.DatetimeIndex(out["entry_time"]).to_numpy()
    # last mark strictly before each entry + trailing mean of last ma_n marks
    j = np.searchsorted(exit_times, entry_times, side="left") - 1
    new_w = out["weight"].to_numpy().copy()
    for k in range(len(out)):
        if j[k] < 0:
            continue                      # no closed trades yet — full risk
        lo = max(0, j[k] - ma_n + 1)
        ma = float(np.mean(eq[lo:j[k] + 1]))
        if eq[j[k]] < ma:
            new_w[k] *= scale
    out["weight"] = new_w
    return out


def overlay_vol(flat: pd.DataFrame, lo: float = 0.75,
                scale: float = 0.5) -> pd.DataFrame:
    """BTC-vol regime scaling: half risk when entry-time BTC vol percentile is
    above `lo` (top quartile by default)."""
    out = flat.copy()
    m = out["btc_vol_pct"] > lo
    out.loc[m, "weight"] = out.loc[m, "weight"] * scale
    return out


def part_overlay(flat: pd.DataFrame) -> list[dict]:
    print("\n=== Y4: risk overlays on the uncapped baseline ===")
    rows = []
    rows += report(flat, np.ones(len(flat), bool), "base")
    vol = overlay_vol(flat)
    rows += report(vol, np.ones(len(vol), bool), "vol_q4_half")
    dd = overlay_dd_adaptive(flat)
    rows += report(dd, np.ones(len(dd), bool), "dd_adapt20_half")
    dd33 = overlay_dd_adaptive(flat, ma_n=10)
    rows += report(dd33, np.ones(len(dd33), bool), "dd_adapt10_half")
    both = overlay_vol(dd)
    rows += report(both, np.ones(len(both), bool), "vol+dd_adapt20")
    res = pd.DataFrame(rows)
    piv = res.pivot(index="variant", columns="window",
                    values=["ret", "dd", "sharpe", "avg_r"])
    with pd.option_context("display.width", 200):
        print(piv.round(2).to_string())
    return rows


# ── main ────────────────────────────────────────────────────────────────────

def main():
    which = [a for a in sys.argv[1:]] or ["caps", "cond", "overlay"]
    data, flat = build_all()
    all_rows = []
    if "caps" in which:
        all_rows += part_caps(data, flat.copy())
    if "cond" in which:
        part_cond(flat.copy())
        all_rows += part_filters(flat.copy())
    if "overlay" in which:
        all_rows += part_overlay(flat.copy())
    if all_rows:
        pd.DataFrame(all_rows).to_csv(RESULTS / "lab_y_summary.csv",
                                      index=False)
        print(f"\nsaved results/lab_y_summary.csv")
    # always persist the baseline trade set with features for follow-up study
    flat.to_csv(RESULTS / "lab_y_baseline_trades.csv", index=False)
    print("saved results/lab_y_baseline_trades.csv")


if __name__ == "__main__":
    main()
