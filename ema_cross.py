"""
4H EMA cross strategy (EMA 20/55) — SIGNAL ONLY.

Rule (v2 + blow-off gates, backtest-driven)
-------------------------------------------
BUY when the fast EMA (20) closes above the slow EMA (55) on a closed 4H
candle, provided:

  1. the symbol's close is above its EMA200 trend filter (trend regime),
  2. the confirming bar's volume is >= 1.2x its 20-bar average,
  3. the crossover still holds one bar later (the confirming bar),
  4. ATR(14) is at most 5% of price (volatility cap), and
  5. the cross bar itself did not move more than 15% (single-bar pump cap).

SELL is the mirror image and is OFF by default: EMA-cross shorts lost money
in every window tested (see the short stats in backtest/EMA_CROSS_REPORT.md).

Research basis (backtest/ema_lab.py, 160+ symbols, Jul-2023..Oct-2026, costs
0.16% round trip, signal on close / entry next open):

                        IS 2023-07..2025-06      OOS 2025-07..2026-10
    bare 20/55 cross    0.255 R/trade  DD 62 R   0.053 R/trade  DD 236 R
    v2                  0.568 R/trade  DD 46 R   0.543 R/trade  DD  34 R
    v2 + blow-off gates 0.621 R/trade  DD 48 R   0.647 R/trade  DD  31 R

Same total R over the period with roughly a seventh of the drawdown. Without
the trend filter, volume gate, confirmation bar and blow-off gates the
strategy is a coin flip that will eventually be uninvestable. The blow-off
gates were added after the 2026-12-17 NOTUSDT alert: a +102% single candle
created the cross, the confirm bar closed 21% off the high, ATR was 10.9% of
price (a 2xATR stop 21.8% away), and the trade went straight to its stop.
In the 3-year cache, crosses with ATR% > 5 average -0.2 R (176 trades) and
crosses where the cross bar moved > 20% average -0.75 R (40 trades).

Why signal-only: the PositionTracker exit engine (Supertrend flip exit,
chandelier ATR trail, 42-bar time stop) is the result of a separate 3-year
study on the Supertrend strategy. An EMA-cross position has a different exit
— the opposite cross, with a 2xATR protective stop — and no validated trail.
Opening a virtual position would silently apply the wrong exits (and
`_evaluate_position` reads `supertrend_dir`, which this strategy never
computes). So this pass records and alerts; it never calls PositionTracker or
the executor.

Deliberately NOT applied: the ST entry filters (breadth gate, Sunday skip,
quality tiers, BTC short gate). Those were fitted to Supertrend flip
entries. Equivalent knobs were tested on this strategy directly and rejected
on out-of-sample evidence — ADX>20 and RSI windows looked superb in-sample
and lost money after 2025-07. The ATR% *upper* cap is the exception: it was
tested on the v2 stack and improved both IS and OOS (see §6 of the report).
"""

import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

import pandas as pd

from scanner import CryptoScanner

logger = logging.getLogger(__name__)

STRATEGY_ID = 'ema_cross'
VOLUME_LOOKBACK = 20


def compute_ema(close: pd.Series, period: int) -> pd.Series:
    """Exponential MA on the same convention as the ST scanner's EMA200
    (adjust=False, seeded at the first bar so the value is recursive from
    the whole fetched history)."""
    return close.ewm(span=period, adjust=False).mean()


def evaluate_last_bar(df: pd.DataFrame, fast_period: int, slow_period: int,
                      atr_period: int, trend_period: int = 0,
                      vol_mult: float = 0.0, confirm_bars: int = 0,
                      atr_max_pct: float = 0.0,
                      cross_ret_max: float = 0.0) -> dict | None:
    """Cross state of the NEWEST closed candle, after the v2 gates.

    confirm_bars=0 reproduces the bare rule (cross on the newest bar).
    confirm_bars=1 requires the crossover to have happened one bar earlier
    and to still hold on the newest bar — the tested fakeout filter.

    atr_max_pct > 0 rejects the signal when ATR(atr_period) / close exceeds
    that percentage (volatility cap). cross_ret_max > 0 rejects a long when
    the cross bar's own close-to-close return exceeds it (a short when it
    falls below -cross_ret_max) — the single-bar pump blow-off guard. Both
    are 0 (disabled) by default so older callers/tests stay unchanged.

    Returns a snapshot dict with `cross` in {1, -1, 0}, or None when the
    frame is too short or an indicator is still NaN. Pure function — no I/O,
    so the unit tests can drive it with synthetic frames.
    """
    need = max(slow_period, atr_period, trend_period) + 2
    if df is None or len(df) < need:
        return None

    close = df['close']
    fast = compute_ema(close, fast_period)
    slow = compute_ema(close, slow_period)
    atr = CryptoScanner.compute_atr(df, atr_period)

    i = len(df) - 1
    j = i - max(0, confirm_bars)          # the bar the crossover must be on
    if j < 1:
        return None

    fast_now = float(fast.iloc[i])
    slow_now = float(slow.iloc[i])
    fast_x = float(fast.iloc[j])
    slow_x = float(slow.iloc[j])
    fast_x_prev = float(fast.iloc[j - 1])
    slow_x_prev = float(slow.iloc[j - 1])
    atr_now = float(atr.iloc[i])
    close_now = float(close.iloc[i])
    if any(pd.isna(v) for v in (fast_now, slow_now, fast_x, slow_x,
                                fast_x_prev, slow_x_prev, atr_now,
                                close_now)) or atr_now <= 0:
        return None

    diff_x = fast_x - slow_x
    diff_x_prev = fast_x_prev - slow_x_prev
    cross = 0
    if diff_x_prev <= 0 < diff_x:
        cross = 1
    elif diff_x_prev >= 0 > diff_x:
        cross = -1

    # Confirmation: the crossover must still hold on every bar since it fired.
    # (With confirm_bars=0 this is vacuous — diff_x sign is what 'cross' means.)
    if cross == 1:
        if not (fast.iloc[j:i + 1] > slow.iloc[j:i + 1]).all():
            cross = 0
    elif cross == -1:
        if not (fast.iloc[j:i + 1] < slow.iloc[j:i + 1]).all():
            cross = 0

    # v2 gates, evaluated on the newest (alerting) bar.
    ema_trend = None
    if trend_period:
        ema_trend = float(compute_ema(close, trend_period).iloc[i])
        if pd.isna(ema_trend):
            return None
        if cross == 1 and not close_now > ema_trend:
            cross = 0
        elif cross == -1 and not close_now < ema_trend:
            cross = 0

    vol_ratio = None
    if vol_mult > 0:
        window = df['volume'].iloc[max(0, i - VOLUME_LOOKBACK + 1):i + 1]
        avg = float(window.mean()) if len(window) else float('nan')
        if not avg or avg <= 0 or pd.isna(avg):
            return None
        vol_ratio = float(df['volume'].iloc[i]) / avg
        if vol_ratio < vol_mult:
            cross = 0

    # Blow-off gates (Round-11 study, EMA_CROSS_REPORT.md §6). Evaluated
    # after the other gates so the snapshot always carries the features.
    atr_pct_now = (atr_now / close_now * 100.0) if close_now else 0.0
    prev_cross_close = float(close.iloc[j - 1])
    cross_ret = (float(close.iloc[j]) / prev_cross_close - 1.0
                 if prev_cross_close > 0 else 0.0)
    if atr_max_pct > 0 and atr_pct_now > atr_max_pct:
        cross = 0
    if cross_ret_max > 0:
        if cross == 1 and cross_ret > cross_ret_max:
            cross = 0
        elif cross == -1 and cross_ret < -cross_ret_max:
            cross = 0

    return {
        'cross': cross,
        'close': close_now,
        'ema_fast': fast_now,
        'ema_slow': slow_now,
        'ema_fast_prev': fast_x_prev,
        'ema_slow_prev': slow_x_prev,
        'ema_trend': ema_trend,
        'vol_ratio': vol_ratio,
        # Signed separation in % of the slow EMA: + = fast above slow. Used
        # to rank signals when a regime flip crosses more symbols than the
        # per-scan alert cap allows.
        'ema_gap_pct': ((fast_now - slow_now) / slow_now * 100.0)
        if slow_now else 0.0,
        'atr': atr_now,
        'atr_pct': atr_pct_now,
        'cross_ret': cross_ret,
        'bar_open': df.index[i],
        'candle_time': (df['close_time'].iloc[i].isoformat()
                        if 'close_time' in df else None),
        'cross_bar_open': df.index[j],
        'cross_candle_time': (df['close_time'].iloc[j].isoformat()
                              if 'close_time' in df else None),
    }


class EmaCrossScanner:
    """Evaluates the EMA fast/slow crossover on the shared scan universe.

    Composed with (not derived from) CryptoScanner: it reuses that object's
    cached universe lists, kline fetch (closed candles only, 429-aware) and
    ATR, so the two strategies can never disagree about what a closed 4H
    candle is.
    """

    def __init__(self, config, data_source: CryptoScanner):
        self.config = config
        self.data = data_source
        self.fast = config.ema_cross_fast
        self.slow = config.ema_cross_slow
        self.trend = config.ema_cross_trend_ema
        self.vol_mult = config.ema_cross_vol_mult
        self.confirm_bars = config.ema_cross_confirm_bars
        self.atr_max_pct = getattr(config, 'ema_cross_atr_max_pct', 0.0)
        self.cross_ret_max = getattr(config, 'ema_cross_cross_ret_max', 0.0)
        self.direction = config.ema_cross_direction
        self.btc_gate = config.ema_cross_btc_gate
        # _v2: the rule changed materially, so old records must not dedupe
        # against new ones (SignalTracker keys on the strategy string).
        self.strategy = f'{STRATEGY_ID}_{self.fast}_{self.slow}_v2'
        self._btc_bull: bool | None = None

    def _fetch_btc_regime(self, interval: str, fetch_limit: int) -> bool | None:
        """True when BTC's last closed candle is above its 4H EMA200.

        Fail-open on a fetch error (return None, gate disabled): killing every
        alert because one request failed would be worse than missing a regime
        check for one pass.
        """
        if not self.btc_gate:
            return None
        try:
            df = self.data.fetch_candles('BTCUSDT', interval, limit=fetch_limit)
        except Exception as e:                       # noqa: BLE001
            logger.warning("EMA cross: BTC regime fetch failed (%s) — gate off", e)
            return None
        if df is None or len(df) < self.trend + 2:
            logger.warning("EMA cross: BTC regime unavailable — gate off")
            return None
        trend = compute_ema(df['close'], self.trend)
        return bool(df['close'].iloc[-1] > trend.iloc[-1])

    def _prepare_symbol(self, symbol: str, interval: str, fetch_limit: int,
                        min_bars: int) -> dict | None:
        """Fetch + evaluate one symbol. None means the symbol was not
        evaluable (fetch failure, short history, NaN indicator) — the frame
        may still be cross-free, which is a different outcome."""
        df = self.data.fetch_candles(symbol, interval, limit=fetch_limit)
        if df is None or len(df) < min_bars:
            return None
        return evaluate_last_bar(df, self.fast, self.slow,
                                 self.config.ema_cross_atr_period,
                                 trend_period=self.trend,
                                 vol_mult=self.vol_mult,
                                 confirm_bars=self.confirm_bars,
                                 atr_max_pct=self.atr_max_pct,
                                 cross_ret_max=self.cross_ret_max)

    def _allowed(self, cross: int) -> bool:
        if cross == 1:
            return self.direction in ('long', 'both')
        if cross == -1:
            return self.direction in ('short', 'both')
        return False

    def _build_signal(self, symbol: str, state: dict, interval: str,
                      volume_list: list, marketcap_list: list) -> dict:
        direction = 'BUY' if state['cross'] == 1 else 'SELL'
        sign = 1 if direction == 'BUY' else -1
        entry = state['close']
        stop_dist = max(self.config.ema_cross_stop_atr_mult * state['atr'],
                        self.config.ema_cross_stop_min_pct * entry)
        return {
            'symbol': symbol,
            'direction': direction,
            'price': round(entry, 8),
            'interval': interval,
            'strategy': self.strategy,
            'ema_fast': round(state['ema_fast'], 8),
            'ema_slow': round(state['ema_slow'], 8),
            'ema_fast_prev': round(state['ema_fast_prev'], 8),
            'ema_slow_prev': round(state['ema_slow_prev'], 8),
            'ema_trend': (round(state['ema_trend'], 8)
                          if state.get('ema_trend') is not None else None),
            'ema_gap_pct': round(state['ema_gap_pct'], 4),
            'vol_ratio': (round(state['vol_ratio'], 3)
                          if state.get('vol_ratio') is not None else None),
            'confirm_bars': self.confirm_bars,
            'atr': round(state['atr'], 8),
            'atr_pct': round(state['atr'] / entry * 100.0, 4),
            'cross_ret': round(state.get('cross_ret', 0.0), 6),
            # Advisory only (nothing enforces it while signal-only) — the
            # 2xATR stop the study used, floored at EMA_CROSS_STOP_MIN_PCT.
            'initial_stop': round(entry - sign * stop_dist, 8),
            # Dedup key: the close time of the ALERTING (confirming) candle.
            # With confirm_bars=1 the crossover itself is one bar older, kept
            # in cross_candle_time — using it as the dedup key would make
            # every signal stale by the time it fires.
            'candle_time': state['candle_time'],
            'cross_candle_time': state.get('cross_candle_time'),
            'flip_candle_open': state['bar_open'].isoformat(),
            'detected_at': datetime.now(timezone.utc).isoformat(),
            'source': self.data._get_symbol_source(symbol, volume_list,
                                                   marketcap_list),
        }

    def scan(self, interval: str | None = None) -> dict:
        """One pass over the universe. Returns
        {'signals', 'scanned', 'failed', 'no_cross', 'candidates'}.

        EXCLUDE_SYMBOLS is deliberately ignored here: it exists because a
        symbol's exchange lot minimum cannot fit the account's per-position
        notional, which is an execution constraint — this strategy executes
        nothing, and BTC's own cross is one of the most useful signals.
        """
        interval = interval or self.config.scan_timeframe
        volume_list = self.data.get_top_100_symbols()
        marketcap_list = self.data.get_top_100_by_market_cap()
        symbols = self.data.get_combined_symbols()
        if not symbols:
            logger.warning("EMA cross: empty universe — no scan this pass")
            return {'signals': [], 'scanned': 0, 'failed': 0, 'no_cross': 0,
                    'candidates': 0, 'interval': interval}

        fetch_limit = self.config.candle_fetch_limit
        min_bars = self.config.ema_cross_min_bars
        self._btc_bull = self._fetch_btc_regime(interval, fetch_limit)
        if self.btc_gate and self._btc_bull is False and self.direction == 'long':
            logger.info("EMA cross: BTC below its %d EMA — long gate closed, "
                        "pass recorded as empty", self.trend)
            return {'signals': [], 'scanned': 0, 'failed': 0, 'no_cross': 0,
                    'candidates': 0, 'interval': interval, 'regime': 'bear'}

        states = {}
        failed = 0
        with ThreadPoolExecutor(max_workers=max(1, self.config.fetch_workers)) as pool:
            futures = {
                pool.submit(self._prepare_symbol, symbol, interval,
                            fetch_limit, min_bars): symbol
                for symbol in symbols
            }
            for fut in as_completed(futures):
                symbol = futures[fut]
                try:
                    state = fut.result()
                except Exception as e:
                    logger.warning(f"EMA cross prepare failed for {symbol}: {e}")
                    state = None
                if state is None:
                    failed += 1
                    continue
                states[symbol] = state

        signals = []
        no_cross = 0
        for symbol, state in states.items():
            if not self._allowed(state['cross']):
                no_cross += 1
                continue
            if self._btc_bull is False and state['cross'] == 1:
                no_cross += 1
                continue
            if self._btc_bull is True and state['cross'] == -1:
                no_cross += 1
                continue
            signals.append(self._build_signal(symbol, state, interval,
                                              volume_list, marketcap_list))

        # Strongest separation first: when a regime flip crosses more symbols
        # than the cap, the weakest momentum crosses are the ones dropped.
        signals.sort(key=lambda s: abs(s['ema_gap_pct']), reverse=True)
        candidates = len(signals)
        cap = self.config.ema_cross_max_signals_per_scan
        if cap > 0 and candidates > cap:
            logger.info(
                "EMA cross: %d crosses, alert cap %d — dropping the %d "
                "weakest separations", candidates, cap, candidates - cap)
            signals = signals[:cap]

        if failed:
            logger.warning(
                "EMA cross: %d/%d symbols not evaluable (fetch/history) — "
                "results cover the successful subset",
                failed, len(symbols))

        return {'signals': signals, 'scanned': len(states), 'failed': failed,
                'no_cross': no_cross, 'candidates': candidates,
                'interval': interval}
