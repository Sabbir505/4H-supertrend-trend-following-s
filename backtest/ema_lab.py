"""20/55 EMA cross on 4H — research harness.

Question
--------
The live EMA strategy is a bare 20/55 cross with an opposite-cross exit. Which
filters and exit structures actually improve it, and do those improvements
survive out of sample?

Method
------
- Closed 4H spot klines from data_cache/4h (~3.3y, 168 symbols, today's
  universe -> survivorship bias, stated in the report).
- Signal on the closed bar, entry at the NEXT bar's open. No lookahead.
- Indicators from indicators.py: identical math to the production scanner.
- Exits from engine.simulate_symbol: opposite cross ('flip'), ATR stop,
  chandelier trail, fixed TP, breakeven, time stop, partials.
- Costs 0.16% round trip (taker + slippage), same as the rest of the lab.
- R is measured in units of the initial stop distance (engine convention).
  Flip-only variants pass stop_active=False and normalise R by REF_ATR*ATR,
  so avg_r stays comparable across variants.
- One position per symbol. Trades pooled across symbols; the equity curve
  compounds at 1% risk per trade — an approximation that ignores shared
  capital across ~150 concurrent symbols, so read avg_r / PF, not the
  headline return.

Splits
------
IS : 2023-07-01 .. 2025-06-30   (tuning)
OOS: 2025-07-01 .. now          (verification)
Plus per-calendar-year breakdown for the finalists.

Usage
-----
    python ema_lab.py stage1     # exit structures on the bare cross
    python ema_lab.py stage2     # filters on the best exit structure
    python ema_lab.py stage3     # combinations + OOS/yearly detail
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))

import engine
import indicators as ind
from metrics import compute_metrics

CACHE = Path(__file__).parent / "data_cache" / "4h"
RESULTS = Path(__file__).parent / "results"
RESULTS.mkdir(exist_ok=True)

START = pd.Timestamp("2023-07-01", tz="UTC")
IS_END = pd.Timestamp("2025-07-01", tz="UTC")
END = pd.Timestamp("2026-10-28", tz="UTC")

MIN_BARS = 800          # ~4 months: EMA200 warm plus a usable window
REF_ATR = 2.0           # R yardstick for stop-less variants

DEFAULT = dict(
    fast=20, slow=55,
    trend_ema=0,        # require close on the trade side of EMA(N)
    btc_gate=False,     # require BTC 4H close on the trade side of its EMA200
    daily_ema=0,        # require close vs daily EMA(N)
    disp_atr=0.0,       # cross close must clear the slow EMA by N*ATR
    confirm=0,          # bars the cross must survive before entry
    adx_min=0.0,
    rsi_max=100.0, rsi_min=0.0,
    atr_min=0.0, atr_max=100.0,
    vol_mult=0.0,
    cross_ret_max=0.0,  # cross bar's own return cap (blow-off guard)
    direction='both',   # both | long | short
    btc_exit=False,     # force-flat longs while BTC is below its 4H EMA200
    stop=0.0,           # protective SL in ATRs (0 = none)
    trail=0.0,          # chandelier trail in ATRs (0 = off)
    tp_r=None,          # fixed take-profit in R (needs stop>0)
    time_stop=None,     # bars
    be_at=None,         # move SL to entry after N R
    partial=None,       # (r_mult, fraction)
    control=None,       # 'random' = shuffle-entry control
    seed=7,
)


# ───────────────────────────── data ─────────────────────────────

def load_frames(min_bars: int = MIN_BARS) -> dict[str, pd.DataFrame]:
    frames = {}
    for f in sorted(CACHE.glob("*.parquet")):
        df = pd.read_parquet(f)
        if len(df) < min_bars:
            continue
        df = df[~df.index.duplicated(keep='first')].sort_index()
        df.attrs['symbol'] = f.stem
        frames[f.stem] = df
    return frames


def _btc_gate(frames: dict) -> pd.Series:
    b = frames.get('BTCUSDT')
    if b is None:
        return None
    e = ind.ema(b['close'], 200)
    return pd.Series((b['close'] > e).to_numpy(), index=b['close_time']).sort_index()


def attach_gates(df: pd.DataFrame, btc_gate: pd.Series | None,
                 daily_period: int) -> pd.DataFrame:
    out = df.reset_index().sort_values('close_time')
    if btc_gate is not None:
        right = btc_gate.rename('btc_bull').reset_index()
        right.columns = ['close_time', 'btc_bull']
        out = pd.merge_asof(out, right, on='close_time', direction='backward')
    if daily_period:
        d_close = df['close'].resample('1D').last().dropna()
        d_ema = ind.ema(d_close, daily_period)
        g = (d_close > d_ema).astype(float)
        g.index = (g.index + pd.Timedelta('1D')).astype('datetime64[us, UTC]')
        right = g.rename('daily_bull').reset_index()
        right.columns = ['close_time', 'daily_bull']
        out['close_time'] = out['close_time'].astype('datetime64[us, UTC]')
        out = pd.merge_asof(out, right, on='close_time', direction='backward')
    return out.set_index('open_time')


# ─────────────────────────── signals ───────────────────────────

def make_plans(df: pd.DataFrame, cfg: dict) -> tuple[list, np.ndarray]:
    """Entry plans for one symbol + the direction array used by flip exits."""
    c = df['close']
    fast = ind.ema(c, cfg['fast'])
    slow = ind.ema(c, cfg['slow'])
    diff = fast - slow
    atr = ind.atr(df, cfg.get('atr_period', 14))
    atr_frac = (atr / c).to_numpy()

    cross_up = ((diff > 0) & (diff.shift(1) <= 0)).to_numpy()
    cross_dn = ((diff < 0) & (diff.shift(1) >= 0)).to_numpy()
    if cfg['confirm']:
        n = cfg['confirm']
        cross_up = (cross_up & (diff > 0)).copy()
        cross_dn = (cross_dn & (diff < 0)).copy()
        cross_up = np.roll(cross_up, n) & (diff > 0).to_numpy()
        cross_dn = np.roll(cross_dn, n) & (diff < 0).to_numpy()
        cross_up[:n] = False
        cross_dn[:n] = False

    longs = pd.Series(cross_up, index=df.index)
    shorts = pd.Series(cross_dn, index=df.index)

    if cfg['disp_atr']:
        d = cfg['disp_atr'] * atr
        longs &= (c - slow) >= d
        shorts &= (slow - c) >= d
    if cfg['trend_ema']:
        t = ind.ema(c, cfg['trend_ema'])
        mode = cfg.get('trend_mode', 'close')
        if mode == 'slow':
            longs &= slow > t
            shorts &= slow < t
        elif mode == 'slope':
            rising = t > t.shift(cfg.get('slope_bars', 10))
            longs &= rising
            shorts &= ~rising
        else:
            longs &= c > t
            shorts &= c < t
    if cfg['btc_gate'] and 'btc_bull' in df:
        longs &= df['btc_bull'] == 1
        shorts &= df['btc_bull'] == 0
    if cfg['daily_ema'] and 'daily_bull' in df:
        longs &= df['daily_bull'] == 1
        shorts &= df['daily_bull'] == 0
    if cfg['adx_min']:
        a = ind.adx(df)
        longs &= a > cfg['adx_min']
        shorts &= a > cfg['adx_min']
    if cfg['rsi_max'] < 100 or cfg['rsi_min'] > 0:
        r = ind.rsi(c)
        if cfg['rsi_max'] < 100:
            longs &= r < cfg['rsi_max']
        if cfg['rsi_min'] > 0:
            shorts &= r > cfg['rsi_min']
    if cfg['atr_min'] > 0:
        ap = (atr / c * 100).to_numpy()
        longs &= ap >= cfg['atr_min']
        shorts &= ap >= cfg['atr_min']
    if cfg['atr_max'] < 100:
        ap = (atr / c * 100).to_numpy()
        longs &= ap <= cfg['atr_max']
        shorts &= ap <= cfg['atr_max']
    if cfg['vol_mult']:
        vm = df['volume'] > cfg['vol_mult'] * df['volume'].rolling(20).mean()
        longs &= vm
        shorts &= vm
    if cfg.get('cross_ret_max', 0.0):
        # The cross bar is `confirm` bars back (the bar that closed through
        # the slow EMA). Reject crosses created by one oversized candle —
        # the blow-off guard shipped in ema_cross.py (Round 11).
        bar_ret = c / c.shift(1) - 1.0
        cross_ret = bar_ret.shift(cfg['confirm'])
        cap = float(cfg['cross_ret_max'])
        longs &= cross_ret <= cap
        shorts &= cross_ret >= -cap
    if cfg['direction'] == 'long':
        shorts &= False
    elif cfg['direction'] == 'short':
        longs &= False

    li = np.flatnonzero(longs.to_numpy())
    si = np.flatnonzero(shorts.to_numpy())
    if cfg['control'] == 'random':
        rng = np.random.default_rng(cfg['seed'])
        pool = np.arange(200, len(df) - 1)
        picks = rng.choice(pool, size=len(li) + len(si), replace=False)
        picks.sort()
        li = picks[:len(li)]
        si = picks[len(li):]

    plans = []
    for i, d in [(int(i), 1) for i in li] + [(int(i), -1) for i in si]:
        af = atr_frac[i]
        if not np.isfinite(af) or af <= 0:
            continue
        stop_mult = cfg['stop'] or REF_ATR
        sl_frac = max(stop_mult * af, 0.005)
        plans.append(engine.TradePlan(
            idx=i, direction=d, sl_frac=sl_frac,
            tp_frac=(cfg['tp_r'] * sl_frac) if cfg['tp_r'] else None,
            exit_mode='trail' if cfg['trail'] else 'fixed',
            trail_mult=cfg['trail'] or 3.0, atr_entry=atr.iat[i],
            time_stop_bars=cfg['time_stop'], breakeven_at_r=cfg['be_at'],
            partials=[cfg['partial']] if cfg['partial'] else None,
            atr_pct=af, stop_active=bool(cfg['stop'] or cfg['trail']),
        ))
    flip = np.sign(diff.to_numpy())
    if cfg.get('btc_exit') and 'btc_bull' in df:
        # Any bar with BTC below its 4H EMA200 looks like an opposite signal,
        # so longs are forced flat at the next open while the regime is bearish.
        bear = (df['btc_bull'].fillna(1).to_numpy() == 0)
        flip = np.where(bear, -1.0, flip)
    return plans, flip


def run(cfg: dict, frames: dict, btc_gate, need_daily: bool = False) -> pd.DataFrame:
    rows = []
    for sym, df in frames.items():
        needs_gates = cfg['btc_gate'] or cfg['daily_ema'] or cfg.get('btc_exit')
        d = attach_gates(df, btc_gate, cfg['daily_ema']) if needs_gates else df
        plans, flip = make_plans(d, cfg)
        if not plans:
            continue
        trades = engine.simulate_symbol(d, plans, one_position=True, flip_dir=flip)
        rows.extend(trades)
    if not rows:
        return pd.DataFrame()
    out = pd.DataFrame(rows)
    out['entry_time'] = pd.to_datetime(out['entry_time'], utc=True)
    out['exit_time'] = pd.to_datetime(out['exit_time'], utc=True)
    return out


def slice_trades(trades: pd.DataFrame, lo, hi) -> pd.DataFrame:
    if trades.empty:
        return trades
    m = (trades['entry_time'] >= lo) & (trades['entry_time'] < hi)
    return trades.loc[m].copy()


def summarize(trades: pd.DataFrame, label: str, split: str) -> dict:
    m = compute_metrics(trades, risk_frac=0.01, bar_hours=4) if not trades.empty else {'trades': 0}
    if m.get('trades'):
        r = trades['net_r']
        cum = r.cumsum()
        # Drawdown of the cumulative-R curve: scale-free, no compounding
        # artefacts from pooling ~150 concurrent symbols.
        m['dd_r'] = round(float(-(cum - cum.cummax()).min()), 1)
        m['t_stat'] = round(float(r.mean() / r.std(ddof=1) * np.sqrt(len(r))), 2) \
            if r.std(ddof=1) else 0.0
    return {'variant': label, 'split': split, **m}


def fmt(rows: list[dict], cols=None) -> str:
    df = pd.DataFrame(rows)
    cols = cols or ['variant', 'split', 'trades', 'win_rate', 'avg_r',
                    'profit_factor', 't_stat', 'dd_r', 'sharpe',
                    'long_avg_r', 'short_avg_r']
    cols = [c for c in cols if c in df.columns]
    d = df[cols].copy()
    for c in ('avg_r', 'long_avg_r', 'short_avg_r'):
        if c in d:
            d[c] = pd.to_numeric(d[c], errors='coerce').round(3)
    return d.to_string(index=False)


def eval_cfg(cfg: dict, frames: dict, btc, label: str) -> list[dict]:
    trades = run(cfg, frames, btc)
    return [summarize(slice_trades(trades, START, IS_END), label, 'IS'),
            summarize(slice_trades(trades, IS_END, END), label, 'OOS')]

# ─────────────────────────── stages ───────────────────────────

BASE_EXIT: dict = {}      # filled in after stage 1


def stage1(frames, btc):
    """Exit structure on the bare 20/55 cross. One hypothesis at a time."""
    variants = [('bare_flip', {})]
    for s in (1.5, 2.0, 3.0, 4.0, 6.0):
        variants.append((f'stop{s:g}', {'stop': s}))
    for t in (2.5, 3.5, 5.0):
        variants.append((f'trail{t:g}', {'trail': t}))
    for s, tp in ((2.0, 2.0), (2.0, 3.0), (3.0, 2.0)):
        variants.append((f'stop{s:g}_tp{tp:g}', {'stop': s, 'tp_r': tp}))
    for s, be in ((2.0, 1.0), (3.0, 1.0)):
        variants.append((f'stop{s:g}_be{be:g}', {'stop': s, 'be_at': be}))
    for s, ts in ((2.0, 30), (2.0, 60), (3.0, 42)):
        variants.append((f'stop{s:g}_t{ts}', {'stop': s, 'time_stop': ts}))
    variants.append(('stop2_part1.5', {'stop': 2.0, 'partial': (1.5, 0.5)}))
    variants.append(('random_ctl', {'control': 'random'}))

    rows = []
    for label, over in variants:
        rows += eval_cfg({**DEFAULT, **over}, frames, btc, label)
    print(fmt(rows))
    pd.DataFrame(rows).to_csv(RESULTS / 'ema_stage1.csv', index=False)


def stage2(frames, btc):
    """Filters on the bare cross, each with a 2xATR protective stop."""
    base = {'stop': 2.0}
    variants = [('base_stop2', {})]
    variants += [(f'ema{t}', {'trend_ema': t}) for t in (100, 200, 400)]
    variants += [('btc_gate', {'btc_gate': True})]
    variants += [(f'daily{t}', {'daily_ema': t}) for t in (50, 100, 200)]
    variants += [(f'disp{d:g}', {'disp_atr': d}) for d in (0.25, 0.5, 1.0)]
    variants += [(f'conf{n}', {'confirm': n}) for n in (1, 2)]
    variants += [(f'adx{a}', {'adx_min': a}) for a in (15, 20, 25)]
    variants += [('rsi70_30', {'rsi_max': 70, 'rsi_min': 30})]
    variants += [(f'atrmin{a:g}', {'atr_min': a}) for a in (0.5, 1.0)]
    variants += [(f'atrmax{a:g}', {'atr_max': a}) for a in (4.0, 6.0)]
    variants += [('vol1.2', {'vol_mult': 1.2})]
    variants += [('long_only', {'direction': 'long'}),
                 ('short_only', {'direction': 'short'}),
                 ('ema200_long', {'trend_ema': 200, 'direction': 'long'})]
    rows = []
    for label, over in variants:
        rows += eval_cfg({**DEFAULT, **base, **over}, frames, btc, label)
    print(fmt(rows))
    pd.DataFrame(rows).to_csv(RESULTS / 'ema_stage2.csv', index=False)


def stage3(frames, btc):
    """Combinations of the stage-2 survivors + per-year detail."""
    combos = [
        ('A_ema200_long', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long'}),
        ('B_long_vol', {'stop': 2.0, 'direction': 'long', 'vol_mult': 1.2}),
        ('C_ema200_vol', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
                          'vol_mult': 1.2}),
        ('D_ema200_conf1', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
                            'confirm': 1}),
        ('E_ema200_vol_conf1', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
                                'vol_mult': 1.2, 'confirm': 1}),
        ('F_vol_conf1', {'stop': 2.0, 'direction': 'long', 'vol_mult': 1.2,
                         'confirm': 1}),
        ('G_ema200_vol_atr0.5', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
                                 'vol_mult': 1.2, 'atr_min': 0.5}),
        ('H_ema200_t30', {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
                          'time_stop': 30}),
        ('I_slow_above200', {'stop': 2.0, 'trend_ema': 200, 'trend_mode': 'slow',
                             'direction': 'long'}),
        ('J_slope200', {'stop': 2.0, 'trend_ema': 200, 'trend_mode': 'slope',
                        'direction': 'long'}),
        ('K_ema200_short', {'stop': 2.0, 'trend_ema': 200, 'direction': 'short'}),
        ('L_ema200_both', {'stop': 2.0, 'trend_ema': 200}),
    ]
    rows = []
    for label, over in combos:
        rows += eval_cfg({**DEFAULT, **over}, frames, btc, label)
    print(fmt(rows))
    pd.DataFrame(rows).to_csv(RESULTS / 'ema_stage3.csv', index=False)

    # Per-year breakdown for the finalists + benchmarks
    years = [(pd.Timestamp(f'{y}-01-01', tz='UTC'),
              pd.Timestamp(f'{y+1}-01-01', tz='UTC')) for y in (2023, 2024, 2025, 2026)]
    print("\nPer-year avg_r (trades) — finalists")
    for label, over in combos[:5]:
        trades = run({**DEFAULT, **over}, frames, btc)
        cells = []
        for lo, hi in years:
            t = slice_trades(trades, lo, hi)
            m = compute_metrics(t, bar_hours=4) if not t.empty else {'trades': 0}
            if m.get('trades'):
                cells.append(f"{lo.year}: {m['avg_r']:+.3f} n={m['trades']}")
            else:
                cells.append(f"{lo.year}: -")
        print(f"  {label:22s} " + " | ".join(cells))

    # BTC buy & hold reference per split
    b = frames['BTCUSDT']
    for name, lo, hi in (('IS', START, IS_END), ('OOS', IS_END, END)):
        s = b.loc[(b.index >= lo) & (b.index < hi), 'close']
        print(f"  BTC buy&hold {name}: {s.iloc[-1] / s.iloc[0] - 1:+.1%}")


def stage4(frames, btc):
    """Does the stage-3 winner survive its own neighbourhood?

    A filter stack that only works at exactly 1.2x volume and exactly EMA200
    is a fitted spike. A stack that degrades gracefully across neighbouring
    values is a mechanism. Also: same filters with RANDOM entries, to prove
    the edge comes from the cross and not from trading less.
    """
    E = {'stop': 2.0, 'trend_ema': 200, 'direction': 'long',
         'vol_mult': 1.2, 'confirm': 1}
    variants = [('E_winner', {})]
    variants += [(f'vol{v:g}', {'vol_mult': v}) for v in (1.1, 1.3, 1.5)]
    variants += [(f'ema{p}', {'trend_ema': p}) for p in (150, 300)]
    variants += [('conf2', {'confirm': 2})]
    variants += [('stop3', {'stop': 3.0}), ('stop1.5', {'stop': 1.5})]
    variants += [('trail3.5', {'trail': 3.5, 'stop': 0.0})]
    variants += [('t30', {'time_stop': 30}), ('t42', {'time_stop': 42})]
    variants += [('atr_min0.5', {'atr_min': 0.5})]
    variants += [('rsi_max75', {'rsi_max': 75})]
    variants += [('random_ctl', {'control': 'random'})]
    # Is 20/55 itself a local optimum, holding everything else equal?
    variants += [(f'pair{f}/{s}', {'fast': f, 'slow': s})
                 for f, s in ((10, 30), (12, 26), (15, 40), (21, 55),
                              (20, 50), (25, 75), (30, 90))]

    rows = []
    for label, over in variants:
        rows += eval_cfg({**DEFAULT, **E, **over}, frames, btc, label)
    print(fmt(rows))
    pd.DataFrame(rows).to_csv(RESULTS / 'ema_stage4.csv', index=False)

    # Full-period pooled stats for the winner, and its exit mix
    trades = run({**DEFAULT, **E}, frames, btc)
    allt = slice_trades(trades, START, END)
    m = compute_metrics(allt, bar_hours=4)
    print("\nWinner, whole period:", {k: m[k] for k in
          ('trades', 'win_rate', 'avg_r', 'profit_factor', 'avg_dur_h')})
    print("Exit mix:", allt['exit_reason'].value_counts().to_dict())
    print("Trades/year:", round(m['trades'] / 3.33, 1),
          "| avg hold h:", m['avg_dur_h'])


def stage5(frames, btc):
    """Final candidates: compare total R (at fixed 1% risk) and drawdown.

    avg_r alone favours tight stops (smaller R denominator), so the decision
    uses total R accumulated and the R drawdown it cost, not avg_r.
    """
    E = dict(stop=2.0, trend_ema=200, direction='long', vol_mult=1.2, confirm=1)
    cands = [
        ('E_stop2', {}),
        ('E_stop1.5', {'stop': 1.5}),
        ('E_stop3', {'stop': 3.0}),
        ('E_t30', {'time_stop': 30}),
        ('E_stop1.5_t30', {'stop': 1.5, 'time_stop': 30}),
        ('E_btc_exit', {'btc_exit': True}),
        ('E_gate_exit', {'btc_exit': True, 'btc_gate': True}),
        ('E_vol1.3', {'vol_mult': 1.3}),
    ]
    rows = []
    for label, over in cands:
        t = run({**DEFAULT, **E, **over}, frames, btc)
        for split, lo, hi in (('IS', START, IS_END), ('OOS', IS_END, END)):
            s = slice_trades(t, lo, hi)
            m = summarize(s, label, split)
            if m.get('trades'):
                m['total_r'] = round(float(s['net_r'].sum()), 1)
            rows.append(m)
    df = pd.DataFrame(rows)
    cols = ['variant', 'split', 'trades', 'win_rate', 'avg_r', 'profit_factor',
            't_stat', 'dd_r', 'total_r', 'avg_dur_h']
    print(df[[c for c in cols if c in df]].to_string(index=False))
    df.to_csv(RESULTS / 'ema_stage5.csv', index=False)

    years = [(pd.Timestamp(f'{y}-01-01', tz='UTC'),
              pd.Timestamp(f'{y+1}-01-01', tz='UTC')) for y in (2023, 2024, 2025, 2026)]
    print("\nPer-year total R")
    for label, over in cands:
        t = run({**DEFAULT, **E, **over}, frames, btc)
        cells = []
        for lo, hi in years:
            s = slice_trades(t, lo, hi)
            cells.append(f"{lo.year}: {s['net_r'].sum():+7.1f} (n={len(s)})"
                         if len(s) else f"{lo.year}: -")
        print(f"  {label:16s} " + " | ".join(cells))
    print("\nExit mix (whole period)")
    for label, over in cands:
        t = slice_trades(run({**DEFAULT, **E, **over}, frames, btc), START, END)
        print(f"  {label:16s} {t['exit_reason'].value_counts().to_dict()}")


def stage6(frames, btc):
    """Round 11: blow-off gates on the shipped v2 stack (ATR% ceiling and
    cross-bar return ceiling). Writes results/ema_round11_blowoff.csv."""
    V2 = dict(stop=2.0, trend_ema=200, direction='long', vol_mult=1.2,
              confirm=1)
    cands = [
        ('v2', {}),
        ('cross_ret<=0.15', {'cross_ret_max': 0.15}),
        ('atr_max=3.5', {'atr_max': 3.5}),
        ('atr_max=4.0', {'atr_max': 4.0}),
        ('atr_max=5.0', {'atr_max': 5.0}),
        ('atr_max=5.0+cross_ret<=0.15 (shipped)',
         {'atr_max': 5.0, 'cross_ret_max': 0.15}),
    ]
    rows = []
    for label, over in cands:
        t = run({**DEFAULT, **V2, **over}, frames, btc)
        for split, lo, hi in (('IS', START, IS_END), ('OOS', IS_END, END),
                              ('FULL', START, END)):
            rows.append(summarize(slice_trades(t, lo, hi), label, split))
    df = pd.DataFrame(rows)
    cols = ['variant', 'split', 'trades', 'win_rate', 'avg_r',
            'profit_factor', 't_stat', 'dd_r']
    print(df[[c for c in cols if c in df]].to_string(index=False))
    df.to_csv(RESULTS / 'ema_round11_blowoff.csv', index=False)


def main():
    stage = sys.argv[1] if len(sys.argv) > 1 else 'stage1'
    frames = load_frames()
    btc = _btc_gate(frames)
    print(f"frames: {len(frames)} symbols, "
          f"{sum(len(f) for f in frames.values()):,} bars")
    if stage == 'stage1':
        stage1(frames, btc)
    elif stage == 'stage2':
        stage2(frames, btc)
    elif stage == 'stage3':
        stage3(frames, btc)
    elif stage == 'stage4':
        stage4(frames, btc)
    elif stage == 'stage5':
        stage5(frames, btc)
    elif stage == 'stage6':
        stage6(frames, btc)
    else:
        raise SystemExit(f"unknown stage {stage!r}")


if __name__ == '__main__':
    main()
