"""Verify the SHIPPED rule equals the BACKTESTED rule on real candles.

The lab (ema_lab.py) is vectorised; production (ema_cross.py) is a
last-bar function. If the two drift apart, the report describes a strategy
the bot does not run. This walks every cached 4h series, builds the v2 signal
set with an independent vectorised implementation, then asserts production
agrees at those bars (signal + direction) and stays quiet at a sample of
non-signal bars.

Not part of the pytest suite: it needs backtest/data_cache and ~1 min.

    python backtest/verify_ema_live_rule.py
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).parent))

import ema_cross  # noqa: E402
import indicators as ind  # noqa: E402
from config import Config  # noqa: E402

CACHE = Path(__file__).parent / "data_cache" / "4h"
FAST, SLOW, TREND, ATR_P = 20, 55, 200, 14
VOL_MULT, CONFIRM = 1.2, 1
ATR_MAX_PCT, CROSS_RET_MAX = 5.0, 0.15


def vectorised_signals(df: pd.DataFrame) -> pd.Series:
    """+1/-1/0 per bar: the v2 long rule, written independently of
    ema_cross.py (mirrors ema_lab.make_plans)."""
    c = df['close']
    fast = c.ewm(span=FAST, adjust=False).mean()
    slow = c.ewm(span=SLOW, adjust=False).mean()
    trend = c.ewm(span=TREND, adjust=False).mean()
    diff = fast - slow

    cross_up = (diff > 0) & (diff.shift(1) <= 0)
    cross_dn = (diff < 0) & (diff.shift(1) >= 0)
    if CONFIRM:
        # the cross fired CONFIRM bars ago and the relation still holds
        up = cross_up.shift(CONFIRM).fillna(False) & (diff > 0) & (diff.shift(1) > 0)
        dn = cross_dn.shift(CONFIRM).fillna(False) & (diff < 0) & (diff.shift(1) < 0)
    else:
        up, dn = cross_up, cross_dn

    vol_ma = df['volume'].rolling(20).mean()
    vol_ok = (df['volume'] > VOL_MULT * vol_ma) & vol_ma.notna()
    up &= (c > trend) & vol_ok
    dn &= (c < trend) & vol_ok

    # Blow-off gates: ATR% ceiling on the alerting bar, cross-bar return cap.
    atr_pct = ind.atr(df, ATR_P) / c * 100.0
    cross_ret = (c / c.shift(1) - 1.0).shift(CONFIRM)
    up &= (atr_pct <= ATR_MAX_PCT) & (cross_ret <= CROSS_RET_MAX)
    dn &= (atr_pct <= ATR_MAX_PCT) & (cross_ret >= -CROSS_RET_MAX)

    out = pd.Series(0, index=df.index, dtype=int)
    out[up] = 1
    out[dn] = -1
    return out


def main():
    cfg = Config()
    print(f"config: {cfg.ema_cross_fast}/{cfg.ema_cross_slow} "
          f"trend={cfg.ema_cross_trend_ema} vol={cfg.ema_cross_vol_mult} "
          f"confirm={cfg.ema_cross_confirm_bars} dir={cfg.ema_cross_direction} "
          f"atr_max={cfg.ema_cross_atr_max_pct} "
          f"cross_ret_max={cfg.ema_cross_cross_ret_max} "
          f"min_bars={cfg.ema_cross_min_bars}")

    agree = disagree = 0
    quiet_checked = quiet_hit = 0
    total_signals = 0
    rng = np.random.default_rng(11)
    per_symbol = []

    for f in sorted(CACHE.glob("*.parquet")):
        df = pd.read_parquet(f)
        df = df[~df.index.duplicated(keep='first')].sort_index()
        if len(df) < 700:
            continue
        sig = vectorised_signals(df)
        idx = np.flatnonzero(sig.to_numpy() != 0)
        idx = idx[idx >= 600]
        total_signals += int((sig.to_numpy()[sig.to_numpy() != 0] == 1).sum())
        per_symbol.append((f.stem, len(idx)))

        # every signal bar, plus a random sample of non-signal bars
        check = list(idx)
        pool = np.arange(600, len(df) - 1)
        noise = rng.choice(pool, size=min(25, len(pool)), replace=False)
        check += [int(i) for i in noise]

        for i in sorted(set(int(x) for x in check)):
            state = ema_cross.evaluate_last_bar(
                df.iloc[:i + 1], FAST, SLOW, ATR_P,
                trend_period=TREND, vol_mult=VOL_MULT, confirm_bars=CONFIRM,
                atr_max_pct=ATR_MAX_PCT, cross_ret_max=CROSS_RET_MAX)
            got = 0 if state is None else state['cross']
            want = int(sig.iloc[i])
            if want != 0:
                if got == want:
                    agree += 1
                else:
                    disagree += 1
                    print(f"  MISMATCH {f.stem} @ {df.index[i]}: "
                          f"vector={want:+d} live={got:+d}")
            else:
                quiet_checked += 1
                quiet_hit += (got != 0)

    print(f"\nlong signals in cache: {total_signals} across "
          f"{len(per_symbol)} symbols")
    print(f"signal bars checked: {agree + disagree} "
          f"(agree {agree}, disagree {disagree})")
    print(f"non-signal bars checked: {quiet_checked} "
          f"(false positives {quiet_hit})")
    top = sorted(per_symbol, key=lambda x: -x[1])[:5]
    print("busiest symbols:", top)
    ok = disagree == 0 and quiet_hit == 0
    print("\nRESULT:", "production matches the backtested rule"
          if ok else "MISMATCH — the shipped rule is not the tested rule")
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
