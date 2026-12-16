"""
Long-Term Watcher — 200-day SMA regime filter for BTC, ETH, SOL, BNB,
stocks (SPY, QQQ) and gold (GC=F, PAXG fallback).

Strategy (see docs/longterm_strategy_research.md): the best-evidenced
long-term, long-only rule across crypto, equities and gold is Faber's
10-month/200-day SMA regime filter — hold while the asset closes above its
200-day SMA, stand aside below it. A 1% hysteresis band around the SMA
suppresses whipsaw flips in sideways markets.

Each day (default 23:00 UTC, after every market closes) the watcher fetches
CONFIRMED daily closes, recomputes the regime, and sends a BUY alert in the
exact message format of the 4H bot's entry alerts (TelegramBot template)
when an asset crosses from below to above its SMA200. Risk-off transitions
are recorded in the state file only — buys-only alerting, per requirement.

Usage:
    python longterm_watcher.py            # one check now (alerts on flips)
    python longterm_watcher.py --print    # evaluate, print table, no alerts
    python longterm_watcher.py --alert BTCUSDT   # force-send its BUY message
    python longterm_watcher.py --loop     # check daily at LT_CHECK_HOUR_UTC

Env overrides: LT_BUFFER_PCT (default 1.0), LT_CHECK_HOUR_UTC (default 23),
LT_ASSETS (comma-separated subset of the registry keys).
"""

import argparse
import copy
import json
import logging
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

from config import Config
from telegram_bot import TelegramBot

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("longterm_watcher")

BASE_DIR = Path(__file__).parent
STATE_FILE = BASE_DIR / "data" / "longterm_watcher_state.json"

BINANCE_BASE = "https://api.binance.com"
YAHOO_BASE = "https://query1.finance.yahoo.com/v8/finance/chart"
_HTTP_UA = {"User-Agent": "Mozilla/5.0 (longterm-watcher)"}

SMA_PERIOD = 200


def _env_float(name, default):
    try:
        return float(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


BUFFER_PCT = _env_float("LT_BUFFER_PCT", 1.0)     # hysteresis band, percent
if not (0 <= BUFFER_PCT <= 50):
    BUFFER_PCT = 1.0
try:
    CHECK_HOUR_UTC = int(_env_float("LT_CHECK_HOUR_UTC", 23))
except (TypeError, ValueError):
    CHECK_HOUR_UTC = 23
if not (0 <= CHECK_HOUR_UTC <= 23):
    CHECK_HOUR_UTC = 23

# ─── Asset registry ─────────────────────────────────────────────────────────
# key: display name used in alerts and the state file. source: binance | yahoo.
ASSETS = {
    "BTCUSDT": {"label": "BTC",  "source": "binance", "symbol": "BTCUSDT"},
    "ETHUSDT": {"label": "ETH",  "source": "binance", "symbol": "ETHUSDT"},
    "SOLUSDT": {"label": "SOL",  "source": "binance", "symbol": "SOLUSDT"},
    "BNBUSDT": {"label": "BNB",  "source": "binance", "symbol": "BNBUSDT"},
    "SPY":     {"label": "SPY (S&P 500)",   "source": "yahoo", "symbol": "SPY"},
    "QQQ":     {"label": "QQQ (Nasdaq 100)", "source": "yahoo", "symbol": "QQQ"},
    # COMEX gold futures, with Binance PAXG (1 token = 1 troy oz physical
    # gold) as the fallback if Yahoo is unreachable.
    "GOLD":    {"label": "Gold (XAU/USD)", "source": "yahoo", "symbol": "GC=F",
                "fallback": {"source": "binance", "symbol": "PAXGUSDT"}},
}


# ─── Data fetching (confirmed daily closes only) ────────────────────────────

def fetch_binance_daily(symbol: str, limit: int = 400) -> list[tuple]:
    """Confirmed daily (date, close) pairs from Binance klines. Rows whose
    close time is still in the future (the candle forming now) are dropped."""
    resp = requests.get(
        f"{BINANCE_BASE}/api/v3/klines",
        params={"symbol": symbol, "interval": "1d", "limit": limit},
        headers=_HTTP_UA, timeout=15)
    resp.raise_for_status()
    now_ms = int(time.time() * 1000)
    out = []
    for row in resp.json():
        if int(row[6]) > now_ms:          # closeTime — candle still open
            continue
        out.append((datetime.fromtimestamp(row[0] / 1000, timezone.utc)
                    .strftime("%Y-%m-%d"), float(row[4])))
    return out


def fetch_yahoo_daily(symbol: str, rng: str = "2y") -> list[tuple]:
    """Confirmed daily (date, close) pairs from Yahoo's chart API.

    Today's bar is only intraday until the market closes, so it is dropped
    UNTIL the US close has settled — equities and COMEX gold both close at
    17:00 ET (21:00/22:00 UTC with DST), so from 22:30 UTC the bar stamped
    with today's UTC date is final and is KEPT. The old code dropped it
    unconditionally, which evaluated stocks a day late even for the default
    23:00 UTC check."""
    resp = requests.get(
        f"{YAHOO_BASE}/{requests.utils.quote(symbol)}",
        params={"range": rng, "interval": "1d"},
        headers=_HTTP_UA, timeout=15)
    resp.raise_for_status()
    result = resp.json()["chart"]["result"][0]
    stamps = result.get("timestamp") or []
    closes = (result.get("indicators", {}).get("quote", [{}])[0]
              .get("close") or [])
    now = datetime.now(timezone.utc)
    today = now.strftime("%Y-%m-%d")
    us_close_settled = (now.hour + now.minute / 60.0) >= 22.5
    out = []
    for ts, close in zip(stamps, closes):
        if close is None:
            continue
        date = datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d")
        if date == today and not us_close_settled:
            continue                  # today's candle is still forming
        out.append((date, float(close)))
    return out


def fetch_daily(key: str) -> list[tuple]:
    """Confirmed daily closes for a registry key, honouring its fallback."""
    asset = ASSETS[key]
    try:
        return (fetch_binance_daily(asset["symbol"]) if asset["source"] == "binance"
                else fetch_yahoo_daily(asset["symbol"]))
    except Exception as e:
        fb = asset.get("fallback")
        if not fb:
            raise
        logger.warning("%s: %s fetch failed (%s) — trying fallback %s",
                       key, asset["source"], e, fb["symbol"])
        return (fetch_binance_daily(fb["symbol"]) if fb["source"] == "binance"
                else fetch_yahoo_daily(fb["symbol"]))


# ─── Regime evaluation (pure logic — unit-tested) ───────────────────────────

def sma(closes: list[float], period: int = SMA_PERIOD) -> float | None:
    """Simple moving average of the last `period` closes (None if short)."""
    if len(closes) < period:
        return None
    return sum(closes[-period:]) / period


def evaluate_regime(prev: str | None, close: float, ma: float | None,
                    buffer_pct: float = BUFFER_PCT) -> str | None:
    """Risk-on/risk-off regime with a hysteresis band.

    above: close >= ma * (1 + buffer)      below: close <= ma * (1 - buffer)
    Inside the band the previous regime is kept. `prev=None` (first sight of
    an asset) never flips — it only reports a regime when the close is
    decisively outside the band; on the very first run the caller treats
    that as initialization, not a signal."""
    if ma is None or ma <= 0:
        return None
    upper = ma * (1 + buffer_pct / 100)
    lower = ma * (1 - buffer_pct / 100)
    if close >= upper:
        return "above"
    if close <= lower:
        return "below"
    return prev


# ─── State ──────────────────────────────────────────────────────────────────

def load_state() -> dict:
    if not STATE_FILE.exists():
        return {}
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("state root is not an object")
        return data
    except (OSError, ValueError) as e:
        backup = STATE_FILE.with_name(
            f"{STATE_FILE.name}.corrupted.{int(time.time())}")
        try:
            shutil.copy2(STATE_FILE, backup)
            logger.error("Unreadable %s (%s) — backed up to %s and resetting "
                         "regimes", STATE_FILE, e, backup)
        except OSError:
            logger.error("Unreadable %s (%s) and backup failed", STATE_FILE, e)
        return {}


def save_state(state: dict) -> None:
    """Atomic write (tmp + fsync + replace): a crash mid-save must not reset
    every asset's regime and lose the alert cursor."""
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    last_exc = None
    for attempt in range(3):
        try:
            os.replace(tmp, STATE_FILE)
            return
        except OSError as e:
            last_exc = e
            time.sleep(0.15 * (attempt + 1))
    raise last_exc


# ─── Alert message (same template as TelegramBot.send_entry_alert) ─────────

def _strength(close: float, ma: float) -> tuple[str, str]:
    """Trend-strength tier mirroring the 4H bot's Quality line."""
    dist = (close - ma) / ma * 100
    if dist >= 10:
        return "A", f"close {dist:+.1f}% above SMA{SMA_PERIOD} — strong trend"
    if dist >= 3:
        return "B", f"close {dist:+.1f}% above SMA{SMA_PERIOD} — confirmed trend"
    return "C", f"close {dist:+.1f}% above SMA{SMA_PERIOD} — fresh cross"


def build_buy_message(key: str, close: float, ma: float,
                      date: str, buffer_pct: float = BUFFER_PCT) -> str:
    """🟢 LONG ENTRY alert in the 4H bot's exact message template, with the
    SMA200 regime rule in place of the Supertrend fields."""
    label = ASSETS[key]["label"]
    strength, reason = _strength(close, ma)
    try:
        display_time = (datetime.strptime(date, "%Y-%m-%d")
                        .strftime("%Y-%m-%d %H:%M UTC")
                        .replace(" 00:00 UTC", " daily close"))
    except ValueError:
        display_time = date
    return (
        f"<b>\U0001f7e2 LONG ENTRY</b>\n"
        f"━━━━━━━━━━━━━━━━━━━━━━\n"
        f"\n"
        f"<b>{key} — {label}</b> | LONG ENTRY\n"
        f"SMA{SMA_PERIOD} regime filter crossed bullish · "
        f"close &gt; SMA{SMA_PERIOD} (+{buffer_pct:g}% buffer)\n"
        f"Strength: <b>{strength}</b> — {reason}\n"
        f"\n"
        f"<b>Trade Plan</b>\n"
        f"Entry: <code>{close:g}</code>\n"
        f"Regime Stop: <code>{ma:g}</code> "
        f"(SMA{SMA_PERIOD} · −{buffer_pct:g}% buffer)\n"
        f"Exit: daily close below SMA{SMA_PERIOD} — long-term regime off\n"
        f"\n"
        f"<b>Position Risk</b>\n"
        f"SMA{SMA_PERIOD}: <code>{ma:g}</code>\n"
        f"Trend distance: <code>{(close - ma) / ma * 100:+.2f}%</code>\n"
        f"Risk level: <code>FULL</code>\n"
        f"\n"
        f"Detected: {display_time}\n"
        f"\n"
        f"<i>Informational only — not financial advice.</i>\n"
        f"━━━━━━━━━━━━━━━━━━━━━━"
    )


# ─── Check run ──────────────────────────────────────────────────────────────

def run_check(bot: TelegramBot | None, send: bool = True,
              persist: bool = True) -> list[dict]:
    """One pass over all assets. Returns per-asset evaluation rows; sends a
    BUY alert (same format as the 4H bot) for each below→above flip.

    persist=False leaves the state file untouched (used by --print so a
    look-only run can never swallow a flip the next real check should alert)."""
    wanted = [k.strip() for k in os.getenv("LT_ASSETS", "").split(",")
              if k.strip()] or list(ASSETS)
    state = load_state()
    if not persist:
        state = copy.deepcopy(state)
    rows = []

    for key in wanted:
        if key not in ASSETS:
            logger.warning("Unknown asset key %r — skipped", key)
            continue
        try:
            series = fetch_daily(key)
        except Exception as e:
            logger.error("%s: fetch failed — skipped (%s)", key, e)
            rows.append({"key": key, "status": "fetch_error", "error": str(e)})
            continue

        closes = [c for _, c in series]
        ma = sma(closes)
        if ma is None:
            logger.warning("%s: only %d daily closes — need %d, skipped",
                           key, len(closes), SMA_PERIOD)
            rows.append({"key": key, "status": "not_enough_data"})
            continue

        date, close = series[-1]
        prev = (state.get(key) or {}).get("regime")
        regime = evaluate_regime(prev, close, ma)
        if regime is None:
            logger.warning("%s: close inside hysteresis band with no prior "
                           "regime — skipping until decisive", key)
            rows.append({"key": key, "status": "indeterminate"})
            continue

        entry = state.setdefault(key, {})
        flipped_buy = prev != "above" and regime == "above" and prev is not None
        if flipped_buy and send and bot is not None:
            # Send FIRST, advance state only on success: saving the new
            # regime before the alert was confirmed made a failed send lose
            # that BUY alert permanently (prev == "above" on the next check
            # suppresses the flip).
            if not bot.send_message(build_buy_message(key, close, ma, date),
                                    parse_mode="HTML"):
                logger.error("%s: BUY alert send failed — state NOT "
                             "advanced; the flip will re-alert next check",
                             key)
                rows.append({"key": key, "status": "send_failed",
                             "date": date, "close": close, "sma": ma,
                             "regime": regime, "prev": prev, "buy": True})
                continue
        entry.update({"regime": regime,
                      "since": entry.get("since") if regime == prev else date,
                      "last_close": close, "last_sma": round(ma, 6),
                      "last_date": date})
        row = {"key": key, "status": "ok", "date": date, "close": close,
               "sma": ma, "regime": regime, "prev": prev, "buy": flipped_buy}
        rows.append(row)

        if flipped_buy:
            logger.info("%s crossed ABOVE SMA%d — BUY signal", key, SMA_PERIOD)
            if not (send and bot is not None):
                logger.info("%s: alert skipped (send=%s, bot=%s) — state "
                            "still advanced", key, send, bot is not None)
        else:
            logger.info("%s: %s (prev %s) close=%s sma=%.6f — %s", key,
                        regime, prev, close, ma,
                        "initialized" if prev is None else "no flip")

    if persist:
        save_state(state)
    return rows


def print_rows(rows: list[dict]) -> None:
    print(f"\n{'Asset':<10} {'Date':<11} {'Close':>12} {'SMA200':>12} "
          f"{'Dist':>8} {'Regime':<7} {'Signal'}")
    print("─" * 72)
    for r in rows:
        if r["status"] != "ok":
            print(f"{r['key']:<10} {r['status']}")
            continue
        dist = (r["close"] - r["sma"]) / r["sma"] * 100
        print(f"{r['key']:<10} {r['date']:<11} {r['close']:>12g} "
              f"{r['sma']:>12.6g} {dist:>+7.2f}% {r['regime']:<7} "
              f"{'🟢 BUY' if r['buy'] else '—'}")
    print()


# ─── CLI ────────────────────────────────────────────────────────────────────

def _seconds_until_next_hour_utc(hour: int) -> float:
    now = datetime.now(timezone.utc)
    run = now.replace(hour=hour, minute=0, second=0, microsecond=0)
    if run <= now:
        run += timedelta(days=1)
    return (run - now).total_seconds()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--print", action="store_true",
                        help="evaluate and print a table, send no alerts")
    parser.add_argument("--alert", metavar="KEY",
                        help=f"force-send the BUY message for one of "
                             f"{', '.join(ASSETS)}")
    parser.add_argument("--loop", action="store_true",
                        help=f"check daily at {CHECK_HOUR_UTC:02d}:00 UTC")
    args = parser.parse_args()

    config = Config()
    bot = TelegramBot(config) if config.telegram_token else None

    if args.alert:
        key = args.alert.upper()
        if key not in ASSETS:
            sys.exit(f"Unknown asset {key!r}. Choose from: {', '.join(ASSETS)}")
        series = fetch_daily(key)
        date, close = series[-1]
        ma = sma([c for _, c in series])
        if ma is None:
            sys.exit(f"Not enough history for {key}")
        msg = build_buy_message(key, close, ma, date)
        if bot is None or not bot.send_message(msg, parse_mode="HTML"):
            print(msg)
        return

    if args.loop:
        logger.info("Long-term watcher loop started (daily %02d:00 UTC, "
                    "SMA%d ± %g%%)", CHECK_HOUR_UTC, SMA_PERIOD, BUFFER_PCT)
        while True:
            wait = _seconds_until_next_hour_utc(CHECK_HOUR_UTC)
            logger.info("Next check in %.1f h", wait / 3600)
            time.sleep(wait)
            try:
                rows = run_check(bot)
                print_rows(rows)
            except Exception as e:
                logger.error("Check failed: %s", e)
        return

    rows = run_check(bot, send=not args.print, persist=not args.print)
    print_rows(rows)


if __name__ == "__main__":
    main()
