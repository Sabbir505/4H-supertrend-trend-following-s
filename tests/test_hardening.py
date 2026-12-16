"""Regression tests for the hardening pass.

Covers: Supertrend clamp/seed parity, config sanitisation, CoinGecko failure
cooldown, candle retry/caching, disaster-stop replay + entry anchoring,
params-snapshot exit evaluation, archive/main signal merge, empty income
history and signed futures time sync / IP-ban guard.
"""

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


# ─── Supertrend clamp + seed parity ────────────────────────────────────────

def test_supertrend_band_clamp_and_seed_match_backtest_on_gaps():
    sys.path.insert(0, str(ROOT / "backtest"))
    import indicators as bt
    from scanner import CryptoScanner

    closes = np.array([100.0, 200.0, 50.0, 150.0, 80.0, 82.0])
    df = pd.DataFrame({
        "open": closes, "high": closes + 1, "low": closes - 1,
        "close": closes, "volume": np.ones(len(closes)),
    })
    out = CryptoScanner.compute_supertrend(df.copy(), 2, 1.0)
    st, dirv = bt.supertrend(df, 2, 1.0)
    assert np.allclose(out["supertrend"].to_numpy(float),
                       st.to_numpy(float), equal_nan=True)
    assert np.allclose(out["supertrend_dir"].to_numpy(float),
                       dirv.to_numpy(float), equal_nan=True)
    # A bullish state sits on the lower band (<= close); bearish on upper.
    bullish = out["supertrend_dir"] == 1
    assert (out.loc[bullish, "supertrend"] <= out.loc[bullish, "close"]).all()
    assert (out.loc[~bullish, "supertrend"] >= out.loc[~bullish, "close"]).all()


# ─── Config sanitisation ───────────────────────────────────────────────────

def test_config_sanitizes_bad_env(monkeypatch):
    from config import Config

    monkeypatch.setenv("TRAIL_ATR_PERIOD", "0")
    monkeypatch.setenv("ATR_MIN_PCT", "5")
    monkeypatch.setenv("ATR_MAX_PCT", "1")
    monkeypatch.setenv("CANDLE_FETCH_LIMIT", "5000")
    monkeypatch.setenv("MIN_HISTORY_BARS", "9999")
    monkeypatch.setenv("RS_STRONG_LONG_RISK", "0")
    monkeypatch.setenv("EXECUTION_MARGIN_USDT", "-1")
    monkeypatch.setenv("EMA_CROSS_FAST", "60")
    monkeypatch.setenv("EMA_CROSS_SLOW", "55")
    monkeypatch.setenv("DISASTER_STOP_CAP", "0")
    monkeypatch.setenv("BREADTH_GATE", "2")
    monkeypatch.setenv("FETCH_WORKERS", "0")
    monkeypatch.setenv("TIME_STOP_LONG_BARS", "0")
    monkeypatch.setenv("SHORT_ADX_MAX", "999")
    monkeypatch.setenv("SHORT_ATR_MIN_PCT", "-1")
    monkeypatch.setenv("LONG_MIN_RANGE_ATR", "-1")
    monkeypatch.setenv("SHORT_MIN_RET20", "-2")
    monkeypatch.setenv("EXECUTION_SIZING", "bogus")
    monkeypatch.setenv("RISK_PCT_FULL", "0")
    monkeypatch.setenv("RISK_PCT_HALF", "9")
    monkeypatch.setenv("EXECUTION_EQUITY_OVERRIDE", "-5")

    c = Config()
    assert c.trail_atr_period == 14
    assert c.atr_min_pct < c.atr_max_pct
    assert 100 <= c.candle_fetch_limit <= 999
    assert c.min_history_bars == c.candle_fetch_limit
    assert c.rs_strong_long_risk == pytest.approx(0.5)
    assert c.execution_margin_usdt > 0
    assert c.execution_sizing == "fixed"       # invalid value -> fixed fallback
    assert c.risk_pct_full == pytest.approx(0.005)
    assert c.risk_pct_half == pytest.approx(0.0025)
    assert c.execution_equity_override == pytest.approx(0.0)
    assert (c.ema_cross_fast, c.ema_cross_slow) == (20, 55)
    assert c.disaster_stop_cap == pytest.approx(0.10)
    assert c.breadth_gate == pytest.approx(0.0)
    assert c.fetch_workers == 8
    # Round-8 deployed defaults
    assert c.time_stop_bars == 60
    assert c.trail_atr_mult == pytest.approx(2.75)
    assert c.trail_start_r == pytest.approx(0.5)
    assert c.btc_rsi_long_min == pytest.approx(70.0)
    assert c.long_max_ema_dist == pytest.approx(0.15)
    assert c.short_btc_ret60_max == pytest.approx(0.02)
    # Round-9 deployed defaults
    assert c.skip_strong_rs_longs is True
    assert c.short_adx_max == pytest.approx(30.0)
    assert c.short_atr_min_pct == pytest.approx(2.2)
    assert c.time_stop_long_bars == 144
    assert c.long_min_range_atr == pytest.approx(0.8)
    assert c.short_min_ret20 == pytest.approx(-0.12)


# ─── Scanner: CoinGecko cooldown, candle retry + cache ─────────────────────

class _Resp:
    def __init__(self, status=200, payload=None, text="", headers=None):
        self.status_code = status
        self._payload = payload
        self.text = text
        self.headers = headers or {}

    def json(self):
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


def test_coingecko_failure_backs_off_and_keeps_stale_cache(monkeypatch):
    from config import Config
    from scanner import CryptoScanner

    s = CryptoScanner(Config())
    s._futures_symbols = {}          # fail-open: every USDT pair is valid
    s._marketcap_cache = ["OLDUSDT"]
    s._marketcap_cache_time = 0      # expired but still a usable stale list
    monkeypatch.setattr(s, "_fetch_24h_tickers",
                        lambda: [{"symbol": "AAAUSDT"}])
    monkeypatch.setattr("scanner.time.sleep", lambda _: None)
    calls = []

    def fake_get(url, params=None, timeout=None):
        assert "coingecko" in url
        calls.append(params.get("page"))
        return _Resp(429, text="rate limited")

    s._session.get = fake_get
    assert s.get_top_100_by_market_cap() == ["OLDUSDT"]
    assert len(calls) == 3, "one page retried up to 3 attempts"
    # Within the 5-minute failure cooldown the stale cache is returned
    # without touching CoinGecko again.
    assert s.get_top_100_by_market_cap() == ["OLDUSDT"]
    assert len(calls) == 3


def test_fetch_candles_retries_5xx_and_caches_closed_frames(monkeypatch):
    from config import Config
    from scanner import CryptoScanner

    s = CryptoScanner(Config())
    now_ms = 1_700_000_000_000
    step = 4 * 3600 * 1000
    monkeypatch.setattr(s, "_binance_now_ms", lambda: now_ms)
    monkeypatch.setattr("scanner.time.sleep", lambda _: None)
    # Two closed bars + the live bar (close_time in the future).
    rows = [
        [now_ms - 2 * step, "100", "101", "99", "100.5", "10",
         now_ms - step - 1, "0", 0, "0", "0", "0"],
        [now_ms - step, "100.5", "102", "100", "101", "10",
         now_ms - 1, "0", 0, "0", "0", "0"],
        [now_ms, "101", "103", "100.5", "102", "5",
         now_ms + step - 1, "0", 0, "0", "0", "0"],
    ]
    calls = {"n": 0}

    def fake_get(url, params=None, timeout=None):
        assert url.endswith("/api/v3/klines")
        calls["n"] += 1
        if calls["n"] <= 2:
            return _Resp(503, text="upstream down")
        return _Resp(200, rows)

    s._session.get = fake_get
    df = s.fetch_candles("AAAUSDT", "4h", limit=2)
    assert df is not None and len(df) == 2, "live candle dropped, retries succeeded"
    assert calls["n"] == 3
    # Second call within the TTL reuses the cached closed frame.
    df2 = s.fetch_candles("AAAUSDT", "4h", limit=2)
    assert len(df2) == 2
    assert calls["n"] == 3
    # Callers get a copy — mutating it cannot poison the cache.
    df2.iloc[0, df2.columns.get_loc("close")] = -1.0
    assert s.fetch_candles("AAAUSDT", "4h", limit=2)["close"].iloc[0] != -1.0


def test_candle_cache_expires_at_next_close_not_flat_ttl(monkeypatch):
    """A startup scan just before a 4H close must not keep serving the old
    candle at the scheduled :05 scan (cache expiry is capped at the boundary)."""
    import scanner as scanner_mod
    from config import Config
    from scanner import CryptoScanner

    s = CryptoScanner(Config())
    step = 4 * 3600 * 1000
    t0 = 1_700_000_000_000
    clock = {"now": 1000.0, "ms": t0 + 2 * step - 60_000}  # 60s before close
    monkeypatch.setattr(scanner_mod.time, "time", lambda: clock["now"])
    monkeypatch.setattr(s, "_binance_now_ms", lambda: clock["ms"])
    monkeypatch.setattr("scanner.time.sleep", lambda _: None)

    def rows_for_closed(open_ms, close_px):
        return [
            [open_ms, "100", "101", "99", str(close_px), "10",
             open_ms + step - 1, "0", 0, "0", "0", "0"],
            [open_ms + step, "100", "101", "99", "100", "5",
             open_ms + 2 * step - 1, "0", 0, "0", "0", "0"],
        ]

    calls = {"n": 0}

    def fake_get(url, params=None, timeout=None):
        calls["n"] += 1
        if calls["n"] == 1:
            return _Resp(200, rows_for_closed(t0, 100))
        return _Resp(200, rows_for_closed(t0 + step, 200))

    s._session.get = fake_get
    first = s.fetch_candles("AAAUSDT", "4h", limit=1)
    assert first["close"].iloc[-1] == 100.0
    assert calls["n"] == 1

    # 70s later (past the boundary): the new candle must be fetched.
    clock["now"] += 70
    clock["ms"] += 130_000
    second = s.fetch_candles("AAAUSDT", "4h", limit=1)
    assert calls["n"] == 2, "boundary expiry must force a fresh fetch"
    assert second["close"].iloc[-1] == 200.0


# ─── PositionTracker: disaster stop, anchoring, params snapshot ────────────

def _bare_tracker(config):
    from position_tracker import PositionTracker
    pt = PositionTracker.__new__(PositionTracker)
    pt.config = config
    pt.positions = {}
    pt.history = []
    pt._save = staticmethod(lambda *a, **k: None)
    return pt


def _pos(entry=100.0, atr=2.0, **extra):
    base = {
        "symbol": "XUSDT", "direction": "BUY", "entry": entry,
        "atr_entry": atr, "entry_bar_open": "2026-08-01T00:00:00",
        "entry_time": "2026-08-01T00:00:00+00:00", "interval": "4h",
        "initial_stop": entry - max(3 * atr, 0.02 * entry),
        "trail_stop": entry - max(3 * atr, 0.02 * entry),
        "entry_anchored": True,
        "params": {
            "initial_stop_atr_mult": 3.0, "trail_atr_mult": 3.5,
            "trail_atr_mode": "rolling", "trail_atr_period": 14,
            "time_stop_bars": 42, "stop_trigger_mode": "close",
            "disaster_stop_mult": 6.0, "disaster_stop_cap": 0.12,
        },
    }
    base.update(extra)
    return base


def _bars(rows, start="2026-08-01"):
    idx = pd.date_range(start, periods=len(rows), freq="4h")
    df = pd.DataFrame(rows, columns=["open", "high", "low", "close"],
                      index=idx)
    df["volume"] = 1.0
    df["close_time"] = idx + pd.Timedelta(hours=4) - pd.Timedelta(milliseconds=1)
    df["supertrend_dir"] = 1
    return df


def test_tracker_disaster_wick_exits_at_disaster_and_gap_fills_open():
    from config import Config
    pt = _bare_tracker(Config())
    pos = _pos(disaster_stop=88.0)
    df = _bars([
        (100.0, 102.0, 99.0, 100.5),
        (100.0, 102.0, 85.0, 101.0),   # wick below 88, close recovers
    ])
    trade = pt._evaluate_position(pos, df)
    assert trade is not None
    assert trade["exit_reason"] == "stop"
    assert trade["exit"] == pytest.approx(88.0)

    pos = _pos(disaster_stop=88.0)
    df = _bars([
        (100.0, 102.0, 99.0, 100.5),
        (80.0, 82.0, 75.0, 79.0),      # gaps through the disaster stop
    ])
    trade = pt._evaluate_position(pos, df)
    assert trade["exit"] == pytest.approx(80.0), "gap fill at the bar open"


def test_tracker_reanchors_disaster_stop_to_entry_bar_open():
    from config import Config
    pt = _bare_tracker(Config())
    pos = _pos(
        entry=65000.0, atr=1500.0, entry_anchored=False,
        disaster_stop=57200.0,   # computed from the 65000 signal close
        entry_bar_open="2026-08-01T00:00:00",
        initial_stop=65000.0 - 4500.0, trail_stop=65000.0 - 4500.0,
    )
    df = _bars([(60000.0, 61000.0, 59500.0, 60500.0)])
    assert pt._evaluate_position(pos, df) is None
    assert pos["entry"] == pytest.approx(60000.0)
    assert pos["initial_stop"] == pytest.approx(55500.0)
    # 60000 - min(6*1500, 0.12*60000=7200) = 52800, not the stale 57200.
    assert pos["disaster_stop"] == pytest.approx(52800.0)


def test_tracker_uses_params_snapshot_not_current_config():
    from config import Config
    cfg = Config()
    cfg.trail_atr_mult = 5.0          # would ratchet far less
    cfg.time_stop_bars = 1            # would exit immediately
    cfg.trail_atr_mode = "rolling"
    cfg.stop_trigger_mode = "wick"
    pt = _bare_tracker(cfg)
    pos = _pos(disaster_stop=None)
    pos["params"].update({
        "trail_atr_mult": 1.0, "trail_atr_mode": "frozen",
        "disaster_stop_mult": 0, "time_stop_bars": 10,
        "stop_trigger_mode": "close",
    })
    df = _bars([
        (100.0, 101.0, 99.0, 100.5),
        (100.5, 111.0, 100.0, 110.0),
    ])
    assert pt._evaluate_position(pos, df) is None
    # stop = 94 -> max(94, 100.5-1*2=98.5) -> max(98.5, 110-1*2=108)
    assert pos["trail_stop"] == pytest.approx(108.0)


def test_weekly_digest_handles_naive_times_and_zero_net_r():
    """Real trade exit_time values are naive UTC; comparing them to an aware
    cutoff used to raise TypeError every Monday. Also, net_r == 0.0 must not
    fall back to gross_r (a scratched trade is 0R, not its gross move)."""
    from config import Config
    from telegram_bot import TelegramBot

    bot = TelegramBot(Config())
    sent = []
    bot.send_message = lambda text, **kw: sent.append(text) or True
    now_naive = datetime.now(timezone.utc).replace(tzinfo=None)
    trades = [
        {"exit_time": now_naive.isoformat(), "net_r": 0.0, "gross_r": 5.0,
         "symbol": "A", "direction": "BUY", "exit_reason": "stop"},
        {"exit_time": now_naive.isoformat(), "net_r": 1.0, "gross_r": 1.0,
         "symbol": "B", "direction": "BUY", "exit_reason": "time"},
    ]
    assert bot.send_weekly_digest(trades) is True
    msg = sent[0]
    assert "Avg: <b>+0.50R</b>" in msg
    assert "Last 7 days" in msg and "50%" in msg


def test_tracker_trail_start_r_delays_ratchet_until_half_r():
    from config import Config
    cfg = Config()
    cfg.trail_atr_mult = 2.75
    cfg.trail_start_r = 0.5
    cfg.time_stop_bars = 60
    pt = _bare_tracker(cfg)
    pos = _pos(disaster_stop=None)
    pos["params"].update({
        "trail_atr_mult": 2.75, "trail_start_r": 0.5,
        "time_stop_bars": 60, "disaster_stop_mult": 0.0,
    })
    # entry 100, ATR 2 -> 1R = 6, +0.5R trigger = close >= 103
    df = _bars([
        (100.0, 102.0, 99.0, 101.0),
        (101.0, 103.0, 100.0, 102.5),
    ])
    assert pt._evaluate_position(pos, df) is None
    assert pos["trail_active"] is False
    assert pos["trail_stop"] == pytest.approx(94.0), \
        "trail must not tighten before +0.5R"
    pos2 = _pos(disaster_stop=None)
    pos2["params"].update({
        "trail_atr_mult": 2.75, "trail_start_r": 0.5,
        "time_stop_bars": 60, "disaster_stop_mult": 0.0,
    })
    df2 = _bars([
        (100.0, 102.0, 99.0, 101.0),
        (101.0, 103.0, 100.0, 102.5),
        (102.5, 105.0, 102.0, 104.0),
    ])
    assert pt._evaluate_position(pos2, df2) is None
    assert pos2["trail_active"] is True
    assert pos2["trail_stop"] > 94.0


def _round8_md(symbol, direction, close=100.0, ema200=90.0,
               breadth=0.55, btc_dir=1, btc_rsi=75.0, btc_ret60=0.10,
               vol_ratio=1.5):
    flip = 1 if direction == "BUY" else -1
    return {
        "btc_dir": btc_dir, "btc_ok": True, "breadth": breadth,
        "btc_rsi": btc_rsi, "btc_ret60": btc_ret60, "interval": "4h",
        "symbols": {symbol: {
            "close": close, "ema200": ema200, "atr": 2.5,
            "supertrend_value": 95.0, "dir": flip, "flip": flip,
            "flip_candle_open": pd.Timestamp("2026-08-31 16:00"),
            "candle_time": "2026-08-31T20:00:00+00:00",
            "dist_ema200": close / ema200 - 1.0,
            "vol_ratio": vol_ratio,
            "adx": 20.0,
        }},
    }


def test_scanner_round8_entry_gates():
    from config import Config
    from scanner import CryptoScanner

    cfg = Config()
    cfg.exclude_symbols = set()
    cfg.quality_tiers = {"A", "B", "C", "D"}
    cfg.breadth_gate = 0.0
    cfg.btc_rsi_long_min = 70.0
    cfg.long_max_ema_dist = 0.15
    cfg.short_btc_ret60_max = 0.02
    sc = CryptoScanner(cfg)

    # Long passes with BTC RSI 75 and +11% above EMA200.
    out = sc.check_entries(_round8_md("AAAUSDT", "BUY"), [], [])
    assert len(out) == 1
    assert out[0]["vol_ratio"] == pytest.approx(1.5)
    assert out[0]["dist_ema200"] == pytest.approx(100.0 / 90.0 - 1.0, abs=1e-5)
    # BTC momentum gate
    assert sc.check_entries(_round8_md("AAAUSDT", "BUY", btc_rsi=69.0), [], []) == []
    # Extension gate (+11% ok, +25% blocked)
    assert sc.check_entries(_round8_md("AAAUSDT", "BUY", ema200=80.0), [], []) == []
    # Short passes in a breadth collapse even without the old 0.15 floor
    short_md = _round8_md("BBBUSDT", "SELL", ema200=110.0, breadth=0.05,
                          btc_dir=-1, btc_ret60=-0.05)
    out = sc.check_entries(short_md, [], [])
    assert len(out) == 1 and out[0]["direction"] == "SELL"
    # Short blocked when BTC 10-day return is above the threshold
    short_md["btc_ret60"] = 0.03
    assert sc.check_entries(short_md, [], []) == []


def test_scanner_round9_entry_filters_and_adx_parity():
    from config import Config
    from scanner import CryptoScanner

    cfg = Config()
    cfg.exclude_symbols = set()
    cfg.quality_tiers = {"A", "B", "C", "D"}
    cfg.breadth_gate = 0.0
    cfg.skip_strong_rs_longs = True
    cfg.short_adx_max = 30.0
    cfg.short_atr_min_pct = 1.5
    sc = CryptoScanner(cfg)

    short_md = _round8_md("BBBUSDT", "SELL", ema200=110.0, breadth=0.20,
                          btc_dir=-1, btc_ret60=-0.05)
    # baseline short passes with adx 20 / atr 2%
    assert len(sc.check_entries(short_md, [], [])) == 1
    # exhausted trend blocked
    short_md["symbols"]["BBBUSDT"]["adx"] = 35.0
    assert sc.check_entries(short_md, [], []) == []
    # present-but-NaN ADX blocks (partial data safety)
    short_md["symbols"]["BBBUSDT"]["adx"] = float("nan")
    assert sc.check_entries(short_md, [], []) == []
    short_md["symbols"]["BBBUSDT"]["adx"] = 20.0
    # low-volatility short blocked
    short_md["symbols"]["BBBUSDT"]["atr"] = 1.0   # 1% of 100 < 1.5%
    assert sc.check_entries(short_md, [], []) == []
    short_md["symbols"]["BBBUSDT"]["atr"] = 2.0
    # legacy payload without ADX stays compatible
    del short_md["symbols"]["BBBUSDT"]["adx"]
    assert len(sc.check_entries(short_md, [], [])) == 1

    # strong-RS longs skipped by default; weak-RS longs pass
    long_md = _round8_md("AAAUSDT", "BUY")
    long_md["symbols"]["AAAUSDT"]["rs_ok"] = True
    assert sc.check_entries(long_md, [], []) == []
    long_md["symbols"]["AAAUSDT"]["rs_ok"] = False
    out = sc.check_entries(long_md, [], [])
    assert len(out) == 1 and out[0]["rs_ok"] is False
    # disabling the skip restores strong-RS longs (legacy round-7 behavior)
    cfg.skip_strong_rs_longs = False
    long_md["symbols"]["AAAUSDT"]["rs_ok"] = True
    assert len(sc.check_entries(long_md, [], [])) == 1

    # ADX helper matches the backtest indicator exactly on a real frame
    bt_path = str(ROOT / "backtest")
    if bt_path not in sys.path:
        sys.path.insert(0, bt_path)
    import indicators as bt_ind
    rng = np.random.default_rng(7)
    close = 100 + np.cumsum(rng.normal(0, 1.2, 120))
    frame = pd.DataFrame({
        "open": np.r_[100.0, close[:-1]],
        "high": close + np.abs(rng.normal(0, 1.0, 120)),
        "low": close - np.abs(rng.normal(0, 1.0, 120)),
        "close": close,
        "volume": np.ones(120),
    })
    a = CryptoScanner.compute_adx(frame, 14).to_numpy(float)
    b = bt_ind.adx(frame, 14).to_numpy(float)
    assert np.allclose(a, b, equal_nan=True)


def test_scanner_round10_entry_filters_and_prepare_features(monkeypatch):
    from config import Config
    from scanner import CryptoScanner

    cfg = Config()
    cfg.exclude_symbols = set()
    cfg.quality_tiers = {"A", "B", "C", "D"}
    cfg.breadth_gate = 0.0
    cfg.skip_strong_rs_longs = True
    cfg.short_atr_min_pct = 2.2
    cfg.long_min_range_atr = 0.8
    cfg.short_min_ret20 = -0.12
    sc = CryptoScanner(cfg)

    long_md = _round8_md("AAAUSDT", "BUY")
    long_md["symbols"]["AAAUSDT"]["range_atr"] = 0.5
    assert sc.check_entries(long_md, [], []) == []
    long_md["symbols"]["AAAUSDT"]["range_atr"] = 1.2
    assert len(sc.check_entries(long_md, [], [])) == 1
    long_md["symbols"]["AAAUSDT"]["range_atr"] = float("nan")
    assert sc.check_entries(long_md, [], []) == []
    del long_md["symbols"]["AAAUSDT"]["range_atr"]
    assert len(sc.check_entries(long_md, [], [])) == 1  # legacy payload inert

    short_md = _round8_md("BBBUSDT", "SELL", ema200=110.0, breadth=0.20,
                          btc_dir=-1, btc_ret60=-0.05)
    short_md["symbols"]["BBBUSDT"]["ret20"] = -0.20
    assert sc.check_entries(short_md, [], []) == []
    short_md["symbols"]["BBBUSDT"]["ret20"] = -0.05
    assert len(sc.check_entries(short_md, [], [])) == 1
    short_md["symbols"]["BBBUSDT"]["ret20"] = float("nan")
    assert sc.check_entries(short_md, [], []) == []
    del short_md["symbols"]["BBBUSDT"]["ret20"]
    assert len(sc.check_entries(short_md, [], [])) == 1  # legacy payload inert
    # atr 2.0% is below the round-10 2.2% short floor
    short_md["symbols"]["BBBUSDT"]["atr"] = 2.0
    assert sc.check_entries(short_md, [], []) == []

    # _prepare_symbol fills range_atr and ret20 from the last closed candle
    rng = np.random.default_rng(11)
    n = 700
    close = 100 + np.cumsum(rng.normal(0, 0.5, n))
    open_ = np.r_[100.0, close[:-1]]
    frame = pd.DataFrame({
        "open": open_, "close": close,
        "high": np.maximum(open_, close) + 0.4,
        "low": np.minimum(open_, close) - 0.4,
        "volume": 1000.0,
    }, index=pd.date_range("2025-06-01", periods=n, freq="4h", tz="UTC"))
    frame["close_time"] = frame.index + pd.Timedelta(hours=4) - pd.Timedelta(milliseconds=1)
    sc2 = CryptoScanner(cfg)
    monkeypatch.setattr(sc2, "fetch_candles", lambda *a, **k: frame.copy())
    payload = sc2._prepare_symbol("AAAUSDT", "4h", 600, 10, 3.5, 200, None)
    assert payload is not None
    assert payload["range_atr"] == pytest.approx(
        (frame["high"].iloc[-1] - frame["low"].iloc[-1]) / payload["atr"])
    assert payload["ret20"] == pytest.approx(
        frame["close"].iloc[-1] / frame["close"].iloc[-21] - 1.0)


def test_round10_deployed_research_parity():
    """lab_z defaults must match the round-10 live config constants."""
    sys.path.insert(0, str(ROOT / "backtest"))
    import lab_z
    from config import Config

    cfg = Config()
    assert cfg.breadth_gate == pytest.approx(0.0)
    assert cfg.skip_strong_rs_longs is True
    assert cfg.short_adx_max == pytest.approx(30.0)
    assert cfg.short_atr_min_pct == pytest.approx(2.2)
    assert cfg.long_min_range_atr == pytest.approx(0.8)
    assert cfg.short_min_ret20 == pytest.approx(-0.12)
    assert cfg.disaster_stop_cap == pytest.approx(0.10)
    assert cfg.execution_sizing == "risk"
    assert cfg.risk_pct_full == pytest.approx(0.005)
    assert cfg.risk_pct_half == pytest.approx(0.0025)
    assert cfg.time_stop_bars == 60
    assert cfg.time_stop_long_bars == 144
    assert (cfg.btc_rsi_long_min, cfg.long_max_ema_dist,
            cfg.short_btc_ret60_max) == (70.0, 0.15, 0.02)
    assert cfg.trail_atr_mult == pytest.approx(2.75)
    assert cfg.trail_start_r == pytest.approx(0.5)
    assert lab_z.DEFAULT_EXIT["time_stop"] == cfg.time_stop_bars
    assert lab_z.DEFAULT_EXIT["direction_exits"]["LONG"]["time_stop"] == \
        cfg.time_stop_long_bars
    assert lab_z.DEFAULT_EXIT["direction_exits"]["SHORT"]["time_stop"] == \
        cfg.time_stop_bars
    assert lab_z.DEFAULT_EXIT["disaster_cap"] == pytest.approx(
        cfg.disaster_stop_cap)
    assert lab_z.DEFAULT_EXIT["trail_mult"] == cfg.trail_atr_mult
    assert lab_z.DEFAULT_EXIT["trail_start_r"] == cfg.trail_start_r
    assert lab_z.LONG_BTC_RSI_MIN == cfg.btc_rsi_long_min
    assert lab_z.LONG_MAX_EMA_DIST == cfg.long_max_ema_dist
    assert lab_z.SHORT_BTC_RET60_MAX == cfg.short_btc_ret60_max
    assert lab_z.SKIP_STRONG_RS_LONGS == cfg.skip_strong_rs_longs
    assert lab_z.SHORT_ADX_MAX == cfg.short_adx_max
    assert lab_z.SHORT_ATR_MIN_PCT == cfg.short_atr_min_pct
    assert lab_z.LONG_MIN_RANGE_ATR == cfg.long_min_range_atr
    assert lab_z.SHORT_MIN_RET20 == cfg.short_min_ret20


# ─── API: signals merge, empty costs, futures auth guards ──────────────────

def test_load_signals_merges_archive_and_main_without_duplicates(
        tmp_path, monkeypatch):
    import api_server as api

    data_dir = tmp_path / "signals"
    week = data_dir / "2026" / "10"
    week.mkdir(parents=True)
    old_a = {"id": "A", "detected_at": "2026-10-01T00:00:00+00:00"}
    old_b = {"id": "B", "detected_at": "2026-10-02T00:00:00+00:00",
             "alerted": False}
    week.joinpath("week_40.json").write_text(
        json.dumps([old_a, old_b]), encoding="utf-8")
    new_b = {"id": "B", "detected_at": "2026-10-02T00:00:00+00:00",
             "alerted": True}
    new_c = {"id": "C", "detected_at": "2026-10-03T00:00:00+00:00"}
    main_file = tmp_path / "signals.json"
    main_file.write_text(json.dumps([new_b, new_c]), encoding="utf-8")
    monkeypatch.setattr(api, "DATA_DIR", data_dir)
    monkeypatch.setattr(api, "SIGNALS_FILE", main_file)
    api._json_cache.clear()

    merged = api.load_signals()
    by_id = {s["id"]: s for s in merged}
    assert set(by_id) == {"A", "B", "C"}
    assert len(merged) == 3, "same id must not appear twice"
    assert by_id["B"]["alerted"] is True, "signals.json snapshot wins"


def test_fees_empty_history_returns_zeros(monkeypatch):
    import api_server as api

    monkeypatch.setattr(api, "_fees_cache",
                        {"expires": 0.0, "data": None, "refreshing": False})
    monkeypatch.setattr(api, "_page_income", lambda **kw: [])
    data = api._fetch_fees_funding()
    assert data is not None
    assert data["records"] == 0
    assert data["lifetime_usd"] == 0
    assert data["oldest"] is None


def test_signed_futures_resyncs_clock_and_refuses_requests_during_ban(
        monkeypatch):
    import api_server as api

    monkeypatch.setattr(api, "_futures_time_offset_ms", 0)
    monkeypatch.setattr(api, "_futures_banned_until", 0.0)
    monkeypatch.setattr(api, "_futures_ban_logged", False)
    monkeypatch.setattr(api, "BINANCE_API_KEY", "k")
    monkeypatch.setattr(api, "BINANCE_API_SECRET", "s")

    class FakeSession:
        def __init__(self, responses):
            self.responses = list(responses)
            self.calls = 0

        def get(self, url, headers=None, timeout=None):
            self.calls += 1
            return self.responses.pop(0)

    # -1021 -> resync -> retry succeeds
    fake = FakeSession([
        _Resp(400, text='{"code":-1021,"msg":"Timestamp outside recvWindow"}'),
        _Resp(200, payload=[{"ok": 1}]),
    ])
    monkeypatch.setattr(api, "_futures_http", lambda: fake)
    monkeypatch.setattr(api, "_sync_futures_time", lambda: 12345)
    assert api._signed_futures_get("/fapi/v2/balance") == [{"ok": 1}]
    assert fake.calls == 2

    # 418 -> remembered ban, no further network call until expiry
    until_ms = int((time.time() + 3600) * 1000)
    fake = FakeSession([
        _Resp(418, text=f"IP banned until {until_ms}"),
    ])
    monkeypatch.setattr(api, "_futures_http", lambda: fake)
    with pytest.raises(RuntimeError):
        api._signed_futures_get("/fapi/v2/balance")
    assert fake.calls == 1
    with pytest.raises(RuntimeError):
        api._signed_futures_get("/fapi/v2/balance")
    assert fake.calls == 1, "banned request must not reach the network"


def test_positions_with_pnl_maps_1000x_contract_and_scales_stops(
        tmp_path, monkeypatch):
    import api_server as api

    p = tmp_path / "positions.json"
    p.write_text(json.dumps({"PEPEUSDT": {
        "symbol": "PEPEUSDT", "direction": "BUY", "entry": 0.00001,
        "initial_stop": 0.000009, "trail_stop": 0.0000095,
        "risk_level": "half", "entry_time": "2026-10-01T00:00:00+00:00",
    }}), encoding="utf-8")
    monkeypatch.setattr(api, "POSITIONS_FILE", p)
    monkeypatch.setattr(api, "_fetch_position_risk", lambda: [{
        "symbol": "1000PEPEUSDT", "positionAmt": "5", "entryPrice": "0.01",
        "markPrice": "0.011", "unRealizedProfit": "0.05", "leverage": "5",
        "liquidationPrice": "0.008", "marginType": "isolated",
    }])
    api._json_cache.clear()
    out = api._positions_with_pnl()
    assert len(out) == 1
    row = out[0]
    assert row["source"] == "exchange"
    assert row["direction"] == "BUY"
    assert row["risk_level"] == "half"
    assert row["initial_stop"] == pytest.approx(0.009)
    assert row["trail_stop"] == pytest.approx(0.0095)


def test_symbol_base_scale_and_tiered_notional(monkeypatch):
    import api_server as api

    assert api._symbol_base_and_scale("1000PEPEUSDT") == ("PEPE", 1000.0)
    assert api._symbol_base_and_scale("PEPEUSDT") == ("PEPE", 1.0)
    monkeypatch.setattr(api, "EXECUTION_MARGIN_USDT", 4.0)
    monkeypatch.setattr(api, "EXECUTION_LEVERAGE", 5)
    monkeypatch.setattr(api, "RS_FILTER_EMA", 50)
    monkeypatch.setattr(api, "RS_STRONG_LONG_RISK", 0.5)
    assert api._notional_for({"direction": "BUY", "risk_level": "full"}) == 20.0
    assert api._notional_for({"direction": "BUY", "risk_level": "half"}) == 10.0
    assert api._notional_for({"direction": "BUY", "risk_level": "half",
                              "rs_ok": True}) == 5.0
    assert api._notional_for({"direction": "SELL", "risk_level": "full",
                              "rs_ok": True}) == 20.0
    # stored executor notional (risk or fixed mode) wins over estimates
    assert api._notional_for({"direction": "BUY", "risk_level": "full",
                              "execution_notional_usdt": 37.5}) == 37.5
    assert api._notional_for({"direction": "BUY", "risk_level": "full",
                              "execution_notional_usdt": 0}) == 20.0
