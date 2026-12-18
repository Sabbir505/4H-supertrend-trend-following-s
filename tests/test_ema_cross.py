"""
4H EMA cross strategy (EMA 20/55): crossover detection on closed candles,
signal construction, per-scan ranking/cap, and strategy-scoped dedupe.

The scanner is signal-only — nothing here touches PositionTracker or the
executor — so the suite drives `evaluate_last_bar` with synthetic frames and
`EmaCrossScanner.scan` with a fake data source: no network, no Binance.
"""

import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

if not os.environ.get("TELEGRAM_BOT_TOKEN"):
    os.environ["TELEGRAM_BOT_TOKEN"] = "test-token"
if not os.environ.get("TELEGRAM_CHAT_ID"):
    os.environ["TELEGRAM_CHAT_ID"] = "test-chat-id"

from config import Config  # noqa: E402
from ema_cross import EmaCrossScanner, evaluate_last_bar  # noqa: E402
from signal_tracker import SignalTracker  # noqa: E402


def _frame(closes, start="2025-06-01", freq="4h") -> pd.DataFrame:
    """Synthetic closed-candle frame shaped like fetch_candles output."""
    n = len(closes)
    idx = pd.date_range(start, periods=n, freq=freq, tz="UTC")
    c = np.asarray(closes, dtype=float)
    out = pd.DataFrame({
        "open": c,
        "high": c * 1.01,
        "low": c * 0.99,
        "close": c,
        "volume": np.full(n, 1000.0),
    }, index=idx)
    out.index.name = "open_time"
    out["close_time"] = out.index + pd.Timedelta(hours=4) - \
        pd.Timedelta(milliseconds=1)
    return out


def _first_cross_index(closes, fast=20, slow=55, start=62, up_only=False):
    """Geometry helper: index of the first EMA fast/slow crossing in a
    synthetic series (used to truncate a frame ON its crossing bar)."""
    c = pd.Series(closes, dtype=float)
    d = (c.ewm(span=fast, adjust=False).mean()
         - c.ewm(span=slow, adjust=False).mean()).to_numpy()
    # start past the flat prefix, where the EMAs sit exactly on top of each
    # other and the first trend bar would otherwise look like a crossing
    for i in range(start, len(d)):
        if up_only:
            if d[i - 1] <= 0 < d[i]:
                return i
        elif d[i - 1] <= 0 < d[i] or d[i - 1] >= 0 > d[i]:
            return i
    return None


def _crossing(slope=0.45, up=True) -> list:
    """60 flat bars, a 100-bar trend, then a reversal that is truncated on
    its first EMA20/EMA55 crossing — so the LAST bar is the cross bar."""
    if up:
        base = [100.0] * 60 + [100 - 0.3 * i for i in range(100)]
        rev = [base[-1] + slope * i for i in range(1, 40)]
    else:
        base = [100.0] * 60 + [100 + 0.3 * i for i in range(100)]
        rev = [base[-1] - slope * i for i in range(1, 40)]
    closes = base + rev
    i = _first_cross_index(closes)
    assert i is not None, "synthetic series never crosses"
    return closes[:i + 1]


def _cross_above_trend(dip_len=4, dip_step=5.0, rally_step=5.0) -> list:
    """Pullback inside an uptrend, truncated ON the recross bar: price is
    still above its long EMAs, i.e. a long the v2 trend gate should allow."""
    closes = [100.0] * 60 + [100 + 0.2 * i for i in range(1, 121)]
    top = closes[-1]
    closes += [top - dip_step * i for i in range(1, dip_len + 1)]
    bot = closes[-1]
    closes += [bot + rally_step * i for i in range(1, 14)]
    i = _first_cross_index(closes, start=len(closes) - 15, up_only=True)
    assert i is not None, "no recross in the synthetic pullback"
    return closes[:i + 1]


def _steady(rising: bool) -> list:
    return [100 * (1.004 ** i) if rising else 100 * (0.996 ** i)
            for i in range(220)]


@pytest.fixture
def config():
    """Pipeline fixture: the v2 gates are switched OFF here so ~190-bar
    synthetic frames can exercise the plumbing; each gate has its own tests
    below, driven through `evaluate_last_bar` with the gate enabled."""
    cfg = Config()
    cfg.exclude_symbols = set()
    assert cfg.ema_cross_fast == 20 and cfg.ema_cross_slow == 55
    assert cfg.ema_cross_vol_mult == 1.2      # shipped defaults
    assert cfg.ema_cross_confirm_bars == 1
    assert cfg.ema_cross_direction == 'long'
    assert cfg.ema_cross_atr_max_pct == 5.0
    assert cfg.ema_cross_cross_ret_max == 0.15
    cfg.ema_cross_trend_ema = 0
    cfg.ema_cross_vol_mult = 0.0
    cfg.ema_cross_atr_max_pct = 0.0
    cfg.ema_cross_cross_ret_max = 0.0
    cfg.ema_cross_confirm_bars = 0
    cfg.ema_cross_direction = 'both'
    cfg.ema_cross_min_bars = 165
    return cfg


class FakeData:
    """Duck-typed stand-in for CryptoScanner: universe + kline fetch only."""

    def __init__(self, frames):
        self.frames = frames
        self.excluded_calls = []

    def get_top_100_symbols(self):
        return list(self.frames)

    def get_top_100_by_market_cap(self):
        return list(self.frames)[:1]

    def get_combined_symbols(self):
        return list(self.frames)

    def fetch_candles(self, symbol, interval, limit=600):
        frame = self.frames.get(symbol)
        return None if frame is None else frame.copy()

    def _get_symbol_source(self, symbol, volume_list, marketcap_list):
        return 'both'


# ─── Crossover detection ─────────────────────────────────────────────────────

def test_buy_cross_on_last_closed_bar():
    df = _frame(_crossing(up=True))
    state = evaluate_last_bar(df, 20, 55, 14)

    assert state is not None
    assert state['cross'] == 1
    assert state['ema_fast'] > state['ema_slow']
    assert state['ema_fast_prev'] <= state['ema_slow_prev']
    assert state['ema_gap_pct'] > 0
    assert state['atr'] > 0
    assert state['close'] == pytest.approx(df['close'].iloc[-1])
    # Dedup key is the cross candle's close time, not the detection time.
    assert state['candle_time'] == df['close_time'].iloc[-1].isoformat()


def test_sell_cross_on_last_closed_bar():
    df = _frame(_crossing(up=False))
    state = evaluate_last_bar(df, 20, 55, 14)

    assert state is not None
    assert state['cross'] == -1
    assert state['ema_fast'] < state['ema_slow']
    assert state['ema_gap_pct'] < 0


def test_steady_trends_do_not_cross():
    for rising in (True, False):
        state = evaluate_last_bar(_frame(_steady(rising)), 20, 55, 14)
        assert state is not None
        assert state['cross'] == 0


def test_short_history_returns_none():
    """Fewer bars than slow EMA + 2 → no state at all."""
    df = _frame(_crossing())[:40]
    assert evaluate_last_bar(df, 20, 55, 14) is None


def test_one_bar_frame_is_not_a_signal():
    """A cross needs a previous bar — a single-bar frame can't prove one."""
    assert evaluate_last_bar(_frame([100.0]), 20, 55, 14) is None


# ─── Scanner pipeline ────────────────────────────────────────────────────────

def test_scan_builds_signal_payload(config):
    scanner = EmaCrossScanner(config, FakeData({
        'AAAUSDT': _frame(_crossing(up=True)),
        'BBBUSDT': _frame(_steady(rising=True)),
    }))
    result = scanner.scan('4h')

    assert result['scanned'] == 2
    assert result['no_cross'] == 1
    assert result['failed'] == 0
    assert len(result['signals']) == 1

    sig = result['signals'][0]
    assert sig['symbol'] == 'AAAUSDT'
    assert sig['direction'] == 'BUY'
    assert sig['interval'] == '4h'
    assert sig['strategy'] == 'ema_cross_20_55_v2'
    # No confirmation bar in this fixture -> the cross IS the alerting bar.
    assert sig['cross_candle_time'] == sig['candle_time']
    assert sig['confirm_bars'] == 0
    assert sig['vol_ratio'] is None and sig['ema_trend'] is None
    assert sig['source'] == 'both'
    assert sig['ema_fast'] > sig['ema_slow']
    assert sig['atr_pct'] > 0
    # Advisory stop: max(EMA_CROSS_STOP_ATR_MULT x ATR, STOP_MIN_PCT of price), below
    # entry for a long.
    expected_dist = max(config.ema_cross_stop_atr_mult * sig['atr'],
                        config.ema_cross_stop_min_pct * sig['price'])
    assert sig['price'] - sig['initial_stop'] == pytest.approx(
        expected_dist, rel=1e-6)


def test_sell_signal_stop_sits_above_entry(config):
    scanner = EmaCrossScanner(config, FakeData({
        'AAAUSDT': _frame(_crossing(up=False)),
    }))
    (sig,) = scanner.scan('4h')['signals']

    assert sig['direction'] == 'SELL'
    assert sig['initial_stop'] > sig['price']


def test_scan_counts_unevaluable_symbols(config):
    scanner = EmaCrossScanner(config, FakeData({
        'AAAUSDT': _frame(_crossing(up=True)),
        'BBBUSDT': None,                      # fetch failed
        # 100 bars: enough for the indicators themselves, but below the
        # scanner's 3 x slow-EMA warmup window -> excluded, never a signal.
        'CCCUSDT': _frame(_crossing())[:100],
    }))
    result = scanner.scan('4h')

    assert result['scanned'] == 1
    assert result['failed'] == 2
    assert [s['symbol'] for s in result['signals']] == ['AAAUSDT']


def test_scan_caps_alerts_by_separation(config):
    config.ema_cross_max_signals_per_scan = 2
    frames = {
        f'S{i}USDT': _frame(_crossing(slope=slope))
        for i, slope in enumerate((0.30, 0.45, 0.60))
    }
    result = EmaCrossScanner(config, FakeData(frames)).scan('4h')

    assert result['candidates'] == 3
    assert len(result['signals']) == 2
    gaps = [abs(s['ema_gap_pct']) for s in result['signals']]
    assert gaps == sorted(gaps, reverse=True)


def test_empty_universe_is_a_no_op(config):
    result = EmaCrossScanner(config, FakeData({})).scan('4h')

    assert result['signals'] == []
    assert result['scanned'] == 0


# ─── v2 gates: confirmation, trend, volume, direction ──────────────────────

def _append_bar(df: pd.DataFrame, close: float, volume: float = 1000.0):
    """Extend a synthetic frame with one more closed candle."""
    idx = df.index[-1] + pd.Timedelta(hours=4)
    row = {
        'open': close, 'high': close * 1.01, 'low': close * 0.99,
        'close': close, 'volume': volume,
        'close_time': idx + pd.Timedelta(hours=4) - pd.Timedelta(milliseconds=1),
    }
    out = pd.concat([df, pd.DataFrame([row], index=[idx])])
    out.index.name = 'open_time'
    return out


def test_confirmation_bar_confirms_a_held_cross():
    """Cross on bar i-1, still above on bar i -> signal on bar i."""
    df = _frame(_crossing(up=True))
    df = _append_bar(df, close=float(df['close'].iloc[-1]) * 1.005)

    state = evaluate_last_bar(df, 20, 55, 14, confirm_bars=1)

    assert state['cross'] == 1
    assert state['ema_fast'] > state['ema_slow']
    # The alert keys off the confirming bar; the cross bar is kept alongside.
    assert state['candle_time'] == df['close_time'].iloc[-1].isoformat()
    assert state['cross_candle_time'] == df['close_time'].iloc[-2].isoformat()


def test_confirmation_bar_rejects_a_fakeout():
    """Cross on bar i-1, reversed back below on bar i -> no signal at all."""
    df = _frame(_crossing(up=True))
    df = _append_bar(df, close=float(df['close'].iloc[-1]) * 0.90)

    state = evaluate_last_bar(df, 20, 55, 14, confirm_bars=1)

    assert state['cross'] == 0


def test_same_bar_rule_fires_without_confirmation():
    """The bare rule still detects the cross on its own bar (confirm=0)."""
    state = evaluate_last_bar(_frame(_crossing(up=True)), 20, 55, 14,
                              confirm_bars=0)
    assert state['cross'] == 1


def test_trend_gate_blocks_a_long_below_the_trend_ema():
    """A cross that happens under the long EMA is the whipsaw the filter
    exists to remove."""
    df = _frame(_crossing(up=True))          # rally off a 100-bar decline
    bare = evaluate_last_bar(df, 20, 55, 14)
    state = evaluate_last_bar(df, 20, 55, 14, trend_period=150)

    assert bare['cross'] == 1                # the bare rule fires...
    assert state['ema_trend'] > state['close']
    assert state['cross'] == 0                # ...the trend gate removes it


def test_trend_gate_allows_a_long_above_the_trend_ema():
    df = _frame(_cross_above_trend())
    state = evaluate_last_bar(df, 20, 55, 14, trend_period=100)

    assert state['ema_trend'] < state['close']
    assert state['cross'] == 1


def test_trend_gate_blocks_a_short_above_the_trend_ema():
    """Shorts are the mirror image: price above the long EMA is a veto."""
    df = _frame(_crossing(up=False))
    bare = evaluate_last_bar(df, 20, 55, 14)
    state = evaluate_last_bar(df, 20, 55, 14, trend_period=150)

    # Downtrend recross from an uptrend: price is still above the slow trend.
    assert bare['cross'] == -1
    assert state['ema_trend'] < state['close']
    assert state['cross'] == 0


def test_volume_gate_blocks_a_quiet_cross():
    df = _frame(_crossing(up=True))          # every bar has volume 1000
    state = evaluate_last_bar(df, 20, 55, 14, vol_mult=1.2)

    assert state['vol_ratio'] == pytest.approx(1.0)
    assert state['cross'] == 0


def test_volume_gate_passes_on_a_participation_spike():
    df = _frame(_crossing(up=True))
    df.loc[df.index[-1], 'volume'] = 2000.0

    state = evaluate_last_bar(df, 20, 55, 14, vol_mult=1.2)

    assert state['vol_ratio'] > 1.2
    assert state['cross'] == 1


def test_atr_cap_blocks_a_high_volatility_cross():
    """Synthetic frame ATR is ~2% of price; a 1% cap vetoes, the shipped
    5% cap passes."""
    df = _frame(_crossing(up=True))
    blocked = evaluate_last_bar(df, 20, 55, 14, atr_max_pct=1.0)
    allowed = evaluate_last_bar(df, 20, 55, 14, atr_max_pct=5.0)

    assert blocked['cross'] == 0
    assert blocked['atr_pct'] > 1.0
    assert allowed['cross'] == 1


def test_cross_return_cap_blocks_a_blowoff_bar():
    """A cross whose own bar moved more than the cap is a blow-off, not a
    trend change; a normal crossing bar passes."""
    df = _frame(_crossing(up=True))
    blocked = evaluate_last_bar(df, 20, 55, 14, cross_ret_max=0.001)
    allowed = evaluate_last_bar(df, 20, 55, 14, cross_ret_max=0.15)

    assert blocked['cross'] == 0
    assert blocked['cross_ret'] > 0.001
    assert allowed['cross'] == 1


def test_scanner_wires_the_blowoff_gates(config):
    """The scanner must pass the configured caps into evaluate_last_bar."""
    config.ema_cross_atr_max_pct = 1.0
    result = EmaCrossScanner(
        config, FakeData({'AAAUSDT': _frame(_crossing(up=True))})).scan('4h')
    assert result['signals'] == []

    config.ema_cross_atr_max_pct = 5.0
    config.ema_cross_cross_ret_max = 0.15
    result = EmaCrossScanner(
        config, FakeData({'AAAUSDT': _frame(_crossing(up=True))})).scan('4h')
    assert len(result['signals']) == 1
    assert result['signals'][0]['cross_ret'] > 0


def test_direction_long_suppresses_sell_signals(config):
    config.ema_cross_direction = 'long'
    result = EmaCrossScanner(
        config, FakeData({'AAAUSDT': _frame(_crossing(up=False))})).scan('4h')

    assert result['signals'] == []
    assert result['scanned'] == 1


def test_direction_short_suppresses_buy_signals(config):
    config.ema_cross_direction = 'short'
    result = EmaCrossScanner(
        config, FakeData({'AAAUSDT': _frame(_crossing(up=True))})).scan('4h')

    assert result['signals'] == []


# ─── Dedupe: two strategies, one candle ─────────────────────────────────────

def _bare_tracker(config, signals):
    """SignalTracker without touching signals.json on disk."""
    tracker = SignalTracker.__new__(SignalTracker)
    tracker.config = config
    tracker.signals = signals
    return tracker


def _candle_signal(strategy, detected_at='2026-10-27T04:05:00+00:00'):
    return {
        'symbol': 'AAAUSDT',
        'direction': 'BUY',
        'interval': '4h',
        'strategy': strategy,
        'candle_time': '2026-10-27T03:59:59.999000+00:00',
        'detected_at': detected_at,
        'alerted': True,
    }


def test_same_candle_alerts_once_per_strategy(config):
    existing = [_candle_signal('st_trail_v2')]
    tracker = _bare_tracker(config, existing)

    # Same symbol, direction and candle — different strategy: not a dup.
    assert tracker._is_duplicate(_candle_signal('ema_cross_20_55')) is False
    # Same strategy: suppressed.
    assert tracker._is_duplicate(_candle_signal('st_trail_v2')) is True


def test_legacy_rows_without_strategy_count_as_supertrend(config):
    legacy = [{'symbol': 'AAAUSDT', 'direction': 'BUY', 'alerted': True,
               'interval': '4h',
               'candle_time': '2026-10-27T03:59:59.999000+00:00',
               'detected_at': '2026-10-27T04:05:00+00:00'}]
    tracker = _bare_tracker(config, legacy)

    assert tracker._strategy(legacy[0]) == 'st_trail_v2'
    assert tracker._is_duplicate(_candle_signal('st_trail_v2')) is True
    assert tracker._is_duplicate(_candle_signal('ema_cross_20_55')) is False
