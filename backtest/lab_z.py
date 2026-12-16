"""lab_z — live-parity research harness built after the Dec-2026 hardening pass.

Differences from lab_x/lab_y:
  * breadth is same-close (no one-bar shift) and counts only symbols with
    MIN_HISTORY_BARS bars, matching scanner.prepare_market_data;
  * ATR(10) is used for entry band/initial stop/disaster, ATR(14) rolling for
    the trail, matching the deployed config;
  * BTCUSDT never generates entries (EXCLUDE_SYMBOLS), but is used for regime
    and breadth;
  * clean cost model: 0.03% entry slip + 0.03% exit slip + 0.05% fee/side
    (0.16% round trip), applied to every fill;
  * portfolio simulation enforces the live MAX_OPEN_POSITIONS cap with the
    same-instant exit-before-entry ordering, A/B tier sorting, and per-symbol
    re-simulation after rejected plans.

All features are causal at the signal bar close. No holdout tuning by default.
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import pandas as pd

import indicators as ind
from lab_x import portfolio

CACHE = Path(__file__).parent / "data_cache" / "4h"
EVAL_START = pd.Timestamp("2023-10-01", tz="UTC")
TRAIN_END = pd.Timestamp("2025-04-01", tz="UTC")
RECENT_START = pd.Timestamp("2026-07-01", tz="UTC")
POST_START = pd.Timestamp("2026-10-27", tz="UTC")   # beyond old cache (fresh OOS)

MIN_HISTORY_BARS = 600
SLIP = 0.0003
FEE_SIDE = 0.0005
FEE_RT = 2 * FEE_SIDE
COST_RT = 2 * (FEE_SIDE + SLIP)   # 0.16%

RISK_FULL = 0.005                 # 0.5% equity per full-risk unit (corrected default)
BREADTH_THRESHOLD = 0.30
BREADTH_GATE = 0.0                # Round-8: disabled (crash shorts allowed)
ATR_MIN, ATR_MAX = 0.5, 5.0
SUNDAY_SKIP = True
INIT_MULT, INIT_FLOOR = 3.0, 0.02
# Round-8 entry-quality gates (match config.py defaults)
LONG_BTC_RSI_MIN = 70.0
LONG_MAX_EMA_DIST = 0.15
SHORT_BTC_RET60_MAX = 0.02
# Round-9 filters (match config.py defaults)
SKIP_STRONG_RS_LONGS = True
SHORT_ADX_MAX = 30.0
# Round-10 defaults
SHORT_ATR_MIN_PCT = 2.2
LONG_MIN_RANGE_ATR = 0.8
SHORT_MIN_RET20 = -0.12
TIME_STOP_LONG_BARS = 144

DEFAULT_EXIT = dict(
    stop_mode="close",          # close + disaster (deployed), wick, close_only, none
    disaster_mult=6.0,
    disaster_cap=0.10,          # Round-10 (was 0.12)
    trail_mult=2.75,            # Round-8 (was 3.5)
    trail_atr_period=14,
    trail_atr_mode="rolling",   # rolling | frozen
    time_stop=60,               # shorts / default (Round-8)
    # Round-9: longs use a longer hard time stop (144 bars) than shorts (60)
    direction_exits={"LONG": {"time_stop": TIME_STOP_LONG_BARS},
                     "SHORT": {"time_stop": 60}},
    trail_start_r=0.5,          # Round-8: arm trail after +0.5R
    exit_next_open=True,        # close-triggered exits fill next open (live-realistic)
    breakeven_r=None,
)

DEFAULT_RISK = dict(
    breadth_full=1.0,
    breadth_half=0.5,
    breadth_threshold=BREADTH_THRESHOLD,
    rs_strong_long_weight=0.5,
    rs_filter=True,
    btc_vol_half_above=None,
    side_weights=None,
)


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    ag = gain.ewm(alpha=1 / period, adjust=False).mean()
    al = loss.ewm(alpha=1 / period, adjust=False).mean()
    out = 100 - 100 / (1 + ag / al.replace(0, np.nan))
    out = out.where(~((al == 0) & (ag > 0)), 100.0)
    out = out.where(~((al == 0) & (ag == 0)), 50.0)
    return out


def _yah(f: pd.Series, n: int) -> pd.Series:
    return f.ewm(span=n, adjust=False).mean()


def load_market(verbose: bool = True,
                extra_cache: str | Path | None = None) -> dict:
    """Load every 4h parquet once, compute causal indicators, breadth, BTC
    context and candidate flip rows. Returns {'symbols': {...}, 'cands': DF}.
    extra_cache optionally adds parquet files (e.g. delisted-symbol
    survivorship stress data) without touching the primary cache."""
    t0 = time.time()
    files = sorted(CACHE.glob("*.parquet"))
    if extra_cache:
        files = files + sorted(Path(extra_cache).glob("*.parquet"))
    raw_df = {}
    for f in files:
        if f.stem in raw_df:
            continue
        df = pd.read_parquet(f)
        if "close_time" not in df.columns:
            continue
        df = df[~df.index.duplicated(keep="first")].sort_index()
        if len(df) < MIN_HISTORY_BARS:
            continue
        raw_df[f.stem] = df

    # BTC context
    btc = raw_df.get("BTCUSDT")
    if btc is None:
        raise RuntimeError("BTCUSDT cache missing")
    _, btc_dir = ind.supertrend(btc, 10, 3.5)
    btc_ctx = pd.DataFrame(index=btc.index)
    btc_ctx["btc_dir"] = btc_dir.to_numpy()
    btc_ctx["btc_ema200"] = _yah(btc["close"], 200).to_numpy()
    btc_atr14 = ind.atr(btc, 14)
    btc_ctx["btc_atr_pct"] = (btc_atr14 / btc["close"] * 100).to_numpy()
    btc_ctx["btc_vol_pct"] = (
        btc_ctx["btc_atr_pct"].rolling(100).rank(pct=True).to_numpy())
    btc_ctx["btc_close"] = btc["close"].to_numpy()
    btc_ctx["btc_rsi"] = rsi(btc["close"], 14).to_numpy()
    btc_ctx["btc_ret60"] = (
        btc["close"] / btc["close"].shift(60) - 1).to_numpy()

    # Pass 1: indicators + above-ema200 grid for breadth
    prepped = {}
    above_cols = {}
    for sym, df in raw_df.items():
        close = df["close"]
        ema200 = _yah(close, 200)
        n = len(df)
        valid = np.arange(n) >= (MIN_HISTORY_BARS - 1)
        a = pd.Series(np.where(valid & ema200.notna().to_numpy(),
                               (close > ema200).to_numpy().astype(float),
                               np.nan), index=df.index, name=sym)
        above_cols[sym] = a
        prepped[sym] = {"df": df}

    above = pd.concat(above_cols.values(), axis=1)
    cnt = above.notna().sum(axis=1)
    breadth = above.sum(axis=1) / cnt.replace(0, np.nan)
    breadth.name = "breadth"

    # Pass 2: full features, candidates
    symbols = {}
    cand_frames = []
    for sym, df in raw_df.items():
        maps = prepped[sym]
        close = df["close"]
        n = len(df)
        st, dirv = ind.supertrend(df, 10, 3.5)
        atr10 = ind.atr(df, 10)
        atr14 = ind.atr(df, 14)
        atrs = {10: atr10}
        for p in (7, 14, 21, 30):
            atrs[p] = atr14 if p == 14 else ind.atr(df, p)
        ema20 = _yah(close, 20)
        ema50 = _yah(close, 50)
        ema200 = _yah(close, 200)
        r = rsi(close, 14)
        adx = ind.adx(df, 14)
        vol = df["volume"]
        vol_ma20 = vol.rolling(20).mean()
        vol_ratio = vol / vol_ma20.replace(0, np.nan)
        ret20 = close / close.shift(20) - 1
        ret60 = close / close.shift(60) - 1
        ret5 = close / close.shift(5) - 1
        # RS vs BTC: ratio and its EMA50
        btc_c = btc_ctx["btc_close"].reindex(df.index).ffill()
        ratio = close / btc_c
        rs_ok = ratio > _yah(ratio, 50)
        bc = btc_ctx.reindex(df.index)
        breadth_s = breadth.reindex(df.index).ffill()
        btc_vol_pct = bc["btc_vol_pct"].ffill()
        above_s = above[sym].reindex(df.index)
        ema200_slope10 = ema200.pct_change(10)
        ema50_slope10 = ema50.pct_change(10)

        data = {
            "df": df,
            "o": df["open"].to_numpy(),
            "h": df["high"].to_numpy(),
            "l": df["low"].to_numpy(),
            "c": df["close"].to_numpy(),
            "v": vol.to_numpy(),
            "times": df.index,
            "close_time": df["close_time"].to_numpy(),
            "dirv": dirv.to_numpy(),
            "atrs": {p: s.to_numpy() for p, s in atrs.items()},
            "ema200": ema200.to_numpy(),
            "above_ema200": above_s.to_numpy(),
            "breadth": breadth_s.to_numpy(),
            "btc_dir": bc["btc_dir"].to_numpy(),
            "btc_ema200": bc["btc_ema200"].to_numpy(),
            "btc_atr_pct": bc["btc_atr_pct"].to_numpy(),
            "btc_vol_pct": btc_vol_pct.to_numpy(),
            "btc_rsi": bc["btc_rsi"].to_numpy(),
            "btc_ret60": bc["btc_ret60"].to_numpy(),
        }
        symbols[sym] = data

        if sym == "BTCUSDT":
            continue  # live EXCLUDE_SYMBOLS
        prev = np.r_[np.nan, data["dirv"][:-1]]
        flip_long = (prev == -1) & (data["dirv"] == 1)
        flip_short = (prev == 1) & (data["dirv"] == -1)
        idx = np.flatnonzero((flip_long | flip_short) & (np.arange(n) >= MIN_HISTORY_BARS - 1))
        idx = idx[idx + 1 < n]
        if len(idx) == 0:
            continue
        d = np.where(flip_long[idx], 1, -1).astype(np.int8)
        ct = df.index[idx]
        frame = pd.DataFrame({
            "symbol": sym,
            "idx": idx.astype(np.int32),
            "direction": d,
            "date": ct,
            "dow": ct.dayofweek.to_numpy().astype(np.int8),
            "close": data["c"][idx],
            "atr10": data["atrs"][10][idx],
            "atr14": data["atrs"][14][idx],
            "ema200": data["ema200"][idx],
            "ema50": ema50.to_numpy()[idx],
            "ema20": ema20.to_numpy()[idx],
            "ema200_slope10": ema200_slope10.to_numpy()[idx],
            "ema50_slope10": ema50_slope10.to_numpy()[idx],
            "rsi": r.to_numpy()[idx],
            "adx": adx.to_numpy()[idx],
            "vol_ratio": vol_ratio.to_numpy()[idx],
            "ret5": ret5.to_numpy()[idx],
            "ret20": ret20.to_numpy()[idx],
            "ret60": ret60.to_numpy()[idx],
            "atr_pct": (data["atrs"][10][idx] / data["c"][idx] * 100),
            "range_atr": ((df["high"] - df["low"]) / atr10.replace(0, np.nan)).to_numpy()[idx],
            "breadth": data["breadth"][idx],
            "rs_ok": rs_ok.to_numpy()[idx].astype(bool),
            "btc_dir": data["btc_dir"][idx],
            "btc_ema200": data["btc_ema200"][idx],
            "btc_close": bc["btc_close"].to_numpy()[idx],
            "btc_dist_ema200": (bc["btc_close"] / bc["btc_ema200"] - 1).to_numpy()[idx],
            "btc_vol_pct": data["btc_vol_pct"][idx],
            "btc_rsi": data["btc_rsi"][idx],
            "btc_ret60": data["btc_ret60"][idx],
            "above_ema200": data["above_ema200"][idx],
            "bars": idx.astype(np.int32),
        })
        cand_frames.append(frame)

    cands = pd.concat(cand_frames, ignore_index=True)
    cands = cands[np.isfinite(cands["atr10"]) & np.isfinite(cands["ema200"])].copy()
    cands["dist_ema200"] = cands["close"] / cands["ema200"] - 1.0
    cands["dist_ema50"] = cands["close"] / cands["ema50"] - 1.0
    cands["atr_pct"] = cands["atr10"] / cands["close"] * 100.0
    if verbose:
        print(f"loaded {len(symbols)} symbols, {len(cands)} flip candidates "
              f"in {time.time()-t0:.1f}s; cache ends {max(d['times'].max() for d in symbols.values())}")
    return {"symbols": symbols, "cands": cands, "breadth": breadth, "btc_ctx": btc_ctx}


# ─── entry selection ────────────────────────────────────────────────────────

def default_entry_mask(c: pd.DataFrame, entry_cfg: dict | None = None) -> np.ndarray:
    e = entry_cfg or {}
    gate = e.get("breadth_gate", BREADTH_GATE)
    thr = e.get("breadth_threshold", BREADTH_THRESHOLD)
    amin = e.get("atr_min", ATR_MIN)
    amax = e.get("atr_max", ATR_MAX)
    sunday_skip = e.get("sunday_skip", SUNDAY_SKIP)
    quality_ab = e.get("quality_ab", True)
    long_rsi_min = e.get("long_btc_rsi_min", LONG_BTC_RSI_MIN)
    long_max_dist = e.get("long_max_ema_dist", LONG_MAX_EMA_DIST)
    short_ret60_max = e.get("short_btc_ret60_max", SHORT_BTC_RET60_MAX)
    skip_strong_rs = e.get("skip_strong_rs_longs", SKIP_STRONG_RS_LONGS)
    short_adx_max = e.get("short_adx_max", SHORT_ADX_MAX)
    short_atr_min = e.get("short_atr_min_pct", SHORT_ATR_MIN_PCT)
    long_min_range = e.get("long_min_range_atr", LONG_MIN_RANGE_ATR)
    short_min_ret20 = e.get("short_min_ret20", SHORT_MIN_RET20)
    b = c["breadth"].to_numpy()
    d = c["direction"].to_numpy()
    long_ok = ((d == 1) & (c["close"].to_numpy() > c["ema200"].to_numpy()))
    short_ok = ((d == -1) & (c["btc_dir"].to_numpy() == -1))
    mask = ((b >= gate) & (c["atr_pct"].to_numpy() >= amin)
            & (c["atr_pct"].to_numpy() <= amax))
    if sunday_skip:
        mask &= c["dow"].to_numpy() != 6
    if quality_ab:
        mask &= ((long_ok & (b >= thr)) | (short_ok & ((b < thr) | (b >= 0.5))))
    else:
        mask &= (long_ok | short_ok)
    # Round-8 gates (set a threshold to None to disable that gate)
    if long_rsi_min is not None:
        mask &= ~long_ok | (c["btc_rsi"].to_numpy() >= long_rsi_min)
    if long_max_dist is not None:
        mask &= ~long_ok | (c["dist_ema200"].to_numpy() <= long_max_dist)
    if short_ret60_max is not None:
        mask &= ~short_ok | (c["btc_ret60"].to_numpy() <= short_ret60_max)
    # Round-9: skip strong-RS longs; shorts only at ADX <= max and ATR% >= min
    if skip_strong_rs:
        mask &= ~(long_ok & c["rs_ok"].to_numpy().astype(bool))
    if short_adx_max is not None:
        mask &= ~short_ok | (c["adx"].to_numpy() <= short_adx_max)
    if short_atr_min is not None:
        mask &= ~short_ok | (c["atr_pct"].to_numpy() >= short_atr_min)
    # Round-10: decisive long flip range; skip post-capitulation shorts
    if long_min_range is not None:
        mask &= ~long_ok | (c["range_atr"].to_numpy() >= long_min_range)
    if short_min_ret20 is not None:
        mask &= ~short_ok | (c["ret20"].to_numpy() >= short_min_ret20)
    return mask


def build_plans(market: dict, entry_cfg: dict | None = None,
                exit_cfg: dict | None = None, risk_cfg: dict | None = None,
                mask_override: np.ndarray | None = None) -> dict[str, list[dict]]:
    e = entry_cfg or {}
    x = {**DEFAULT_EXIT, **(exit_cfg or {})}
    rcfg = {**DEFAULT_RISK, **(risk_cfg or {})}
    c = market["cands"]
    init_mult = e.get("init_mult", INIT_MULT)
    init_floor = e.get("init_floor", INIT_FLOOR)
    entry_atr_key = e.get("entry_atr", "atr10")
    mask = mask_override if mask_override is not None else default_entry_mask(c, e)
    if e.get("longs", True) is False:
        mask = mask & (c["direction"].to_numpy() == -1)
    if e.get("shorts", True) is False:
        mask = mask & (c["direction"].to_numpy() == 1)
    b = c["breadth"].to_numpy()
    rs = c["rs_ok"].to_numpy()
    d = c["direction"].to_numpy()
    bvol = c["btc_vol_pct"].to_numpy()
    w = np.where(b >= rcfg["breadth_threshold"], rcfg["breadth_full"],
                 rcfg["breadth_half"]).astype(float)
    if rcfg.get("rs_filter", True):
        w = np.where((d == 1) & rs, w * rcfg["rs_strong_long_weight"], w)
    if rcfg.get("side_weights"):
        sw = rcfg["side_weights"]
        w = np.where(d == 1, w * sw.get("long", 1.0), w * sw.get("short", 1.0))
    if rcfg.get("btc_vol_half_above") is not None:
        w = np.where(bvol > rcfg["btc_vol_half_above"], w * 0.5, w)
    tier = np.full(len(c), 2, dtype=np.int8)
    tier[(d == 1) & (b >= rcfg["breadth_threshold"])] = 0
    tier[(d == -1) & ((b < rcfg["breadth_threshold"]) | (b >= 0.5))] = 1
    tier[(d == -1) & (c["symbol"].to_numpy() == "BTCUSDT")] = 3

    sel = c.loc[mask].copy()
    sel["weight"] = w[mask]
    sel["tier"] = tier[mask]
    sel["sl_frac"] = np.maximum(
        init_mult * sel[entry_atr_key].to_numpy() / sel["close"].to_numpy(),
        init_floor)
    plans: dict[str, list[dict]] = {}
    for row in sel.itertuples(index=False):
        plans.setdefault(row.symbol, []).append({
            "idx": int(row.idx), "direction": int(row.direction),
            "sl_frac": float(row.sl_frac),
            "atr_entry": float(getattr(row, entry_atr_key)),
            "breadth": float(row.breadth), "rs_ok": bool(row.rs_ok),
            "tier": int(row.tier), "weight": float(row.weight),
            "adx": float(row.adx), "vol_ratio": float(row.vol_ratio),
            "atr_pct": float(row.atr_pct), "rsi": float(row.rsi),
            "dow": int(row.dow), "ret5": float(row.ret5),
            "ret20": float(row.ret20), "ret60": float(row.ret60),
            "dist_ema200": float(row.dist_ema200),
            "dist_ema50": float(row.dist_ema50),
            "btc_rsi": float(row.btc_rsi),
            "btc_ret60": float(row.btc_ret60),
            "btc_vol_pct": float(row.btc_vol_pct),
            "date": row.date,
        })
    for sym in plans:
        plans[sym].sort(key=lambda p: p["idx"])
    return plans


# ─── simulator ──────────────────────────────────────────────────────────────

def simulate_symbol(data: dict, plans: list[dict], ecfg: dict) -> list[dict]:
    if not plans:
        return []
    o, h, l, c = data["o"], data["h"], data["l"], data["c"]
    times = data["times"]
    dirv = data["dirv"]
    n = len(c)
    out = []
    busy_until = -1
    dir_exits = ecfg.get("direction_exits") or {}
    for plan in plans:
        if plan["idx"] <= busy_until:
            continue
        ei = plan["idx"] + 1
        if ei >= n:
            continue
        d = plan["direction"]
        # Round-9: optional per-direction exit overrides.
        if dir_exits:
            over = dir_exits.get("LONG" if d == 1 else "SHORT") or {}
            if over:
                pcfg = {**ecfg, **over}
            else:
                pcfg = ecfg
        else:
            pcfg = ecfg
        trail_atr = data["atrs"][int(pcfg.get("trail_atr_period", 14))]
        trail_mult = float(pcfg.get("trail_mult", 3.5))
        time_stop = pcfg.get("time_stop", 42)
        time_stop_r = pcfg.get("time_stop_r")
        time_stop_hard = pcfg.get("time_stop_hard")
        stop_mode = pcfg.get("stop_mode", "close")
        use_disaster = (stop_mode in ("close", "wick", "close_disaster", "disaster")
                        and float(pcfg.get("disaster_mult", 0.0) or 0.0) > 0)
        use_trail = stop_mode != "none"
        close_trigger = stop_mode in ("close", "close_disaster")
        rolling_trail = pcfg.get("trail_atr_mode", "rolling") == "rolling"
        be_r = pcfg.get("breakeven_r")
        trail_start_r = pcfg.get("trail_start_r")
        partials_cfg = pcfg.get("partials")  # list[(r_mult, frac)]
        flip_exit = pcfg.get("flip_exit", True)
        trail_anchor = pcfg.get("trail_anchor", "close")
        trail_arm = pcfg.get("trail_arm", "close")
        # Realistic live fills: close-triggered stop / time-stop decisions
        # are made after candle close and executed at market on the next
        # open (the scan runs 5 min later), not retroactively at the close.
        exit_next_open = bool(pcfg.get("exit_next_open", False))

        sl_frac = plan["sl_frac"]
        entry = o[ei] * (1.0 + d * SLIP)
        sl = entry * (1.0 - d * sl_frac)
        atr_entry = plan["atr_entry"]
        trail = entry - d * max(trail_mult * atr_entry, sl_frac * entry)
        if not use_trail:
            trail = None
        disaster = None
        if use_disaster:
            dist = float(pcfg["disaster_mult"]) * atr_entry
            cap = pcfg.get("disaster_cap")
            if cap:
                dist = min(dist, float(cap) * entry)
            disaster = entry - d * dist

        be_armed = False
        # Match live PositionTracker: trail_start_r=None or <=0 arms immediately.
        trail_active = trail_start_r is None or trail_start_r <= 0
        # partials: list of [r_mult, frac, level, filled_r]
        parts = []
        for rk, fk in (partials_cfg or []):
            parts.append([float(rk), float(fk),
                          entry * (1.0 + d * float(rk) * sl_frac), None])
        extreme = entry

        exit_i = exit_px_raw = reason = None
        for i in range(ei, n):
            # 1) static disaster wick stop
            if disaster is not None and (
                    (d == 1 and l[i] <= disaster)
                    or (d == -1 and h[i] >= disaster)):
                exit_i = i
                exit_px_raw = min(o[i], disaster) if d == 1 else max(o[i], disaster)
                reason = "disaster"
                break
            # 2) chandelier
            if use_trail:
                lvl = max(sl, trail) if d == 1 else min(sl, trail)
                if close_trigger:
                    if (d == 1 and c[i] <= lvl) or (d == -1 and c[i] >= lvl):
                        if exit_next_open and i + 1 < n:
                            exit_i, exit_px_raw, reason = i + 1, o[i + 1], "stop"
                        else:
                            exit_i, exit_px_raw, reason = i, c[i], "stop"
                        break
                else:
                    if (d == 1 and l[i] <= lvl) or (d == -1 and h[i] >= lvl):
                        exit_i = i
                        exit_px_raw = min(o[i], lvl) if d == 1 else max(o[i], lvl)
                        reason = "stop"
                        break
            # 3) partial scale-outs (intrabar touch, limit-like fills)
            if parts:
                for pr in parts:
                    if pr[3] is None and (
                            (d == 1 and h[i] >= pr[2])
                            or (d == -1 and l[i] <= pr[2])):
                        pr[3] = pr[0] - COST_RT / sl_frac
            # 4) opposite flip (confirmation on close, fill at next open)
            if flip_exit and i > ei and dirv[i] == -d:
                if i + 1 < n:
                    exit_i, exit_px_raw = i + 1, o[i + 1]
                else:
                    exit_i, exit_px_raw = i, c[i]
                reason = "flip"
                break
            # 5) time stop (optionally conditional on favorable R; winners can run)
            fav_r = d * (c[i] / entry - 1.0) / sl_frac
            if time_stop is not None and i - ei >= time_stop:
                if time_stop_r is None or fav_r < float(time_stop_r):
                    if exit_next_open and i + 1 < n:
                        exit_i, exit_px_raw, reason = i + 1, o[i + 1], "time"
                    else:
                        exit_i, exit_px_raw, reason = i, c[i], "time"
                    break
            if (time_stop_hard is not None
                    and i - ei >= int(time_stop_hard)):
                if exit_next_open and i + 1 < n:
                    exit_i, exit_px_raw, reason = i + 1, o[i + 1], "time"
                else:
                    exit_i, exit_px_raw, reason = i, c[i], "time"
                break
            # track favorable extreme for high-anchored chandelier
            if d == 1:
                if h[i] > extreme:
                    extreme = h[i]
            else:
                if l[i] < extreme:
                    extreme = l[i]
            # optional trail activation gate & breakeven
            favorable = d * (c[i] / entry - 1.0)
            arm_val = (d * (extreme / entry - 1.0)
                       if trail_arm == "extreme" else favorable)
            if trail_start_r is not None and not trail_active:
                if arm_val >= trail_start_r * sl_frac:
                    trail_active = True
            if be_r is not None and not be_armed:
                if favorable >= be_r * sl_frac:
                    sl = entry if d == 1 else entry
                    be_armed = True
            # 6) ratchet chandelier
            if use_trail and trail_active:
                atr_i = trail_atr[i] if rolling_trail else atr_entry
                if np.isfinite(atr_i) and atr_i > 0:
                    base = extreme if trail_anchor == "high" else c[i]
                    cand = base - d * trail_mult * atr_i
                    trail = max(trail, cand) if d == 1 else min(trail, cand)

        if exit_i is None:
            exit_i, exit_px_raw, reason = n - 1, c[n - 1], "eod"
            if exit_i == ei:
                continue
        exit_fill = exit_px_raw * (1.0 - d * SLIP)
        gross_ret = d * (exit_fill / entry - 1.0)
        net_r = (gross_ret - FEE_RT) / sl_frac
        gross_r = gross_ret / sl_frac
        weight = float(plan["weight"])
        if parts:
            taken = 0.0
            net_r = 0.0
            for pr in parts:
                if pr[3] is not None:
                    net_r += pr[1] * pr[3]
                    taken += pr[1]
            rest = max(0.0, 1.0 - taken)
            if rest > 1e-9:
                net_r += rest * ((gross_ret - FEE_RT) / sl_frac)
        out.append({
            "symbol": plan.get("symbol", data.get("symbol", "")),
            "direction": "LONG" if d == 1 else "SHORT",
            "orig_idx": plan["idx"],
            "entry_time": times[ei], "exit_time": times[exit_i],
            "entry": entry, "exit": exit_fill,
            "exit_reason": reason, "bars_held": int(exit_i - ei),
            "gross_r": float(gross_r), "net_r": float(net_r),
            "weight": weight, "tier": int(plan["tier"]),
            "breadth": plan["breadth"], "rs_ok": plan["rs_ok"],
            "atr_pct": plan["atr_pct"], "adx": plan["adx"],
            "vol_ratio": plan["vol_ratio"], "rsi": plan["rsi"],
            "sl_frac": sl_frac, "dow": plan.get("dow", -1),
            "ret5": plan.get("ret5", 0.0), "ret20": plan.get("ret20", 0.0),
            "ret60": plan.get("ret60", 0.0),
            "dist_ema200": plan.get("dist_ema200", 0.0),
            "dist_ema50": plan.get("dist_ema50", 0.0),
            "btc_rsi": plan.get("btc_rsi", 50.0),
            "btc_ret60": plan.get("btc_ret60", 0.0),
            "btc_vol_pct": plan.get("btc_vol_pct", 0.5),
        })
        busy_until = max(busy_until, exit_i)
    return out

def simulate_all(market: dict, plans: dict[str, list[dict]], ecfg: dict) -> list[dict]:
    trades = []
    for sym, plist in plans.items():
        if not plist:
            continue
        data = market["symbols"][sym]
        ts = simulate_symbol(data, plist, ecfg)
        for t in ts:
            t["symbol"] = sym
        trades.extend(ts)
    return trades


def _rank_tuple(t: dict, rank_mode: str):
    base = (t["entry_time"], t["tier"])
    if rank_mode == "symbol":
        return base + (t["symbol"], t["orig_idx"])
    if rank_mode == "weak_rs_first":
        # within a tier, weak-RS longs before strong-RS longs; shorts by symbol
        pri = 0 if (t["direction"] == "LONG" and not t["rs_ok"]) else 1
        return base + (pri, t["symbol"], t["orig_idx"])
    if rank_mode == "strong_rs_first":
        pri = 0 if (t["direction"] == "LONG" and t["rs_ok"]) else 1
        return base + (pri, t["symbol"], t["orig_idx"])
    if rank_mode == "low_atr":
        return base + (t["atr_pct"], t["symbol"], t["orig_idx"])
    if rank_mode == "high_vol":
        return base + (-t["vol_ratio"], t["symbol"], t["orig_idx"])
    if rank_mode == "high_adx":
        return base + (-t["adx"], t["symbol"], t["orig_idx"])
    if rank_mode == "low_rsi_long":
        pri = -t["rsi"] if t["direction"] == "LONG" else t["rsi"]
        return base + (pri, t["symbol"], t["orig_idx"])
    if rank_mode == "rs_atr":
        pri = t["atr_pct"] + (0.0 if (t["direction"] == "LONG" and not t["rs_ok"]) else 0.0)
        return base + (pri, t["symbol"], t["orig_idx"])
    if rank_mode == "btcrsi":
        return base + (-t["btc_rsi"], t["symbol"], t["orig_idx"])
    if rank_mode == "strength":
        # weak-RS first, then low ATR%, then symbol
        pri = 0 if (t["direction"] == "LONG" and not t["rs_ok"]) else 1
        return base + (pri, t["atr_pct"], t["symbol"], t["orig_idx"])
    return base + (t["symbol"], t["orig_idx"])


def _cap_reject(trades: list[dict], max_total=25, max_per_dir=None,
                max_heat=None, rank_mode: str = "symbol") -> set[tuple[str, int]]:
    """Timeline cap: exits with exit_time <= entry_time free slots before the
    entry is considered; entries sorted by (entry_time, tier, rank)."""
    ordered = sorted(trades, key=lambda t: _rank_tuple(t, rank_mode))
    open_exits = []
    open_dirs = []
    open_w = []
    rejected = set()
    for t in ordered:
        et = t["entry_time"]
        while open_exits:
            j = int(np.argmin(open_exits))
            if open_exits[j] <= et:
                open_exits.pop(j); open_dirs.pop(j); open_w.pop(j)
            else:
                break
        d = 1 if t["direction"] == "LONG" else -1
        same = sum(1 for x in open_dirs if x == d)
        heat = sum(open_w)
        ok = True
        if max_per_dir is not None and same >= max_per_dir:
            ok = False
        elif max_total is not None and len(open_exits) >= max_total:
            ok = False
        elif max_heat is not None and heat + t["weight"] > max_heat + 1e-9:
            ok = False
        if ok:
            open_exits.append(t["exit_time"])
            open_dirs.append(d)
            open_w.append(float(t["weight"]))
        else:
            rejected.add((t["symbol"], int(t["orig_idx"])))
    return rejected


def run_timeline(market: dict, plans: dict[str, list[dict]], ecfg: dict,
                 max_total=25, max_per_dir=None, max_heat=None,
                 max_iters: int = 8, rank_mode: str = "symbol") -> pd.DataFrame:
    """Fixed-point portfolio cap: rejected plans are removed per symbol and
    that symbol is re-simulated so its next flip can trade (live behaviour)."""
    if not plans:
        return pd.DataFrame()
    work = {s: list(p) for s, p in plans.items() if p}
    trades_by_sym: dict[str, list[dict]] = {}
    for sym in list(work):
        ts = simulate_symbol(market["symbols"][sym], work[sym], ecfg)
        for t in ts:
            t["symbol"] = sym
        trades_by_sym[sym] = ts
    for _ in range(max_iters):
        flat = [t for ts in trades_by_sym.values() for t in ts]
        rej = _cap_reject(flat, max_total=max_total,
                          max_per_dir=max_per_dir, max_heat=max_heat,
                          rank_mode=rank_mode)
        if not rej:
            break
        by_sym = {}
        for sym, idx in rej:
            by_sym.setdefault(sym, set()).add(idx)
        for sym, idxs in by_sym.items():
            work[sym] = [p for p in work[sym] if p["idx"] not in idxs]
            ts = simulate_symbol(market["symbols"][sym], work[sym], ecfg)
            for t in ts:
                t["symbol"] = sym
            trades_by_sym[sym] = ts
    rows = [t for ts in trades_by_sym.values() for t in ts]
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows)
    df = df[df["entry_time"] >= EVAL_START].reset_index(drop=True)
    return df


# ─── reporting ──────────────────────────────────────────────────────────────

WINDOWS = {
    "full": lambda et: np.ones(len(et), bool),
    "train": lambda et: et < TRAIN_END,
    "holdout": lambda et: et >= TRAIN_END,
    "recent": lambda et: et >= RECENT_START,
    "post": lambda et: et >= POST_START,
}


def report_windows(flat: pd.DataFrame, name: str = "", risk: float = RISK_FULL,
                   verbose: bool = False) -> dict:
    out = {}
    if flat is None or flat.empty:
        return out
    et = pd.DatetimeIndex(flat["entry_time"])
    for wname, fn in WINDOWS.items():
        m = fn(et)
        sub = flat[m]
        if sub.empty:
            out[wname] = {"variant": name, "window": wname, "trades": 0,
                          "ret": 0.0, "dd": 0.0, "sharpe": 0.0,
                          "avg_r": 0.0, "pf": 0.0, "win": 0.0}
            continue
        sub = sub.reset_index(drop=True)
        p = portfolio(sub, sub["weight"].to_numpy(), risk)
        out[wname] = {"variant": name, "window": wname, **p}
    if verbose:
        r = out
        print(f"{name:24s} n={r['full']['trades']:5d} | "
              f"full {r['full']['ret']:+8.0f}/{r['full']['dd']:4.1f}/"
              f"{r['full']['sharpe']:.2f} wr{r['full']['win']:.0f} | "
              f"train {r['train']['ret']:+7.0f}/{r['train']['dd']:4.1f}/"
              f"{r['train']['sharpe']:.2f} | "
              f"hold {r['holdout']['ret']:+7.0f}/{r['holdout']['dd']:4.1f}/"
              f"{r['holdout']['sharpe']:.2f} | "
              f"recent {r['recent']['ret']:+7.0f}/{r['recent']['dd']:4.1f}/"
              f"{r['recent']['sharpe']:.2f} | "
              f"post {r['post']['ret']:+7.1f}/{r['post']['dd']:4.1f}/"
              f"{r['post']['sharpe']:.2f} wr{r['post']['win']:.0f}")
    return out


def evaluate(market: dict, entry_cfg=None, exit_cfg=None, risk_cfg=None,
             name="variant", max_total=25, max_per_dir=None, max_heat=None,
             mask_override=None, verbose=True, rank_mode: str = "high_vol"):
    x = {**DEFAULT_EXIT, **(exit_cfg or {})}
    plans = build_plans(market, entry_cfg, x, risk_cfg, mask_override)
    flat = run_timeline(market, plans, x, max_total=max_total,
                        max_per_dir=max_per_dir, max_heat=max_heat,
                        rank_mode=rank_mode)
    res = report_windows(flat, name=name, verbose=verbose)
    res["_flat"] = flat
    res["_plans"] = plans
    return res


if __name__ == "__main__":
    m = load_market()
    r = evaluate(m, name="round10_deployed", max_total=25)
    import pandas as _pd
    rows = [v for k, v in r.items() if not k.startswith("_")]
    _pd.DataFrame(rows).to_csv(Path(__file__).parent / "results" /
                               "lab_z_round10_summary.csv", index=False)
