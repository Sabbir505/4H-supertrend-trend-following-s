"""
Tests for the long-term watcher (longterm_watcher.py): SMA-regime logic,
hysteresis state machine, alert dedupe and the Telegram message template.

Live network is never touched — only the pure functions run here.
Run with:  pytest tests/test_longterm_watcher.py -v
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import longterm_watcher as lw
from longterm_watcher import (
    BUFFER_PCT,
    SMA_PERIOD,
    build_buy_message,
    evaluate_regime,
    sma,
)


class FakeBot:
    """Stands in for TelegramBot; records every send_message call."""

    def __init__(self):
        self.sent = []

    def send_message(self, text, parse_mode="HTML"):
        self.sent.append(text)
        return True


def _trending(closes_up: bool, n: int = SMA_PERIOD) -> list[float]:
    step = 1.0 if closes_up else -1.0
    return [100.0 + step * (i * 0.1) for i in range(n)]


# ─── sma ────────────────────────────────────────────────────────────────────

def test_sma_needs_full_period():
    assert sma([1.0] * (SMA_PERIOD - 1)) is None


def test_sma_is_mean_of_last_period_closes():
    closes = [1.0] * SMA_PERIOD + [200.0]
    assert sma(closes) == pytest.approx(1.995)  # (199*1 + 200) / 200


# ─── evaluate_regime (hysteresis) ───────────────────────────────────────────

def test_cross_above_with_buffer_is_risk_on():
    ma = 100.0
    assert evaluate_regime("below", 101.5, ma) == "above"   # > +1% buffer


def test_inside_band_keeps_previous_regime():
    ma = 100.0
    assert evaluate_regime("below", 100.5, ma) == "below"   # between −1% and +1%
    assert evaluate_regime("above", 99.5, ma) == "above"    # hysteresis holds


def test_cross_below_with_buffer_is_risk_off():
    ma = 100.0
    assert evaluate_regime("above", 98.5, ma) == "below"    # < −1% buffer


def test_first_sight_inside_band_is_indeterminate():
    assert evaluate_regime(None, 100.0, 100.0) is None


def test_first_sight_decisive_close_reports_regime_without_flipping():
    # The caller treats prev=None as initialization (no alert); the regime
    # function itself just reports the decisive side of the band.
    assert evaluate_regime(None, 105.0, 100.0) == "above"
    assert evaluate_regime(None, 95.0, 100.0) == "below"


def test_zero_or_missing_ma_is_never_tradeable():
    assert evaluate_regime("below", 100.0, None) is None
    assert evaluate_regime("below", 100.0, 0.0) is None


# ─── message template (parity with TelegramBot.send_entry_alert) ────────────

def test_buy_message_matches_entry_alert_template():
    msg = build_buy_message("BTCUSDT", 76_000.0, 70_000.0, "2026-09-16")
    for expected in (
        "\U0001f7e2 LONG ENTRY",                    # green circle header
        "━━━━━━━━━━━━━━━━━━━━━━",                  # divider rules
        "<b>BTCUSDT — BTC</b> | LONG ENTRY",
        "SMA200 regime filter crossed bullish",
        "<b>Trade Plan</b>",
        "Entry: <code>76000</code>",
        "Regime Stop: <code>70000</code>",
        "<b>Position Risk</b>",
        "Trend distance: <code>+8.57%</code>",
        "Detected: 2026-09-16 daily close",
        "Informational only — not financial advice.",
    ):
        assert expected in msg, f"missing template line: {expected!r}"


def test_buy_message_strength_tiers():
    msg_a = build_buy_message("BTCUSDT", 120.0, 100.0, "2026-09-16")
    assert "<b>A</b>" in msg_a and "strong trend" in msg_a
    msg_c = build_buy_message("BTCUSDT", 101.5, 100.0, "2026-09-16")
    assert "<b>C</b>" in msg_c and "fresh cross" in msg_c


def test_default_buffer_is_one_percent():
    assert BUFFER_PCT == pytest.approx(1.0)


# ─── run_check end-to-end (network faked; alert-once semantics) ─────────────

@pytest.fixture
def watcher_env(tmp_path, monkeypatch):
    """Redirect the state file to a temp dir and stub out data fetching.
    Unseeded assets come back with no history and are skipped gracefully."""
    monkeypatch.setattr(lw, "STATE_FILE", tmp_path / "state.json")
    series = {}


    def fake_fetch(key):
        return series.get(key, [])

    monkeypatch.setattr(lw, "fetch_daily", fake_fetch)
    return series


def _row(rows, key):
    return next(r for r in rows if r["key"] == key)


def _series(last_close: float) -> list:
    # 199 rising closes → SMA ≈ 59.9; only the last (date, close) row matters
    # to the watcher's flip decision and the composed message.
    base = [50.0 + i * 0.1 for i in range(SMA_PERIOD - 1)]
    return ([("2026-01-01", c) for c in base]
            + [("2026-04-10", last_close)])


def test_run_check_sends_buy_once_on_below_to_above_flip(watcher_env):
    watcher_env["BTCUSDT"] = _series(50.0)          # risk-off regime
    lw.run_check(FakeBot())                          # seed: regime=below
    state = lw.load_state()
    assert state["BTCUSDT"]["regime"] == "below"

    watcher_env["BTCUSDT"] = _series(105.0)         # close > sma*(1+buffer)
    bot = FakeBot()
    rows = lw.run_check(bot)
    assert _row(rows, "BTCUSDT")["buy"] is True
    assert len(bot.sent) == 1
    assert "LONG ENTRY" in bot.sent[0]
    assert lw.load_state()["BTCUSDT"]["regime"] == "above"

    # Still above the SMA on the next run: no repeat alert.
    bot2 = FakeBot()
    rows2 = lw.run_check(bot2)
    assert _row(rows2, "BTCUSDT")["buy"] is False
    assert bot2.sent == []


class FailingBot:
    """Telegram that always fails (network down)."""

    def __init__(self):
        self.attempts = 0

    def send_message(self, text, parse_mode="HTML"):
        self.attempts += 1
        return False


def test_run_check_failed_send_does_not_advance_state(watcher_env):
    """A failed Telegram send must NOT record the new regime — saving the
    state before the send succeeded made the BUY flip vanish permanently
    (prev == 'above' suppresses the re-alert on every later check)."""
    watcher_env["BTCUSDT"] = _series(50.0)
    lw.run_check(FakeBot())                        # seed: below
    watcher_env["BTCUSDT"] = _series(105.0)        # flips above
    bad = FailingBot()
    rows = lw.run_check(bad)
    assert bad.attempts == 1
    assert _row(rows, "BTCUSDT")["status"] == "send_failed"
    assert lw.load_state()["BTCUSDT"]["regime"] == "below", \
        "state must stay at the old regime so the flip re-alerts"

    # network heals: the SAME flip alerts on the next check, then advances
    good = FakeBot()
    rows2 = lw.run_check(good)
    assert len(good.sent) == 1
    assert _row(rows2, "BTCUSDT")["buy"] is True
    assert lw.load_state()["BTCUSDT"]["regime"] == "above"


def test_run_check_risk_off_sends_nothing(watcher_env):
    watcher_env["BTCUSDT"] = _series(105.0)
    lw.run_check(FakeBot())                          # seed: regime=above
    watcher_env["BTCUSDT"] = _series(50.0)           # close < sma*(1-buffer)
    bot = FakeBot()
    rows = lw.run_check(bot)
    row = _row(rows, "BTCUSDT")
    assert row["regime"] == "below"
    assert row["buy"] is False
    assert bot.sent == []                            # buys-only alerting


def test_print_mode_does_not_swallow_the_next_flip(watcher_env):
    """--print (send=False, persist=False) is read-only: a look-only run must
    not advance the regime and suppress the next real BUY alert."""
    watcher_env["BTCUSDT"] = _series(50.0)
    lw.run_check(FakeBot())                           # seed below
    watcher_env["BTCUSDT"] = _series(105.0)
    rows = lw.run_check(None, send=False, persist=False)
    assert _row(rows, "BTCUSDT")["buy"] is True
    assert lw.load_state()["BTCUSDT"]["regime"] == "below"
    bot = FakeBot()
    lw.run_check(bot)
    assert len(bot.sent) == 1
    assert lw.load_state()["BTCUSDT"]["regime"] == "above"


def test_run_check_first_sight_initializes_without_alert(watcher_env):
    watcher_env["ETHUSDT"] = _series(105.0)          # decisively above
    bot = FakeBot()
    rows = lw.run_check(bot)
    row = _row(rows, "ETHUSDT")
    assert row["status"] == "ok"
    assert row["buy"] is False
    assert bot.sent == []                            # no alert storm on seed
    assert lw.load_state()["ETHUSDT"]["regime"] == "above"
