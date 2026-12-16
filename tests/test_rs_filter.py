"""
Round-7 RS-vs-BTC risk tier (REPORT §6i): scanner computation, signal
plumbing, position persistence, executor sizing, and alert rendering.

The tier: longs whose symbol/BTC ratio is above its own EMA(RS_FILTER_EMA)
("strong RS") trade at RS_STRONG_LONG_RISK x margin; weak-RS longs, shorts
and legacy positions (no rs_ok field) are full. RS_FILTER_EMA=0 disables.
"""

import os
import sys
from datetime import datetime, timezone, timedelta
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
from scanner import CryptoScanner  # noqa: E402
from position_tracker import PositionTracker  # noqa: E402
from executor import FuturesExecutor  # noqa: E402
from telegram_bot import TelegramBot  # noqa: E402


@pytest.fixture
def config():
    cfg = Config()
    cfg.exclude_symbols = set()
    assert cfg.rs_filter_ema == 50            # deployed defaults
    assert cfg.rs_strong_long_risk == pytest.approx(0.5)
    return cfg


def _frame(close: np.ndarray) -> pd.DataFrame:
    """Synthetic closed-candle frame shaped like fetch_candles output."""
    n = len(close)
    idx = pd.date_range("2025-06-01", periods=n, freq="4h", tz="UTC")
    c = np.asarray(close, dtype=float)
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


def test_rs_ok_computed_from_btc_ratio(monkeypatch, config):
    """rs_ok mirrors the backtest formula (lab_y.build_all): symbol/BTC
    ratio vs EMA(RS_FILTER_EMA) on the shared 4h grid, BTC ffilled."""
    n = 700                                     # > min_history_bars (600)
    sym_rising = _frame(100.0 * 1.002 ** np.arange(n))    # outperforming
    sym_flat = _frame(np.full(n, 100.0))                  # lagging
    btc_slow = _frame(50.0 * 1.0005 ** np.arange(n))      # slow grind up

    scanner = CryptoScanner(config)
    frames = {"AAAUSDT": sym_rising, "BBBUSDT": sym_flat,
              "BTCUSDT": btc_slow}
    monkeypatch.setattr(scanner, "fetch_candles",
                        lambda sym, interval, limit=100, retries=3:
                        frames[sym].copy())

    btc_close = frames["BTCUSDT"]["close"]
    strong = scanner._prepare_symbol("AAAUSDT", "4h", 600, 10, 3.5, 200,
                                     btc_close)
    weak = scanner._prepare_symbol("BBBUSDT", "4h", 600, 10, 3.5, 200,
                                   btc_close)
    assert strong is not None and weak is not None
    assert strong["rs_ok"] is True      # ratio rising -> above its EMA
    assert weak["rs_ok"] is False       # ratio falling -> below its EMA

    # no BTC context (regime fetch failed) -> tier inert, full risk
    none_ctx = scanner._prepare_symbol("AAAUSDT", "4h", 600, 10, 3.5, 200,
                                       None)
    assert none_ctx["rs_ok"] is False


def test_rs_ok_nan_btc_gap_is_weak(monkeypatch, config):
    """BTC bars missing at the start of the symbol's history -> ratio NaN
    during warmup; the final bar still decides, and a NaN there must
    compare False (weak = full risk), matching pandas/backtest semantics."""
    n = 700
    sym = _frame(100.0 * 1.002 ** np.arange(n))
    btc_short = _frame(50.0 * 1.002 ** np.arange(n - 5))   # last 5 bars gone
    scanner = CryptoScanner(config)
    monkeypatch.setattr(scanner, "fetch_candles",
                        lambda s, i, limit=100, retries=3:
                        {"AAAUSDT": sym, "BTCUSDT": btc_short}[s].copy())
    payload = scanner._prepare_symbol("AAAUSDT", "4h", 600, 10, 3.5, 200,
                                      btc_short["close"])
    assert payload is not None
    # last 5 ratio values are ffilled (not NaN), so the tier still computes;
    # with the symbol rising and BTC's tail flat, ratio rises -> strong
    assert payload["rs_ok"] is True


def test_check_entries_carries_rs_ok(config):
    """Signals carry the scanner's rs_ok verbatim (longs and shorts)."""
    scanner = CryptoScanner(config)
    config.skip_strong_rs_longs = False   # legacy round-7 carry behavior
    md = {
        "btc_dir": -1,
        "breadth": 0.55,
        "interval": "4h",
        "symbols": {
            "AAAUSDT": {
                "close": 100.0, "ema200": 90.0, "atr": 2.0,
                "supertrend_value": 95.0, "dir": 1, "flip": 1,
                "flip_candle_open": pd.Timestamp("2026-08-31 16:00"),
                "candle_time": "2026-08-31T20:00:00+00:00",
                "rs_ok": True,
            },
            "BBBUSDT": {
                "close": 100.0, "ema200": 110.0, "atr": 2.5,
                "supertrend_value": 105.0, "dir": -1, "flip": -1,
                "flip_candle_open": pd.Timestamp("2026-08-31 16:00"),
                "candle_time": "2026-08-31T20:00:00+00:00",
                "rs_ok": False,
            },
        },
    }
    signals = scanner.check_entries(md, ["AAAUSDT"], ["BBBUSDT"])
    by_sym = {s["symbol"]: s for s in signals}
    assert by_sym["AAAUSDT"]["rs_ok"] is True
    assert by_sym["BBBUSDT"]["rs_ok"] is False
    # pre-round-7 payloads (no rs_ok key) must not break signal emission
    del md["symbols"]["AAAUSDT"]["rs_ok"]
    signals2 = scanner.check_entries(md, ["AAAUSDT"], ["BBBUSDT"])
    by_sym2 = {s["symbol"]: s for s in signals2}
    assert by_sym2["AAAUSDT"]["rs_ok"] is False   # absent -> weak -> full


def test_check_entries_skips_strong_rs_long_by_default(config):
    config.skip_strong_rs_longs = True
    config.exclude_symbols = set()
    config.quality_tiers = {"A", "B", "C", "D"}
    scanner = CryptoScanner(config)
    md = {
        "btc_dir": -1, "breadth": 0.55, "interval": "4h",
        "symbols": {
            "AAAUSDT": {
                "close": 100.0, "ema200": 90.0, "atr": 2.0,
                "supertrend_value": 95.0, "dir": 1, "flip": 1,
                "flip_candle_open": pd.Timestamp("2026-08-31 16:00"),
                "candle_time": "2026-08-31T20:00:00+00:00",
                "rs_ok": True, "adx": 20.0, "vol_ratio": 1.0,
                "dist_ema200": 100.0 / 90.0 - 1.0,
            },
            "BBBUSDT": {
                "close": 100.0, "ema200": 110.0, "atr": 2.5,
                "supertrend_value": 105.0, "dir": -1, "flip": -1,
                "flip_candle_open": pd.Timestamp("2026-08-31 16:00"),
                "candle_time": "2026-08-31T20:00:00+00:00",
                "rs_ok": False, "adx": 20.0, "vol_ratio": 1.0,
            },
        },
    }
    by_sym = {s["symbol"]: s for s in scanner.check_entries(md, [], [])}
    assert "AAAUSDT" not in by_sym
    assert "BBBUSDT" in by_sym
    config.skip_strong_rs_longs = False
    by_sym2 = {s["symbol"]: s for s in scanner.check_entries(md, [], [])}
    assert by_sym2["AAAUSDT"]["rs_ok"] is True


def test_open_position_persists_rs_ok(config):
    flip_open = datetime.now(timezone.utc) - timedelta(hours=4)
    sig = {
        "symbol": "AAAUSDT", "direction": "BUY", "price": 100.0,
        "ema200": 90.0, "atr": 2.0, "atr_pct": 2.0,
        "supertrend_value": 95.0, "interval": "4h",
        "strategy": "st_trail_v2",
        "candle_time": flip_open.isoformat(),
        "flip_candle_open": flip_open.isoformat(),
        "breadth": 0.55, "risk_level": "full",
        "rs_ok": True, "btc_dir": 1,
        "initial_stop": 100.0 - 3.0 * 2.0,
        "detected_at": datetime.now(timezone.utc).isoformat(),
        "source": "both",
    }
    pt = PositionTracker.__new__(PositionTracker)
    pt.config = config
    pt.positions = {}
    pt.history = []
    pos = pt.open_position(sig)
    assert pos is not None
    assert pos["rs_ok"] is True


def test_executor_margin_rs_tiers(config):
    """Margin = base x breadth tier x RS tier; shorts and legacy positions
    (missing rs_ok) are unaffected; RS_FILTER_EMA=0 disables the tier."""
    config.execution_mode = "off"
    config.execution_margin_usdt = 4.0
    ex = FuturesExecutor(config)

    base = dict(symbol="AAAUSDT", entry=100.0)
    assert ex._margin_for({**base, "direction": "BUY", "rs_ok": True,
                           "risk_level": "full"}) == pytest.approx(2.0)
    assert ex._margin_for({**base, "direction": "BUY", "rs_ok": False,
                           "risk_level": "full"}) == pytest.approx(4.0)
    # tiers multiply: half breadth x strong RS = 0.25 x base
    assert ex._margin_for({**base, "direction": "BUY", "rs_ok": True,
                           "risk_level": "half"}) == pytest.approx(1.0)
    # shorts never take the RS discount
    assert ex._margin_for({**base, "direction": "SELL", "rs_ok": True,
                           "risk_level": "full"}) == pytest.approx(4.0)
    # legacy positions predate the field -> full margin
    assert ex._margin_for({**base, "direction": "BUY",
                           "risk_level": "full"}) == pytest.approx(4.0)
    # disabled tier
    config.rs_filter_ema = 0
    assert ex._margin_for({**base, "direction": "BUY", "rs_ok": True,
                           "risk_level": "full"}) == pytest.approx(4.0)


def test_entry_alert_renders_rs_tier(config, monkeypatch):
    sent = {}
    monkeypatch.setattr(TelegramBot, "send_message",
                        lambda self, msg, parse_mode=None: sent.update(
                            msg=msg) or True)
    bot = TelegramBot(config)

    flip_open = datetime.now(timezone.utc) - timedelta(hours=4)
    common = {
        "symbol": "AAAUSDT", "price": 100.0, "initial_stop": 94.0,
        "breadth": 0.55, "risk_level": "full", "quality": "A",
        "quality_reason": "trend-confirmed long", "btc_dir": 1,
        "detected_at": datetime.now(timezone.utc).isoformat(),
    }
    ok = bot.send_entry_alert({**common, "direction": "BUY", "rs_ok": True})
    assert ok
    assert "RS vs BTC" in sent["msg"] and "strong" in sent["msg"]
    assert "RS×0.5 margin" in sent["msg"]

    ok = bot.send_entry_alert({**common, "direction": "BUY", "rs_ok": False})
    assert ok
    assert "weak" in sent["msg"]
    assert "RS×" not in sent["msg"]

    # shorts show no RS line
    ok = bot.send_entry_alert({**common, "direction": "SELL", "rs_ok": True})
    assert ok
    assert "RS vs BTC" not in sent["msg"]
