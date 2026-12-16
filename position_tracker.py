"""
Virtual position tracker for the 4H Supertrend trend-ride strategy.

Mirrors the backtest engine's exit logic exactly (closed candles only):
  - stop: chandelier. Round-6 default (REPORT §6h) evaluates it on bar
    CLOSES (STOP_TRIGGER_MODE=close — a wick through the level does not
    exit) and ratchets from the CURRENT ATR(TRAIL_ATR_PERIOD) each bar
    (TRAIL_ATR_MODE=rolling) instead of the ATR frozen at entry. The legacy
    intrabar wick trigger and frozen-ATR ratchet remain available via .env.
    While in close mode a STATIC disaster stop (DISASTER_STOP_MULT xATR,
    capped) rests on the exchange — the chandelier itself only exists at
    scan time.
  - flip: opposite Supertrend flip on a closed candle -> exit at next open
  - time: 42 bars (7 days) after entry -> exit at that bar's close

Positions survive restarts (data/positions.json); exit checks re-simulate
from the entry bar so downtime never skips an exit.
"""

import json
import os
import time
import logging
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

logger = logging.getLogger(__name__)

# Paths are env-overridable so the regression suite can sandbox them; the
# production bot never sets these vars and uses the absolute defaults
# (relative paths silently created a fresh empty book when the bot was
# started from another working directory).
_PROJECT_DIR = Path(__file__).parent
POSITIONS_FILE = os.getenv(
    "POSITIONS_FILE", str(_PROJECT_DIR / "data" / "positions.json"))
TRADES_FILE = os.getenv(
    "TRADES_FILE", str(_PROJECT_DIR / "data" / "trade_history.json"))

# round-trip cost assumption from the backtest (fees + slippage)
COST_RT = 0.0016


class PositionTracker:
    def __init__(self, config):
        self.config = config
        self.positions = self._load(POSITIONS_FILE, {})
        self.history = self._load(TRADES_FILE, [])

    @staticmethod
    def _load(path, default):
        """Load state. A file that EXISTS but cannot be parsed/read is FATAL:
        returning {} used to make the next _save overwrite the real book with
        an empty one. Missing file = clean first run = default."""
        if not os.path.exists(path):
            return default
        try:
            with open(path, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception as e:
            backup = f"{path}.corrupted"
            try:
                import shutil
                shutil.copy2(path, backup)
                logger.warning(f"Backed up unreadable {path} to {backup}")
            except Exception:
                logger.exception(f"Could not back up unreadable {path}")
            raise RuntimeError(
                f"{path} exists but could not be loaded ({e}) — refusing to "
                f"start on default state. Fix or remove the file "
                f"(backup: {backup}).") from e

    @staticmethod
    def _save(path, data):
        """Atomic save (tmp + replace) with 3 attempts — os.replace on
        Windows throws PermissionError when antivirus/sync tools hold the
        target, so a single shot periodically lost state. Raises after the
        last attempt so the caller can resync memory with disk."""
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        tmp = path + '.tmp'
        last_exc = None
        for attempt in range(3):
            try:
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump(data, f, indent=2)
                os.replace(tmp, path)  # atomic
                return
            except Exception as e:
                last_exc = e
                logger.error(f"Save attempt {attempt + 1}/3 failed for "
                             f"{path}: {e}")
                time.sleep(0.5 * attempt)
        raise IOError(f"Failed to save {path} after 3 attempts: {last_exc}")

    # ─── entries ────────────────────────────────────────────────────────

    def open_position(self, signal: dict) -> dict | None:
        """Open a virtual position for an entry signal. One position per
        symbol. Returns the position or None if one already exists."""
        symbol = signal['symbol']
        if symbol in self.positions:
            logger.debug(f"Position already open for {symbol}, skipping entry")
            return None

        interval = signal.get('interval', '4h')
        flip_open = pd.Timestamp(signal['flip_candle_open'])
        entry_bar_open = flip_open + pd.Timedelta(interval)

        pos = {
            'symbol': symbol,
            'direction': signal['direction'],
            'entry': signal['price'],
            'atr_entry': signal['atr'],
            'entry_bar_open': entry_bar_open.isoformat(),
            'entry_time': signal['detected_at'],
            'entry_signal_id': signal.get('id'),
            'interval': interval,
            'risk_level': signal.get('risk_level', 'full'),
            # RS-vs-BTC tier at entry (round-7): the executor halves margin
            # for strong-RS longs; persisted so restarts keep attribution.
            'rs_ok': signal.get('rs_ok'),
            'breadth_at_entry': signal.get('breadth'),
            'initial_stop': signal.get('initial_stop'),
            'trail_stop': signal.get('initial_stop'),
            'strategy': signal.get('strategy', 'st_trail_v2'),
            # Round-9: longs may run to the longer time stop while shorts
            # keep the tighter TIME_STOP_BARS wall. Stored as the effective
            # per-position value so older snapshots keep their own rule.
            'params': {
                'st_atr_period': self.config.supertrend_atr_period,
                'st_multiplier': self.config.supertrend_multiplier,
                'trail_atr_mult': self.config.trail_atr_mult,
                'trail_start_r': self.config.trail_start_r,
                'initial_stop_atr_mult': self.config.initial_stop_atr_mult,
                'time_stop_bars': (
                    getattr(self.config, 'time_stop_long_bars',
                            self.config.time_stop_bars)
                    if signal['direction'] == 'BUY'
                    else self.config.time_stop_bars),
                'breadth_threshold': self.config.breadth_threshold,
                'stop_trigger_mode': self.config.stop_trigger_mode,
                'trail_atr_mode': self.config.trail_atr_mode,
                'trail_atr_period': self.config.trail_atr_period,
                'disaster_stop_mult': self.config.disaster_stop_mult,
                'disaster_stop_cap': self.config.disaster_stop_cap,
            },
        }
        if self.config.disaster_stop_mult > 0:
            # static resting disaster net (executor places this instead of
            # the chandelier in close-trigger mode): min(mult xATR, cap x
            # price) below the entry — same shape as the backtest's
            pos['disaster_stop'] = round(
                signal['price'] - (1 if signal['direction'] == 'BUY' else -1)
                * min(self.config.disaster_stop_mult * signal['atr'],
                      self.config.disaster_stop_cap * signal['price']), 10)
        self.positions[symbol] = pos
        try:
            self._save(POSITIONS_FILE, self.positions)
        except Exception:
            # Keep memory consistent with disk: a failed persist must not
            # leave a ghost position that later scans manage but restarts lose.
            self.positions.pop(symbol, None)
            logger.exception("Failed to persist new position %s — rolled back",
                             symbol)
            raise
        logger.info("Position opened: %s %s @ %s (risk %s)",
                    symbol, signal['direction'], signal['price'], pos['risk_level'])
        return pos

    def set_execution_status(self, symbol: str, opened: bool) -> None:
        """Remember whether live/dry execution actually accepted this
        virtual position. A virtual-only row must never send exchange closes
        for the symbol later (it could hit a manual position or unrelated
        orders). Saved immediately when possible; process_exits also persists
        the in-memory marker on the next scan."""
        pos = self.positions.get(symbol)
        if pos is None:
            return
        pos['execution_opened'] = bool(opened)
        try:
            self._save(POSITIONS_FILE, self.positions)
        except Exception:
            logger.exception("Failed to persist execution_opened=%s for %s "
                             "(will persist on next scan)",
                             opened, symbol)

    def set_execution_sizing(self, symbol: str, fields: dict) -> None:
        """Persist the executor's chosen sizing on the virtual position
        (mode/notional/margin/risk) so exits and the API ledger value P&L
        with the same equal-risk notional the exchange order used."""
        pos = self.positions.get(symbol)
        if pos is None:
            return
        for key in ("execution_sizing_mode", "execution_notional_usdt",
                    "execution_margin_usdt", "execution_risk_usdt"):
            if key in fields:
                pos[key] = fields[key]
        try:
            self._save(POSITIONS_FILE, self.positions)
        except Exception:
            logger.exception("Failed to persist execution sizing for %s",
                             symbol)

    # ─── exits ──────────────────────────────────────────────────────────

    def process_exits(self, market_data: dict) -> tuple[list, list]:
        """Check every open position against the newest candle data.
        Re-simulates bar by bar from the entry bar so downtime is safe.
        The replay is causal: it starts from the initial stop and ratchets
        with each bar's close, mirroring the backtest engine — it must never
        inherit a stop level ratcheted through candles the replayed bar
        predates (that logged fake stop-outs). The entry bar itself IS
        checked against the stop (entry fills at the bar's open; the
        backtest engine does the same), and flip exits never fire on the
        entry bar (engine's `i > ei` guard).
        Returns (exit events, orphan alerts) — orphan alerts fire once per
        position whose symbol has been missing from the scan universe for
        more than `orphan_alert_days` days."""
        exits = []
        orphan_alerts = []
        now_utc = pd.Timestamp.now(tz='UTC')
        orphaned = False
        history_len = len(self.history)
        for symbol in list(self.positions.keys()):
            pos = self.positions[symbol]
            d = market_data['symbols'].get(symbol)
            if d is None:
                if self._check_orphan(pos, symbol, now_utc):
                    orphan_alerts.append(self._orphan_alert(pos, symbol))
                    orphaned = True
                continue  # symbol no longer in universe; keep position
            pos['last_seen_universe'] = now_utc.isoformat()
            try:
                pos['last_price'] = float(d['df']['close'].iloc[-1])
            except (KeyError, IndexError, TypeError, ValueError):
                pass
            if pos.get('orphan_alerted'):
                # Back in the universe: arm the orphan alert for any later
                # disappearance instead of staying permanently suppressed.
                pos['orphan_alerted'] = False

            trade = self._evaluate_position(pos, d['df'])
            if trade is None:
                continue

            exits.append(trade)
            self.history.append(trade)
            del self.positions[symbol]
            logger.info("Position closed: %s %s @ %s (%s, %.2fR net)",
                        symbol, pos['direction'], trade['exit'],
                        trade['exit_reason'], trade['net_r'])

        # positions.json is saved on every scan path: exits delete entries,
        # orphan flags and last_seen stamps mutate in place. If the save
        # fails outright, reload from disk so memory matches disk again —
        # continuing on the mutated memory would mean the deleted positions
        # never get exit-checked or closed on the exchange (their disk rows
        # are still there; the next scan redoes the exits).
        try:
            self._save(POSITIONS_FILE, self.positions)
        except Exception:
            logger.exception(
                "positions.json save failed — resyncing memory from disk; "
                "%d detected exit(s) are deferred to the next scan",
                len(exits))
            self.positions = self._load(POSITIONS_FILE, {})
            del self.history[history_len:]
            raise
        if exits:
            # Attribution only: a failure here must NOT abort the scan —
            # positions.json is already saved, so raising would leave the
            # exchange side of `exits` never closed.
            try:
                self._save(TRADES_FILE, self.history)
            except Exception:
                logger.critical(
                    "trade_history.json save failed — %d closed trade(s) "
                    "exist only in memory until the next successful save",
                    len(self.history) - history_len)
        return exits, orphan_alerts

    @staticmethod
    def _atr_series(df, period: int) -> pd.Series:
        """Wilder ATR over the replay frame — same formula as the backtest's
        indicators.atr. The rolling chandelier needs the CURRENT ATR at every
        bar; the scanner's df carries only the Supertrend's shorter-period
        ATR column, so the round-6 trail period is computed here."""
        high, low, prev_close = df['high'], df['low'], df['close'].shift(1)
        tr = pd.concat([
            high - low,
            (high - prev_close).abs(),
            (low - prev_close).abs(),
        ], axis=1).max(axis=1)
        return tr.ewm(com=period - 1, adjust=False).mean()

    def _evaluate_position(self, pos: dict, df) -> dict | None:
        """Causally replay one position over closed candles (open/high/low/
        close + supertrend_dir, indexed by bar open time). Mutates `pos`:
        anchors the entry to the entry bar's open (once), backfills the
        disaster stop on pre-round-6 positions, and persists the ratcheted
        trail_stop / trail_stop_asof when still open. Returns the trade
        record if an exit fired, else None (position stays open).

        The replay starts from the initial stop and ratchets bar by bar so
        each bar is judged against the stop level that existed at that bar —
        never the current trail, which would inject future information.
        The config snapshot stored in pos['params'] wins over the current
        config so later tuning cannot rewrite an already-open position's
        exits (legacy rows without params fall back to config).
        """
        params = pos.get('params') or {}

        def _p(name: str, fallback):
            value = params.get(name)
            return fallback if value is None else value

        direction = 1 if pos['direction'] == 'BUY' else -1
        trail_mult = float(_p('trail_atr_mult', self.config.trail_atr_mult))
        # Legacy rows (params without trail_start_r) keep the old immediate
        # ratchet (0.0); new positions snapshot the configured delay.
        trail_start_r = float(_p('trail_start_r', 0.0))
        init_mult = float(_p('initial_stop_atr_mult',
                             self.config.initial_stop_atr_mult))
        time_stop = int(_p('time_stop_bars', self.config.time_stop_bars))
        close_trigger = str(_p('stop_trigger_mode',
                               self.config.stop_trigger_mode)) == 'close'
        rolling_trail = str(_p('trail_atr_mode',
                               self.config.trail_atr_mode)) == 'rolling'
        trail_atr_period = int(_p('trail_atr_period',
                                  self.config.trail_atr_period))
        disaster_mult = float(_p('disaster_stop_mult',
                                 self.config.disaster_stop_mult))
        disaster_cap = float(_p('disaster_stop_cap',
                                self.config.disaster_stop_cap))
        atr_series = self._atr_series(df, trail_atr_period) \
            if rolling_trail else None

        entry_bar_open = pd.Timestamp(pos['entry_bar_open'])
        exact_idx = df.index.get_indexer([entry_bar_open])[0]
        entry_present = exact_idx >= 0
        idx = exact_idx if entry_present else \
            df.index.get_indexer([entry_bar_open], method='bfill')[0]
        if idx < 0 or idx >= len(df):
            # entry bar not closed yet (or no candle at/after it) -> nothing
            # to check this scan
            return None

        gap = not entry_present
        # Anchor the virtual fill to the entry bar's real open. The entry
        # signal only carries the flip candle's close; the engine enters
        # at the next bar's open, so the position must be re-priced the
        # first time the entry bar shows up in fetched data (once ever —
        # the flag rides along in positions.json so restarts can't
        # re-anchor a trade that already has ratcheted stops). Skipped when
        # the entry bar has fallen out of the fetch window: bar 0 would be
        # a much later candle, not the real fill.
        if not pos.get('entry_anchored') and entry_present \
                and float(df['open'].iloc[idx]) > 0:
            anchored = float(df['open'].iloc[idx])
            pos['entry'] = anchored
            pos['initial_stop'] = round(
                anchored - direction
                * max(init_mult * pos['atr_entry'], 0.02 * anchored), 10)
            pos['entry_anchored'] = True

        entry = pos['entry']
        atr_entry = pos['atr_entry']
        init_dist = max(init_mult * atr_entry, 0.02 * entry)
        stop = entry - direction * init_dist

        # Disaster net distance is anchored to the actual entry. It was
        # originally persisted from the signal close before the entry-bar
        # open was known; re-derive it when anchoring (or when a legacy row
        # lacks a valid level) so a gap between signal and fill never leaves
        # the resting stop on the wrong side of the market.
        def _disaster_level() -> float:
            return entry - direction * min(disaster_mult * atr_entry,
                                           disaster_cap * entry)

        existing_disaster = pos.get('disaster_stop')
        disaster = None
        if close_trigger and disaster_mult > 0 and disaster_cap > 0:
            # Idempotent re-derivation from the (possibly newly anchored)
            # entry and ATR snapshot: heals rows opened before anchoring
            # recomputed the net and guarantees a resting stop on the right
            # side at the right distance.
            expected_disaster = round(_disaster_level(), 10)
            try:
                stale = (existing_disaster is None
                         or abs(float(existing_disaster) - expected_disaster)
                         > max(1e-8, abs(expected_disaster) * 1e-9))
            except (TypeError, ValueError):
                stale = True
            if stale:
                pos['disaster_stop'] = expected_disaster
            disaster = float(pos['disaster_stop'])
        elif close_trigger:
            pos.pop('disaster_stop', None)

        # Number of bars between the real entry and the first replayable
        # bar when the entry bar fell out of the fetch window. Time stops
        # and bars_held are measured from the actual entry, not from the
        # oldest candle still visible.
        held_offset = 0
        if gap and entry_present is False:
            try:
                step = (df.index[1] - df.index[0]) if len(df) > 1 else \
                    pd.Timedelta(pos.get('interval', '4h'))
                if step.total_seconds() > 0 and df.index[0] > entry_bar_open:
                    held_offset = max(0, int(round(
                        (df.index[0] - entry_bar_open) / step)))
            except (TypeError, ValueError, ZeroDivisionError):
                held_offset = 0

        # Where the causal replay starts. Normally the entry bar: replaying
        # from the initial stop reproduces the exact historical stop path.
        # If the entry bar has fallen out of the fetch window the early
        # bars can't be replayed — seed from the persisted stop instead,
        # but only judge bars after the one it was ratcheted through
        # (trail_stop_asof), which earlier scans already judged causally.
        if gap:
            seed = pos.get('trail_stop')
            if seed:
                stop = max(stop, seed) if direction == 1 else min(stop, seed)
            asof = pos.get('trail_stop_asof')
            if asof:
                asof_dt = pd.Timestamp(asof)
                if len(df) and asof_dt > df.index[-1]:
                    return None  # already judged through the newest candle
                exact_asof = df.index.get_indexer([asof_dt])[0]
                if exact_asof >= 0:
                    start = exact_asof + 1
                else:
                    nxt = df.index.get_indexer([asof_dt], method='bfill')[0]
                    start = nxt if nxt >= 0 else len(df)
            else:
                # stop history unknown — judge only the newest candle
                start = len(df) - 1
            if start >= len(df):
                return None  # nothing new to judge this scan
            start = max(start, idx)
        else:
            start = idx

        # Round-8: optionally delay chandelier ratcheting until the close has
        # moved at least trail_start_r x initial risk in favour. Before that
        # the initial stop remains the only stop; once armed it ratchets from
        # the same close (matching backtest/lab_z.simulate_symbol).
        sl_dist_frac = init_dist / entry if entry else 0.0
        trail_active = trail_start_r <= 0
        if gap and pos.get('trail_active'):
            trail_active = True

        exit_reason = None
        exit_px = None
        exit_j = None

        for j in range(start, len(df)):
            bar = df.iloc[j]
            # 0) static disaster stop (close-trigger mode): a real resting
            #    STOP_MARKET on the exchange. It fires intrabar, before the
            #    close-triggered chandelier check, and gaps fill at the open
            #    — exactly the lab_x close_disaster order. The virtual
            #    tracker must mirror it or a disaster exit on the exchange
            #    would leave a phantom position in the book.
            if disaster is not None and (
                    (direction == 1 and bar['low'] <= disaster) or
                    (direction == -1 and bar['high'] >= disaster)):
                fill = (min(bar['open'], disaster) if direction == 1
                        else max(bar['open'], disaster))
                exit_reason, exit_px, exit_j = 'stop', float(fill), j
                break
            # 1) chandelier stop. Close mode (round-6 default): only a
            #    committed CLOSE beyond the level exits — a wick through it
            #    does not. The exit fills at that close (the scan sees the
            #    closed candle and sends a market order; slippage rides in
            #    COST_RT). Wick mode (legacy): the low/high pierces
            #    intrabar, filling at the bar's open on gaps (a real
            #    stop-market contract — engine parity).
            if close_trigger:
                if (direction == 1 and bar['close'] <= stop) or \
                        (direction == -1 and bar['close'] >= stop):
                    exit_reason, exit_px, exit_j = 'stop', float(bar['close']), j
                    break
            else:
                if (direction == 1 and bar['low'] <= stop) or \
                        (direction == -1 and bar['high'] >= stop):
                    fill = min(bar['open'], stop) if direction == 1 \
                        else max(bar['open'], stop)
                    exit_reason, exit_px, exit_j = 'stop', fill, j
                    break
            # 2) opposite flip on a closed candle -> exit at next open
            #    (never on the entry bar — engine checks i > ei)
            if j > idx and bar['supertrend_dir'] == -direction:
                if j + 1 < len(df):
                    exit_reason, exit_px, exit_j = 'flip', df['open'].iloc[j + 1], j + 1
                else:
                    exit_reason, exit_px, exit_j = 'flip', bar['close'], j
                break
            # 3) time stop
            if (j - idx + held_offset) >= time_stop:
                exit_reason, exit_px, exit_j = 'time', bar['close'], j
                break
            # 4) arm the trail once the close is trail_start_r x risk in
            #    favour, then ratchet from this bar's close — rolling mode
            #    uses the CURRENT ATR, frozen mode captures entry ATR.
            if not trail_active:
                favorable = direction * (float(bar['close']) / entry - 1.0)
                if favorable >= trail_start_r * sl_dist_frac:
                    trail_active = True
            if trail_active:
                if rolling_trail:
                    atr_j = atr_series.iloc[j]
                    atr_ref = float(atr_j) if pd.notna(atr_j) and atr_j > 0 \
                        else atr_entry
                else:
                    atr_ref = atr_entry
                candidate = bar['close'] - direction * trail_mult * atr_ref
                stop = max(stop, candidate) if direction == 1 else min(stop, candidate)

        if exit_reason is None:
            # still open: persist the ratcheted stop, the bar it was
            # ratcheted through (causality anchor) and the trail-armed flag.
            pos['trail_stop'] = round(float(stop), 10)
            pos['trail_stop_asof'] = df.index[-1].isoformat()
            pos['trail_active'] = bool(trail_active)
            return None

        # Bar-open timestamps, matching the engine's entry/exit_time
        # convention (entry fills at the entry bar's open, a stop/flip/
        # time exit belongs to the bar that triggered it). bars_held is
        # relative to the first replayed bar when the entry bar has aged
        # out of the fetch window (gap case).
        entry_dt = pd.Timestamp(pos['entry_bar_open'])
        exit_dt = df.index[exit_j]
        gross = direction * (float(exit_px) / entry - 1.0)
        sl_dist = init_dist / entry
        net_r = (gross - COST_RT) / sl_dist

        return {
            'symbol': pos['symbol'],
            'direction': pos['direction'],
            'entry': entry,
            'exit': round(float(exit_px), 10),
            'exit_reason': exit_reason,
            'gross_r': round(float(gross / sl_dist), 4),
            'net_r': round(float(net_r), 4),
            'bars_held': int(exit_j - idx + held_offset),
            'entry_time': entry_dt.isoformat(),
            'exit_time': exit_dt.isoformat(),
            'entry_signal_id': pos.get('entry_signal_id'),
            'risk_level': pos.get('risk_level'),
            'rs_ok': pos.get('rs_ok'),
            'execution_opened': pos.get('execution_opened'),
            'execution_sizing_mode': pos.get('execution_sizing_mode'),
            'execution_notional_usdt': pos.get('execution_notional_usdt'),
            'execution_margin_usdt': pos.get('execution_margin_usdt'),
            'execution_risk_usdt': pos.get('execution_risk_usdt'),
            'strategy': pos.get('strategy'),
            'params': pos.get('params'),
        }

    def _check_orphan(self, pos: dict, symbol: str, now_utc: pd.Timestamp) -> bool:
        """True if this position has been missing from the universe for more
        than orphan_alert_days and hasn't been flagged yet."""
        if pos.get('orphan_alerted'):
            return False
        last_seen = pos.get('last_seen_universe') or pos.get('entry_time')
        try:
            last_dt = pd.Timestamp(last_seen)
            if last_dt.tzinfo is None:
                last_dt = last_dt.tz_localize('UTC')
            else:
                last_dt = last_dt.tz_convert('UTC')
        except (ValueError, TypeError):
            return False
        days_missing = (now_utc - last_dt).total_seconds() / 86400.0
        if days_missing < self.config.orphan_alert_days:
            return False
        pos['orphan_alerted'] = True
        logger.warning(
            "Orphaned position: %s %s unseen in scan universe for %.1f days "
            "(no exit checks possible until it returns)",
            symbol, pos['direction'], days_missing,
        )
        return True

    @staticmethod
    def _orphan_alert(pos: dict, symbol: str) -> dict:
        return {
            'symbol': symbol,
            'direction': pos['direction'],
            'entry': pos.get('entry'),
            'entry_time': pos.get('entry_time'),
            'last_seen_universe': pos.get('last_seen_universe'),
        }

    def get_open_positions(self) -> list:
        return list(self.positions.values())

    def get_trade_history(self) -> list:
        return self.history
