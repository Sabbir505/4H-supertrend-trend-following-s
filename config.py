"""
Configuration Management
Loads settings from .env file
"""

import math
import os
import logging
from pathlib import Path

from dotenv import load_dotenv

# Anchor .env to the project directory. load_dotenv() searches the current
# working directory, so starting the bot from Task Scheduler / another folder
# silently skipped the real .env (tokens, API keys, strategy overrides).
load_dotenv(Path(__file__).resolve().parent / ".env")

logger = logging.getLogger(__name__)


class Config:
    def __init__(self):
        # Telegram
        self.telegram_token = os.getenv("TELEGRAM_BOT_TOKEN", "")
        self.telegram_chat_id = os.getenv("TELEGRAM_CHAT_ID", "")

        # Binance (no API key needed for public market data)
        self.binance_base_url = "https://api.binance.com"

        # CoinGecko (optional API key for higher rate limits)
        self.coingecko_api_key = os.getenv("COINGECKO_API_KEY", "")

        # Scanner settings
        try:
            self.top_n_coins = int(os.getenv("TOP_N_COINS", "100"))
        except ValueError:
            logger.warning("Invalid TOP_N_COINS, using default 100")
            self.top_n_coins = 100

        try:
            self.max_signals_per_scan = int(os.getenv("MAX_SIGNALS_PER_SCAN", "20"))
        except ValueError:
            logger.warning("Invalid MAX_SIGNALS_PER_SCAN, using default 20")
            self.max_signals_per_scan = 20

        self.scan_timeframe = os.getenv("SCAN_TIMEFRAME", "4h").strip().lower() or "4h"

        # ─── 4H Supertrend trend-riding strategy (backtest round-4 final) ───
        # Entry: ST flip; longs close > EMA200; shorts only when BTC ST is bearish.
        # Management: 3.5xATR chandelier trail (initial stop 3xATR in prod), exit on
        # opposite flip or after TIME_STOP_BARS bars; breadth-scaled risk.
        try:
            self.supertrend_atr_period = int(os.getenv("SUPERTREND_ATR_PERIOD", "10"))
        except ValueError:
            logger.warning("Invalid SUPERTREND_ATR_PERIOD, using default 10")
            self.supertrend_atr_period = 10

        try:
            self.supertrend_multiplier = float(os.getenv("SUPERTREND_MULTIPLIER", "3.5"))
        except ValueError:
            logger.warning("Invalid SUPERTREND_MULTIPLIER, using default 3.5")
            self.supertrend_multiplier = 3.5

        try:
            self.ema_filter_period = int(os.getenv("EMA_FILTER_PERIOD", "200"))
        except ValueError:
            logger.warning("Invalid EMA_FILTER_PERIOD, using default 200")
            self.ema_filter_period = 200

        try:
            self.trail_atr_mult = float(os.getenv("TRAIL_ATR_MULT", "2.75"))
        except ValueError:
            logger.warning("Invalid TRAIL_ATR_MULT, using default 2.75")
            self.trail_atr_mult = 2.75

        try:
            self.initial_stop_atr_mult = float(os.getenv("INITIAL_STOP_ATR_MULT", "3.0"))
        except ValueError:
            logger.warning("Invalid INITIAL_STOP_ATR_MULT, using default 3.0")
            self.initial_stop_atr_mult = 3.0

        # Round-8: only start ratcheting the chandelier after the trade closes
        # at least TRAIL_START_R x the initial risk in favour (0 disables the
        # delay and trails immediately). Keeps early noise from tightening the
        # stop before the trend has paid for itself.
        self.trail_start_r = self._get_float("TRAIL_START_R", 0.5)

        # ─── Round-6 exit engine (REPORT §6h, Sep 2026) ──────────────────
        # STOP_TRIGGER_MODE: 'close' — the chandelier exits only when a bar
        # CLOSES beyond the level (wick-tolerant; the exit fills at that
        # close during the scan, +slippage via COST_RT). 'wick' — the legacy
        # intrabar low/high trigger with gap-through fills at the open.
        self.stop_trigger_mode = os.getenv("STOP_TRIGGER_MODE", "close").strip().lower()
        if self.stop_trigger_mode not in ("close", "wick"):
            logger.warning("Invalid STOP_TRIGGER_MODE %r — using 'close'",
                           self.stop_trigger_mode)
            self.stop_trigger_mode = "close"
        # TRAIL_ATR_MODE: 'rolling' — the chandelier ratchets from the
        # CURRENT ATR(TRAIL_ATR_PERIOD) each bar; 'frozen' — ATR frozen at
        # the entry signal (legacy behavior).
        self.trail_atr_mode = os.getenv("TRAIL_ATR_MODE", "rolling").strip().lower()
        if self.trail_atr_mode not in ("rolling", "frozen"):
            logger.warning("Invalid TRAIL_ATR_MODE %r — using 'rolling'",
                           self.trail_atr_mode)
            self.trail_atr_mode = "rolling"
        try:
            self.trail_atr_period = int(os.getenv("TRAIL_ATR_PERIOD", "14"))
        except ValueError:
            logger.warning("Invalid TRAIL_ATR_PERIOD, using default 14")
            self.trail_atr_period = 14
        # Disaster net: a STATIC resting exchange stop that pairs with the
        # close-trigger mode (the chandelier itself is only evaluated at
        # scan time). Bounds the intrabar tail and the between-scans window
        # (network outages). Distance = min(mult x ATR_entry, cap x entry);
        # 0 disables the net — pure close-stop, positions run unprotected
        # between scans (backtest: +1401% with the net vs +1944% without,
        # REPORT §6h — not recommended live).
        self.disaster_stop_mult = self._get_float("DISASTER_STOP_MULT", 6.0)
        # Round-10: tighter 10% disaster cap cut tail gaps and raised Sharpe
        # on train + holdout while keeping the 6xATR width inside the cap.
        self.disaster_stop_cap = self._get_float("DISASTER_STOP_CAP", 0.10)

        try:
            self.atr_min_pct = float(os.getenv("ATR_MIN_PCT", "0.4"))
        except ValueError:
            logger.warning("Invalid ATR_MIN_PCT, using default 0.4")
            self.atr_min_pct = 0.4

        try:
            self.atr_max_pct = float(os.getenv("ATR_MAX_PCT", "3.0"))
        except ValueError:
            logger.warning("Invalid ATR_MAX_PCT, using default 3.0")
            self.atr_max_pct = 3.0

        try:
            self.time_stop_bars = int(os.getenv("TIME_STOP_BARS", "60"))
        except ValueError:
            logger.warning("Invalid TIME_STOP_BARS, using default 60")
            self.time_stop_bars = 60

        # Round-9: longs get a longer hard time stop than shorts so
        # multi-week trends can extend while range-bound shorts take profit
        # at the 60-bar wall. Stored as an effective snapshot per position.
        try:
            self.time_stop_long_bars = int(os.getenv("TIME_STOP_LONG_BARS", "144"))
        except ValueError:
            logger.warning("Invalid TIME_STOP_LONG_BARS, using default 144")
            self.time_stop_long_bars = 144

        try:
            self.breadth_threshold = float(os.getenv("BREADTH_THRESHOLD", "0.3"))
        except ValueError:
            logger.warning("Invalid BREADTH_THRESHOLD, using default 0.3")
            self.breadth_threshold = 0.3

        # ─── Round-8 entry-quality gates (lab_z, Dec 2026) ────────────────
        # Removing the old 0.15 breadth entry floor lets the profitable short
        # side trade in breadth collapses (new post-report OOS validated).
        # Longs need BTC momentum (RSI14) and not-overextended price vs EMA200;
        # shorts skip strong BTC 10-day bounces. Missing context in synthetic
        # legacy rows leaves the gates inert; prepare_market_data always fills
        # them live.
        self.btc_rsi_long_min = self._get_float("LONG_BTC_RSI_MIN", 70.0)
        self.long_max_ema_dist = self._get_float("LONG_MAX_EMA_DIST", 0.15)
        self.short_btc_ret60_max = self._get_float("SHORT_BTC_RET60_MAX", 0.02)
        self.rank_by_volume = self._get_bool("RANK_BY_VOLUME", True)

        # ─── Round-9 entry filters (lab_w/lab_z, Dec 2026) ────────────────
        # Strong-RS longs (symbol/BTC ratio above its EMA50) were the weak
        # long cohort even though round-7 only gave them half margin; skip
        # them entirely so their cap slots go to higher-expectancy signals.
        self.skip_strong_rs_longs = self._get_bool("SKIP_STRONG_RS_LONGS", True)
        # Shorts: avoid exhausted high-ADX trends (> SHORT_ADX_MAX),
        # very-low-volatility names (< SHORT_ATR_MIN_PCT) and post-capitulation
        # entries (20-bar symbol return < SHORT_MIN_RET20). 100 disables ADX;
        # -1 disables the return floor.
        self.short_adx_max = self._get_float("SHORT_ADX_MAX", 30.0)
        self.short_atr_min_pct = self._get_float("SHORT_ATR_MIN_PCT", 2.2)
        self.short_min_ret20 = self._get_float("SHORT_MIN_RET20", -0.12)
        # Longs: ignore indecisive flip candles whose high-low range is below
        # this fraction of ATR10 (0 disables; 0.8 selected on a broad plateau).
        self.long_min_range_atr = self._get_float("LONG_MIN_RANGE_ATR", 0.8)

        # ─── Round-5b entry filters (3-year OOS validation, REPORT §6f) ──
        # Skip entries whose flip candle opens on Sunday (weekend
        # liquidity; Sunday entries averaged -0.04R to -0.15R depending
        # on window, longs -0.10R over 3 years).
        self.skip_sunday = self._get_bool("SKIP_SUNDAY_ENTRIES", True)
        # Optional legacy floor: skip ALL entries while market breadth is
        # below this value. Round-8 disables it by default (0.0) because the
        # 0.15 floor blocked profitable crash shorts and hurt risk-adjusted
        # return; set it explicitly if a regime brake is wanted.
        self.breadth_gate = self._get_float("BREADTH_GATE", 0.0)
        # Quality tiers to actually trade (REPORT §6f study): A = confirmed
        # longs, B = flush/high-breadth shorts, C = weak sets, D = BTC
        # shorts. Comma-separated; "all" disables the filter. Default A,B —
        # the 3-year A+B variant beat the full config (+243% vs +195%, DD
        # 35.6% vs 41.9%, bear fold -1.7% vs -13.6%).
        raw_qf = os.getenv("QUALITY_FILTER", "A,B").strip()
        if raw_qf.lower() == "all":
            self.quality_tiers = {"A", "B", "C", "D"}
        else:
            tiers = {s.strip().upper() for s in raw_qf.split(",") if s.strip()}
            invalid = tiers - {"A", "B", "C", "D"}
            if invalid:
                logger.warning("Invalid QUALITY_FILTER tiers %s — using A,B",
                               ", ".join(sorted(invalid)))
                tiers = {"A", "B"}
            if not tiers:
                tiers = {"A", "B"}
            self.quality_tiers = tiers

        # Drop signals whose flip candle is older than this (minutes) —
        # guards against entering an hours-old signal at market after a
        # restart or scan downtime. 0 disables the age check.
        self.entry_max_age_min = self._get_int("ENTRY_MAX_AGE_MIN", 30)

        # ─── Round-7 RS-vs-BTC tier (longs only) ─────────────────────────
        # Strong relative strength = the symbol/BTC price ratio sits above
        # its own EMA(RS_FILTER_EMA) on the shared 4h grid. Strong-RS longs
        # trade at RS_STRONG_LONG_RISK x margin (historically +0.1R vs +0.8R
        # for weak-RS longs); shorts and pre-round-7 positions are full.
        # RS_FILTER_EMA=0 disables the tier.
        self.rs_filter_ema = self._get_int("RS_FILTER_EMA", 50)
        self.rs_strong_long_risk = self._get_float("RS_STRONG_LONG_RISK", 0.5)

        # ─── Live execution (Binance USDT-M futures) ─────────────────────
        # EXECUTION_MODE:
        #   off  — signal-only bot (default; no orders, no keys needed)
        #   dry  — log every order the executor *would* send (no network)
        #   live — place real orders (requires API keys with futures perms)
        # Leverage is hard-capped at 5x and margin type is always ISOLATED,
        # per the round-5c small-account study (REPORT §6f).
        self.execution_mode = os.getenv("EXECUTION_MODE", "off").strip().lower()
        if self.execution_mode not in ("off", "dry", "live"):
            logger.warning("Invalid EXECUTION_MODE %r — using 'off'",
                           self.execution_mode)
            self.execution_mode = "off"
        self.binance_api_key = os.getenv("BINANCE_API_KEY", "").strip()
        self.binance_api_secret = os.getenv("BINANCE_API_SECRET", "").strip()
        if self.execution_mode == "live" and not (
                self.binance_api_key and self.binance_api_secret):
            logger.warning("EXECUTION_MODE=live but API keys missing — "
                           "falling back to 'dry'")
            self.execution_mode = "dry"
        self.futures_base_url = os.getenv(
            "FUTURES_BASE_URL", "https://fapi.binance.com").rstrip("/")
        # Margin committed per position in USDT; notional = margin × leverage
        # ($4 × 5x = $20 notional, comfortably above the $5 exchange floor).
        self.execution_margin_usdt = self._get_float("EXECUTION_MARGIN_USDT", 4.0)
        self.execution_leverage = min(5, max(1, self._get_int(
            "EXECUTION_LEVERAGE", 5)))
        self.execution_max_positions = self._get_int("EXECUTION_MAX_POSITIONS", 25)
        # Round-10: reconcile live sizing with the backtest's equal-risk
        # model. 'risk' sizes notional from account equity x risk-% / stop
        # distance (scaled by the same breadth x RS tier multipliers);
        # 'fixed' keeps legacy EXECUTION_MARGIN_USDT x leverage.
        self.execution_sizing = os.getenv(
            "EXECUTION_SIZING", "risk").strip().lower()
        if self.execution_sizing not in ("fixed", "risk"):
            logger.warning("Invalid EXECUTION_SIZING %r - using 'fixed'",
                           self.execution_sizing)
            self.execution_sizing = "fixed"
        self.risk_pct_full = self._get_float("RISK_PCT_FULL", 0.005)
        self.risk_pct_half = self._get_float("RISK_PCT_HALF", 0.0025)
        # Optional deterministic equity override for risk sizing (0 = fetch
        # /fapi/v2/account totalMarginBalance live and cache briefly).
        self.execution_equity_override = self._get_float(
            "EXECUTION_EQUITY_OVERRIDE", 0.0)

        try:
            self.candle_fetch_limit = int(os.getenv("CANDLE_FETCH_LIMIT", "600"))
        except ValueError:
            logger.warning("Invalid CANDLE_FETCH_LIMIT, using default 600")
            self.candle_fetch_limit = 600

        try:
            self.signal_cooldown_hours = int(
                os.getenv("SIGNAL_COOLDOWN_HOURS", "4")
            )
        except ValueError:
            logger.warning("Invalid SIGNAL_COOLDOWN_HOURS, using default 4")
            self.signal_cooldown_hours = 4

        # ─── Portfolio risk caps ─────────────────────────────────────────
        # Live execution already commits a fixed EXECUTION_MARGIN_USDT
        # margin fallback; execution now defaults to equal-risk sizing
        # (EXECUTION_SIZING=risk).
        self.max_open_positions = self._get_int("MAX_OPEN_POSITIONS", 10)
        # Symbols that never generate entries (they still count toward the
        # breadth/regime gates). BTCUSDT by default in .env: its 0.001-lot
        # minimum is far above this account's per-position notional, so an
        # executed entry is impossible — but the virtual slot was still
        # consumed, quietly shrinking real exposure.
        self.exclude_symbols = {
            s.strip().upper()
            for s in os.getenv("EXCLUDE_SYMBOLS", "").split(",")
            if s.strip()
        }

        # ─── Operations ──────────────────────────────────────────────────
        # Alert when an open position's symbol stops appearing in the scan
        # universe (delisted / fell out of top-100) for this many days.
        self.orphan_alert_days = self._get_int("ORPHAN_ALERT_DAYS", 3)
        # Parallel Binance kline fetches during a scan (weight-safe pool size).
        self.fetch_workers = self._get_int("FETCH_WORKERS", 8)
        self.api_host = (os.getenv("API_HOST", "127.0.0.1").strip()
                         or "127.0.0.1")
        self.api_port = self._get_int("API_PORT", 8001)
        # Minimum closed candles a symbol must have to be scanned. Kept at
        # the fetch window (600 ≈ EMA200 × 3) so indicator warmup never
        # leaks into signals; coins listed more recently than this are
        # excluded from entries AND breadth, by design.
        self.min_history_bars = self._get_int("MIN_HISTORY_BARS",
                                              self.candle_fetch_limit)

        # ─── EMA cross strategy (4H, EMA 20/55) ──────────────────────────
        # Signal-only sibling strategy: it alerts when EMA_FAST crosses
        # EMA_SLOW on a closed 4H candle. It opens NO virtual position and
        # sends NO exchange order — the PositionTracker exit engine
        # (Supertrend flip + chandelier trail + time stop) is validated for
        # the ST strategy only, and this strategy's exit is the opposite
        # cross, which nothing executes yet. See ema_cross.py.
        self.ema_cross_enabled = self._get_bool("EMA_CROSS_ENABLED", True)
        self.ema_cross_fast = self._get_int("EMA_CROSS_FAST", 20)
        self.ema_cross_slow = self._get_int("EMA_CROSS_SLOW", 55)
        if self.ema_cross_fast >= self.ema_cross_slow:
            logger.warning(
                "EMA_CROSS_FAST (%d) must be below EMA_CROSS_SLOW (%d) — "
                "using 20/55", self.ema_cross_fast, self.ema_cross_slow)
            self.ema_cross_fast, self.ema_cross_slow = 20, 55
        self.ema_cross_atr_period = self._get_int("EMA_CROSS_ATR_PERIOD", 14)
        # Suggested stop shown in the alert: max(mult x ATR, STOP_MIN_PCT),
        # fully configurable and purely advisory — nothing enforces a stop
        # while the strategy is signal-only.
        self.ema_cross_stop_atr_mult = self._get_float(
            "EMA_CROSS_STOP_ATR_MULT", 2.0)
        # Floor for the advisory stop, as a percent of price. 0.5% matches the
        # stop the backtest used; the ST engine's 2% floor is an execution
        # constraint (lot minimums) that does not apply to an alert.
        self.ema_cross_stop_min_pct = self._get_float(
            "EMA_CROSS_STOP_MIN_PCT", 0.5) / 100.0
        # A regime flip can cross dozens of symbols at once; alerts are
        # ranked by EMA separation (strongest momentum first) and capped.
        self.ema_cross_max_signals_per_scan = self._get_int(
            "EMA_CROSS_MAX_SIGNALS_PER_SCAN", 10)
        # ── v2 gates, each measured in backtest/EMA_CROSS_REPORT.md ───────
        # Trend filter: longs need close > EMA200(4h). 0 disables it — do
        # that only with a new study; it is a large part of the edge.
        self.ema_cross_trend_ema = self._get_int("EMA_CROSS_TREND_EMA", 200)
        # Volume gate: the alerting bar's volume vs its own 20-bar mean.
        self.ema_cross_vol_mult = self._get_float("EMA_CROSS_VOL_MULT", 1.2)
        # Blow-off gates (Round-11 study, backtest/EMA_CROSS_REPORT.md §6):
        # reject a signal when ATR(14) is more than ATR_MAX_PCT% of price, or
        # when the cross bar itself moved more than CROSS_RET_MAX (0.15 =
        # 15%). Blocks parabolic-pump crosses like NOTUSDT 2026-12-17
        # (ATR 10.9%, cross bar +102%). 0 disables either gate.
        self.ema_cross_atr_max_pct = self._get_float(
            "EMA_CROSS_ATR_MAX_PCT", 5.0)
        self.ema_cross_cross_ret_max = self._get_float(
            "EMA_CROSS_CROSS_RET_MAX", 0.15)
        # Bars the crossover must survive before it alerts. 1 means the
        # signal fires on the bar AFTER the cross, only if it still holds.
        self.ema_cross_confirm_bars = self._get_int("EMA_CROSS_CONFIRM_BARS", 1)
        # long | short | both. Shorts lost in every window tested (avg -0.02
        # to -0.06 R/trade, 4k+ trades); 'both' is available but off.
        self.ema_cross_direction = os.getenv(
            "EMA_CROSS_DIRECTION", "long").strip().lower()
        if self.ema_cross_direction not in ("long", "short", "both"):
            logger.warning(
                "EMA_CROSS_DIRECTION=%r not in {long, short, both} — using long",
                self.ema_cross_direction)
            self.ema_cross_direction = "long"
        # Optional portfolio gate: no longs while BTC is below its 4H EMA200.
        # Lower drawdown in the study, fewer trades; ships off (see report).
        self.ema_cross_btc_gate = self._get_bool("EMA_CROSS_BTC_GATE", False)
        # Closed candles required before a cross counts: 3x the longest EMA, so
        # its recursive warmup can never leak into a signal.
        self.ema_cross_min_bars = self._get_int(
            "EMA_CROSS_MIN_BARS",
            max(self.ema_cross_slow * 3, self.ema_cross_trend_ema * 3, 120))
        if self.ema_cross_min_bars > self.candle_fetch_limit:
            logger.warning(
                "EMA_CROSS_MIN_BARS (%d) exceeds CANDLE_FETCH_LIMIT (%d) — "
                "clamping; the strategy needs %d closed bars for a warm EMA%d",
                self.ema_cross_min_bars, self.candle_fetch_limit,
                self.ema_cross_trend_ema * 3, self.ema_cross_trend_ema)
            self.ema_cross_min_bars = self.candle_fetch_limit

        # Warn about env keys nothing reads anymore (retired strategies /
        # old names). Catches typos like MIN_ATR_PCT vs ATR_MIN_PCT that
        # would otherwise silently change live behavior.
        dead_keys = [
            k for k in (
                "MIN_ATR_PCT", "MAX_ATR_PCT", "RSI_PERIOD",
                "RSI_LONG_THRESHOLD", "RSI_SHORT_THRESHOLD", "RR_MULTIPLIER",
                "EMA_FAST", "EMA_SLOW", "EMA_TREND", "HTF_EMA",
                "EMA_ATR_PERIOD",
            )
            if os.getenv(k) is not None
        ]
        if dead_keys:
            logger.warning(
                "Ignoring unrecognized/deprecated .env keys: %s — the live "
                "strategy no longer reads these. Check config.py for the "
                "current names.", ", ".join(dead_keys))

        # Pairs excluded from scanning (documented reasons). EXCLUDED_PAIRS in
        # .env adds more (comma-separated) without touching code.
        self.excluded_pairs = {
            # Stable / pegged / non-crypto
            "EURUSDT", "GBPUSDT", "JPYUSDT", "AUDUSDT", "CADUSDT", "CHFUSDT",
            "NZDUSDT", "TRYBUSD", "USDRUB", "USDZAR",
            "PAXGUSDT", "XAUTUSDT",              # gold tokens
            "USD1USDT", "USDSUSDT", "USDEUSDT", "USYCUSDT", "USDGUSDT",
            "USDYUSDT", "RLUSDUSDT", "BUIDLUSDT",
            # (stablecoins themselves are filtered via stable_coins below)
            # Exchange tokens / low-float listings with unreliable signals
            "MUSDT", "OKBUSDT", "CROUSDT", "LEOUSDT",
            "HYPEUSDT", "WBTUSDT",
            "RAINUSDT", "FIGR_HELOCUSDT", "LABUSDT", "CCUSDT",
            # Curated exclusions from live results
            "TRXUSDT",     # Low volatility, poor performance
            "PORTALUSDT",  # Low liquidity, unreliable signals
            "SOLUSDT",     # High volatility, erratic moves, too many false signals
        }
        extra = os.getenv("EXCLUDED_PAIRS", "")
        self.excluded_pairs |= {
            s.strip().upper() for s in extra.split(",") if s.strip()
        }

        # Stablecoins to exclude
        self.stable_coins = {
            "USDT", "USDC", "BUSD", "DAI", "TUSD", "USDP", "USDD",
            "FDUSD", "PYUSD", "GUSD", "FRAX", "LUSD", "SUSD", "EURC",
            "EURS", "EURT", "XAUT", "PAXG"
        }

        self._sanitize()

    def _sanitize(self):
        """Clamp nonsensical env values to safe ranges so a typo cannot make
        the bot reject every symbol, place a zero-distance stop, or divide by
        zero deep inside an indicator."""
        def fix(attr, ok, fallback, why):
            value = getattr(self, attr)
            if not ok(value):
                logger.warning("Invalid %s=%r (%s) — using %r",
                               attr, value, why, fallback)
                setattr(self, attr, fallback)

        fix("top_n_coins", lambda v: 1 <= v <= 250, 100, "must be 1..250")
        fix("max_signals_per_scan", lambda v: v >= 0, 20,
            "must be >= 0")
        fix("supertrend_atr_period", lambda v: v >= 1, 10, "must be >= 1")
        fix("supertrend_multiplier", lambda v: v > 0, 3.5, "must be > 0")
        fix("ema_filter_period", lambda v: v >= 1, 200, "must be >= 1")
        fix("trail_atr_mult", lambda v: v > 0, 2.75, "must be > 0")
        fix("initial_stop_atr_mult", lambda v: v > 0, 3.0, "must be > 0")
        fix("trail_start_r", lambda v: v >= 0, 0.5,
            "must be >= 0 (0 = trail immediately)")
        fix("trail_atr_period", lambda v: v >= 1, 14, "must be >= 1")
        fix("disaster_stop_mult", lambda v: v >= 0, 6.0, "must be >= 0")
        fix("disaster_stop_cap", lambda v: 0 < v <= 1.0, 0.10,
            "must be in (0, 1] (fraction of entry)")
        fix("atr_min_pct", lambda v: v >= 0, 0.4, "must be >= 0")
        fix("atr_max_pct", lambda v: v >= 0, 3.0, "must be >= 0")
        if self.atr_max_pct <= self.atr_min_pct:
            logger.warning("ATR_MAX_PCT (%g) must exceed ATR_MIN_PCT (%g) "
                           "— swapping/expanding the band",
                           self.atr_max_pct, self.atr_min_pct)
            lo, hi = sorted((self.atr_min_pct, self.atr_max_pct))
            self.atr_min_pct, self.atr_max_pct = lo, (hi if hi > lo else lo + 1.0)
        fix("time_stop_bars", lambda v: v >= 1, 60, "must be >= 1")
        fix("time_stop_long_bars", lambda v: v >= 1, 144, "must be >= 1")
        fix("short_adx_max", lambda v: 0 <= v <= 100, 30.0,
            "must be in [0, 100] (100 disables)")
        fix("short_atr_min_pct",
            lambda v: math.isfinite(v) and v >= 0, 2.2,
            "must be >= 0 (fraction of price; 0 disables)")
        fix("long_min_range_atr",
            lambda v: math.isfinite(v) and v >= 0, 0.8,
            "must be >= 0 (0 disables)")
        fix("short_min_ret20",
            lambda v: math.isfinite(v) and v >= -1.0, -0.12,
            "must be finite and >= -1.0 (fraction; -1 disables)")
        fix("breadth_threshold", lambda v: 0 <= v <= 1, 0.3,
            "must be in [0, 1]")
        fix("breadth_gate", lambda v: 0 <= v <= 1, 0.0,
            "must be in [0, 1]")
        fix("btc_rsi_long_min", lambda v: 0 <= v <= 100, 70.0,
            "must be in [0, 100]")
        fix("long_max_ema_dist",
            lambda v: math.isfinite(v) and v >= 0, 0.15,
            "must be >= 0 (fraction above EMA200; use 999 to disable)")
        fix("short_btc_ret60_max",
            lambda v: math.isfinite(v) and v > -1, 0.02,
            "must be finite and > -1 (use 999 to disable)")
        fix("entry_max_age_min", lambda v: v >= 0, 30, "must be >= 0")
        fix("rs_filter_ema", lambda v: v >= 0, 50,
            "must be >= 0 (0 disables the RS tier)")
        fix("rs_strong_long_risk", lambda v: 0 < v <= 1, 0.5,
            "must be in (0, 1]")
        fix("execution_margin_usdt", lambda v: v > 0, 4.0, "must be > 0")
        fix("execution_max_positions", lambda v: v >= 0, 25, "must be >= 0")
        fix("risk_pct_full",
            lambda v: math.isfinite(v) and 0 < v <= 0.10, 0.005,
            "must be in (0, 0.10]")
        fix("risk_pct_half",
            lambda v: math.isfinite(v) and 0 < v <= 0.10, 0.0025,
            "must be in (0, 0.10]")
        if self.risk_pct_half > self.risk_pct_full:
            logger.warning("RISK_PCT_HALF (%g) exceeds RISK_PCT_FULL (%g) - "
                           "using half of full", self.risk_pct_half,
                           self.risk_pct_full)
            self.risk_pct_half = self.risk_pct_full * 0.5
        fix("execution_equity_override",
            lambda v: math.isfinite(v) and v >= 0, 0.0,
            "must be >= 0 (0 = fetch account equity live)")
        fix("candle_fetch_limit", lambda v: 100 <= v <= 999, 600,
            "must be 100..999 closed+live bars")
        fix("min_history_bars", lambda v: 1 <= v <= self.candle_fetch_limit,
            self.candle_fetch_limit,
            "must be 1..CANDLE_FETCH_LIMIT")
        fix("signal_cooldown_hours", lambda v: v >= 0, 4, "must be >= 0")
        fix("max_open_positions", lambda v: v >= 0, 10, "must be >= 0")
        fix("orphan_alert_days", lambda v: v >= 0, 3, "must be >= 0")
        fix("fetch_workers", lambda v: 1 <= v <= 32, 8, "must be 1..32")
        fix("api_port", lambda v: 1 <= v <= 65535, 8001, "must be 1..65535")
        if not self.api_host:
            self.api_host = "127.0.0.1"
        if not self.futures_base_url:
            logger.warning("Empty FUTURES_BASE_URL — using Binance mainnet")
            self.futures_base_url = "https://fapi.binance.com"
        # EMA-cross strategy knobs
        if self.ema_cross_fast < 1 or self.ema_cross_slow < 2 or \
                self.ema_cross_fast >= self.ema_cross_slow:
            logger.warning("Invalid EMA_CROSS_FAST/SLOW (%s/%s) — using 20/55",
                           self.ema_cross_fast, self.ema_cross_slow)
            self.ema_cross_fast, self.ema_cross_slow = 20, 55
        fix("ema_cross_atr_period", lambda v: v >= 1, 14, "must be >= 1")
        fix("ema_cross_stop_atr_mult", lambda v: v > 0, 2.0, "must be > 0")
        fix("ema_cross_stop_min_pct", lambda v: v >= 0, 0.005, "must be >= 0")
        fix("ema_cross_max_signals_per_scan", lambda v: v >= 0, 10,
            "must be >= 0")
        fix("ema_cross_trend_ema", lambda v: v >= 0, 200,
            "must be >= 0 (0 disables)")
        fix("ema_cross_vol_mult", lambda v: v >= 0, 1.2, "must be >= 0")
        fix("ema_cross_atr_max_pct", lambda v: v >= 0, 5.0,
            "must be >= 0 (0 disables)")
        fix("ema_cross_cross_ret_max", lambda v: v >= 0, 0.15,
            "must be >= 0 (0 disables)")
        fix("ema_cross_confirm_bars", lambda v: v >= 0, 1, "must be >= 0")
        if self.ema_cross_min_bars < 1:
            self.ema_cross_min_bars = max(
                1, max(self.ema_cross_slow * 3,
                       self.ema_cross_trend_ema * 3, 120))
        if self.ema_cross_min_bars > self.candle_fetch_limit:
            logger.warning("EMA_CROSS_MIN_BARS (%d) exceeds CANDLE_FETCH_LIMIT "
                           "(%d) — clamping", self.ema_cross_min_bars,
                           self.candle_fetch_limit)
            self.ema_cross_min_bars = self.candle_fetch_limit

    @staticmethod
    def _get_bool(name: str, default: bool) -> bool:
        raw = os.getenv(name)
        if raw is None:
            return default
        return raw.strip().lower() in ("1", "true", "yes", "on")

    @staticmethod
    def _get_int(name: str, default: int) -> int:
        try:
            return int(os.getenv(name, str(default)))
        except ValueError:
            logger.warning(f"Invalid {name}, using default {default}")
            return default

    @staticmethod
    def _get_float(name: str, default: float) -> float:
        try:
            return float(os.getenv(name, str(default)))
        except ValueError:
            logger.warning(f"Invalid {name}, using default {default}")
            return default

    def validate(self) -> bool:
        if not self.telegram_token:
            print("ERROR: Missing TELEGRAM_BOT_TOKEN in .env")
            return False
        if not self.telegram_chat_id:
            print("ERROR: Missing TELEGRAM_CHAT_ID in .env")
            return False
        print("Config validated successfully")
        return True
