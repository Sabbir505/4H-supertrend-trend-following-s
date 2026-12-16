"""
Signal Tracker
- Persists detected signals (every strategy) to signals.json
- Deduplicates alerts within a cooldown window
- Archives signals to data/signals/ by year/month/week
"""

import json
import os
import time
import logging
from datetime import datetime, timedelta, timezone
from collections import defaultdict
from pathlib import Path

logger = logging.getLogger(__name__)

# Paths are env-overridable so the regression suite can sandbox them; the
# defaults are anchored to this file's directory so starting the bot from
# another working directory can't create a fresh empty book.
_PROJECT_DIR = Path(__file__).parent
SIGNALS_FILE = os.getenv(
    "SIGNALS_FILE", str(_PROJECT_DIR / "signals.json"))
DATA_DIR = os.getenv(
    "SIGNALS_DATA_DIR", str(_PROJECT_DIR / "data" / "signals"))


class SignalTracker:
    def __init__(self, config):
        self.config = config
        self.signals = self._load()

    def _load(self) -> list:
        """Load signals. A file that EXISTS but cannot be parsed/read is
        FATAL: returning [] used to make the next _save overwrite the real
        signal history with an empty one. Missing file = clean first run."""
        if not os.path.exists(SIGNALS_FILE):
            return []
        try:
            with open(SIGNALS_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception as e:
            backup_name = f"signals_corrupted_{int(time.time())}.json"
            try:
                import shutil
                shutil.copy2(SIGNALS_FILE, backup_name)
                logger.warning(f"Backed up unreadable {SIGNALS_FILE} to "
                               f"{backup_name}")
            except Exception:
                logger.exception(f"Could not back up unreadable {SIGNALS_FILE}")
            raise RuntimeError(
                f"{SIGNALS_FILE} exists but could not be loaded ({e}) — "
                f"refusing to start on empty state. Fix or remove the file "
                f"(backup: {backup_name}).") from e

    def _save(self):
        """Save signals atomically (tmp file + replace, so a crash mid-write
        can never leave a truncated signals.json), then split files."""
        tmp = SIGNALS_FILE + '.tmp'
        saved = False
        for attempt in range(3):
            try:
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump(self.signals, f, indent=2)
                os.replace(tmp, SIGNALS_FILE)
                saved = True
                break
            except Exception as e:
                logger.error(f"Save attempt {attempt+1} failed: {e}")
                time.sleep(0.5 * attempt)

        if not saved:
            logger.critical(f"All 3 save attempts failed for signals.json — {len(self.signals)} signals at risk")
            raise IOError(f"Failed to save signals after 3 attempts. Signals may be lost on restart.")

        self._save_to_split_files()

    def _save_to_split_files(self):
        """Save signals to year/month/week split files."""
        grouped = defaultdict(list)

        for sig in self.signals:
            detected_at = sig.get('detected_at')
            if not detected_at:
                continue
            try:
                dt = datetime.fromisoformat(detected_at)
                year = dt.year
                month = dt.month
                week = dt.isocalendar()[1]
                key = f"{year}/{month}/week_{week}"
                grouped[key].append(sig)
            except Exception:
                continue

        failed = []
        for key, sigs in grouped.items():
            dir_path = os.path.join(DATA_DIR, *key.split('/')[:-1])
            file_path = os.path.join(DATA_DIR, key + '.json')
            tmp_path = file_path + '.tmp'
            try:
                os.makedirs(dir_path, exist_ok=True)
                # Atomic per-week write: the API reads these files directly
                # while the bot is running, and a truncated archive used to
                # make a whole week of signals disappear from the dashboard.
                last_exc = None
                for attempt in range(3):
                    try:
                        with open(tmp_path, 'w', encoding='utf-8') as f:
                            json.dump(sigs, f, indent=2)
                            f.flush()
                            os.fsync(f.fileno())
                        os.replace(tmp_path, file_path)
                        last_exc = None
                        break
                    except OSError as e:
                        last_exc = e
                        time.sleep(0.15 * (attempt + 1))
                if last_exc is not None:
                    raise last_exc
            except Exception as e:
                failed.append(key)
                logger.error(f"Failed to save split file {key}: {e}")
        if failed:
            # signals.json is already saved (authoritative); log loudly so a
            # stale archive is visible, and let API's merge cover it.
            logger.critical(
                "Split archive save failed for %d week(s): %s — signals.json "
                "remains authoritative", len(failed), ", ".join(failed))

    def _parse_utc(self, iso_str: str):
        """Parse an ISO datetime string to a timezone-aware UTC datetime."""
        try:
            dt = datetime.fromisoformat(iso_str)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except (ValueError, TypeError):
            return None

    @staticmethod
    def _strategy(signal: dict) -> str:
        """Each strategy is its own signal stream: one 4H close can produce
        an ST flip AND an EMA cross for the same symbol, and neither may
        suppress the other. Rows written before the strategy field existed
        are ST by definition."""
        return signal.get('strategy') or 'st_trail_v2'

    def _is_duplicate(self, signal: dict) -> bool:
        """Check if a signal is a duplicate of an already-recorded one.

        Signals carrying a 'candle_time' (the flip candle's close time) are
        deduplicated by event: the same candle must never alert twice from
        the same strategy.

        Other signals are deduplicated by (strategy, symbol, direction) within the
        cooldown window.
        """
        symbol = signal['symbol']
        direction = signal['direction']
        strategy = self._strategy(signal)

        candle_time = signal.get('candle_time')
        if candle_time:
            for sig in self.signals:
                if (
                    sig.get('symbol') == symbol
                    and sig.get('direction') == direction
                    and sig.get('candle_time') == candle_time
                    and self._strategy(sig) == self._strategy(signal)
                ):
                    # A recorded but never-alerted signal means the Telegram
                    # send failed — allow the retry instead of suppressing it.
                    if sig.get('alerted', False):
                        logger.debug(
                            f"Dup: {symbol} {direction} — candle "
                            f"{candle_time} already alerted"
                        )
                        return True
                    logger.info(
                        f"Retry: {symbol} {direction} candle {candle_time} "
                        f"recorded but never alerted"
                    )
                    return False

        cooldown_hours = self.config.signal_cooldown_hours

        detected_at = self._parse_utc(signal.get('detected_at', ''))
        if detected_at is None:
            return False

        cutoff = detected_at - timedelta(hours=cooldown_hours)

        for sig in self.signals:
            if sig.get('symbol') != symbol:
                continue
            if sig.get('direction') != direction:
                continue
            if self._strategy(sig) != strategy:
                continue
            existing_dt = self._parse_utc(sig.get('detected_at', ''))
            if existing_dt is not None and existing_dt >= cutoff:
                return True

        return False

    def record_signal(self, signal: dict) -> bool:
        """
        Record a signal. Returns True if it's new and should be alerted,
        False if it's a duplicate within the cooldown window.
        """
        # Generate deterministic ID
        try:
            detected_at = datetime.fromisoformat(signal['detected_at'])
            ts_ms = int(detected_at.timestamp() * 1000)
        except (ValueError, TypeError):
            ts_ms = int(time.time() * 1000)

        signal['id'] = f"{signal['symbol']}_{signal['interval']}_{ts_ms}"

        if self._is_duplicate(signal):
            logger.debug(
                f"Dup: {signal['symbol']} {signal['direction']} "
                f"({signal['interval']}) — within cooldown"
            )
            return False

        if 'alerted' not in signal:
            signal['alerted'] = False

        # Retry path: a recorded-but-unalerted row for the same flip candle
        # means the previous Telegram send failed. Replace it in place
        # (keeping its id, so positions referencing entry_signal_id stay
        # resolvable) instead of appending a duplicate row. NOTE: this only
        # fires when the same flip candle is re-detected — i.e. the bot
        # restarts before that candle leaves the scan window; a routine
        # next-scan retry is impossible because each scan only sees its own
        # newest candle.
        candle_time = signal.get('candle_time')
        if candle_time:
            for i, sig in enumerate(self.signals):
                if (sig.get('symbol') == signal['symbol']
                        and sig.get('direction') == signal['direction']
                        and sig.get('candle_time') == candle_time
                        and self._strategy(sig) == self._strategy(signal)
                        and not sig.get('alerted', False)):
                    signal['id'] = sig.get('id', signal['id'])
                    self.signals[i] = signal
                    self._save()
                    logger.info(
                        f"Retry recorded: {signal['symbol']} "
                        f"{signal['direction']} ({signal['interval']}) "
                        f"@ {signal['price']}"
                    )
                    return True

        self.signals.append(signal)
        self._save()
        logger.info(
            f"New signal: {signal['symbol']} {signal['direction']} "
            f"({signal['interval']}) @ {signal['price']}"
        )
        return True

    def mark_alerted(self, signal_id: str):
        """Mark a signal as having been alerted via Telegram."""
        for sig in self.signals:
            if sig.get('id') == signal_id:
                sig['alerted'] = True
        self._save()

    def get_recent(self, hours: int = 24) -> list:
        """Get signals from the last N hours."""
        cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
        recent = []
        for sig in self.signals:
            dt = self._parse_utc(sig.get('detected_at', ''))
            if dt is not None and dt >= cutoff:
                recent.append(sig)
        return recent

    def get_all(self) -> list:
        """Get all recorded signals."""
        return self.signals
