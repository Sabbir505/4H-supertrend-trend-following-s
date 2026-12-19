"""
Supertrend Trend-Ride Signal Bot
Scans top 100 coins by volume and market cap for 4H Supertrend flip entries
(longs above EMA200, shorts gated by BTC's Supertrend regime), manages virtual
positions with a chandelier ATR trail, flip exits and a directional time stops (144-bar long / 60-bar short),
and scales position risk by market breadth/RS tiers. Sends alerts to Telegram.
"""

import schedule
import time
import math
import logging
import subprocess
import sys
import os
import json
import threading
import importlib.util
import atexit
from logging.handlers import RotatingFileHandler
from pathlib import Path
from datetime import datetime, timezone
from scanner import CryptoScanner
from ema_cross import EmaCrossScanner
from telegram_bot import TelegramBot
from signal_tracker import SignalTracker
from position_tracker import PositionTracker
from executor import FuturesExecutor
from config import Config

LAST_RUN_FILE = Path(__file__).parent / "data" / "scanner_last_run.json"
# All bot state must anchor here: relative paths created a fresh empty book
# (bot.lock, bot.log, positions.json, signals.json) whenever the process was
# started from a different working directory, e.g. by Task Scheduler.
PROJECT_DIR = Path(__file__).parent


_last_run_lock = threading.Lock()


def _write_last_run(scan_type: str):
    """Write one heartbeat entry atomically (lock + temp + replace) so the
    ST and EMA passes cannot lose each other's key or leave a torn JSON file
    for /api/health to read."""
    try:
        LAST_RUN_FILE.parent.mkdir(parents=True, exist_ok=True)
        with _last_run_lock:
            data = {}
            if LAST_RUN_FILE.exists():
                try:
                    with open(LAST_RUN_FILE, 'r', encoding='utf-8') as f:
                        loaded = json.load(f)
                    if isinstance(loaded, dict):
                        data = loaded
                except Exception:
                    pass
            data[scan_type] = datetime.now(timezone.utc).isoformat()
            tmp = LAST_RUN_FILE.with_suffix(".json.tmp")
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(data, f, indent=2)
                f.flush()
                os.fsync(f.fileno())
            last_exc = None
            for attempt in range(3):
                try:
                    os.replace(tmp, LAST_RUN_FILE)
                    last_exc = None
                    break
                except OSError as e:
                    last_exc = e
                    time.sleep(0.15 * (attempt + 1))
            if last_exc is not None:
                raise last_exc
    except Exception as e:
        logger.warning(f"Failed to write last run heartbeat: {e}")


def _read_last_run(scan_type: str):
    """Read the last run timestamp for a scan type, or None."""
    try:
        with open(LAST_RUN_FILE, 'r', encoding='utf-8') as f:
            raw = json.load(f).get(scan_type)
        return datetime.fromisoformat(raw) if raw else None
    except Exception:
        return None

# Process lock to prevent duplicate instances
LOCK_FILE = str(PROJECT_DIR / "bot.lock")
_lock_file = None


def _pid_is_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == 'win32':
        import ctypes
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return False
            return exit_code.value == 259  # STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)   # closed exactly once
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def acquire_lock():
    """Acquire an exclusive PID lock (O_EXCL create) to prevent multiple bot
    instances. Stale lock files from a dead process are reclaimed safely;
    the old check-then-open let two simultaneous starts both proceed."""
    global _lock_file
    for attempt in range(3):
        try:
            fd = os.open(LOCK_FILE, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            _lock_file = os.fdopen(fd, 'w')
            _lock_file.write(f"{os.getpid()}\n")
            _lock_file.flush()
            return True
        except FileExistsError:
            try:
                with open(LOCK_FILE, 'r') as f:
                    pid = int(f.read().strip())
            except (ValueError, OSError):
                pid = None
            if pid is not None and _pid_is_alive(pid):
                return False
            # Stale lock: remove it and race for the exclusive create again.
            try:
                os.remove(LOCK_FILE)
            except FileNotFoundError:
                continue
            except OSError as e:
                logger.error("Failed to remove stale lock %s: %s",
                             LOCK_FILE, e)
                return False
        except Exception as e:
            logger.error(f"Failed to acquire lock: {e}")
            return False
    return False


def release_lock():
    """Release the process lock on exit (only if it still holds our PID)."""
    global _lock_file
    if _lock_file:
        try:
            _lock_file.close()
            _lock_file = None
            if os.path.exists(LOCK_FILE):
                try:
                    with open(LOCK_FILE, 'r') as f:
                        owner = int(f.read().strip())
                except (ValueError, OSError):
                    owner = None
                if owner == os.getpid():
                    os.remove(LOCK_FILE)
        except Exception:
            pass


# Fix for Windows UTF-8 encoding issues in logging
if sys.platform == 'win32':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    handlers=[
        RotatingFileHandler(str(PROJECT_DIR / 'bot.log'), encoding='utf-8',
                            maxBytes=5_000_000, backupCount=3),
        logging.StreamHandler(sys.stdout)
    ]
)
logger = logging.getLogger(__name__)

config = Config()
scanner = CryptoScanner(config)
# Second strategy: 4H EMA 20/55 crossover. Signal-only (no virtual position,
# no order) — see ema_cross.py for why it must not share the ST exit engine.
ema_scanner = EmaCrossScanner(config, scanner) if config.ema_cross_enabled else None
signal_tracker = SignalTracker(config)
position_tracker = PositionTracker(config)
# The weekly digest lists open positions, so the tracker must be passed
# explicitly — the scanner doesn't own it.
telegram = TelegramBot(config, scanner, position_tracker=position_tracker)
# Live execution (off/dry/live — see EXECUTION_MODE in .env). Methods are
# safe no-ops when the mode is off; never raise into the scan loop.
# symbol_mapper translates spot-named signals to their futures contracts
# (PEPEUSDT -> 1000PEPEUSDT @ 1000x price) — without it 1000x symbols
# never trade while their alerts read as tradable.
executor = FuturesExecutor(config, telegram=telegram,
                           symbol_mapper=scanner.get_futures_contract)

# ─── Web Server Processes ────────────────────────────────────────────────────
_backend_proc = None
_frontend_proc = None
# Child process output must not go to DEVNULL: uvicorn access logs and Next
# errors are the only visibility into these servers (bot.log only has the
# scanner). Files are opened append-only and closed in stop_servers().
_proc_log_handles = []


def _open_proc_log(name: str):
    """Open an append-only log file for a child process's stdout/stderr."""
    path = Path(__file__).parent / name
    handle = open(path, "ab")
    _proc_log_handles.append(handle)
    return handle


def _close_proc_logs():
    while _proc_log_handles:
        try:
            _proc_log_handles.pop().close()
        except Exception:
            pass


def _find_executable(name, npm_path=None):
    """Find an executable in PATH, with optional fallback path."""
    import shutil
    exe_path = shutil.which(name)
    if exe_path:
        return exe_path
    if npm_path and os.path.exists(npm_path):
        return npm_path
    return None


def start_backend():
    """Start the FastAPI backend server in a background process."""
    global _backend_proc
    if _backend_proc is not None:
        logger.info("Backend already running (PID: %s)", _backend_proc.pid)
        return _backend_proc

    if not importlib.util.find_spec("uvicorn"):
        logger.warning("Backend not started: uvicorn package is not installed.")
        return None

    logger.info("Starting backend server on http://%s:%s ...",
                config.api_host, config.api_port)
    host = config.api_host
    if host not in ("127.0.0.1", "localhost") and \
            not os.getenv("API_TOKEN", "").strip():
        logger.error("API_HOST=%s refuses to start without API_TOKEN (the "
                     "API serves balance/positions/PnL and has no other "
                     "auth) — falling back to 127.0.0.1", host)
        host = "127.0.0.1"
    cmd = [
        sys.executable, "-m", "uvicorn",
        "api_server:app",
        "--host", host,
        "--port", str(config.api_port),
        # no --reload: this is a long-running service, not a dev session
    ]
    try:
        _backend_proc = subprocess.Popen(
            cmd,
            stdout=_open_proc_log("backend_api.log"),
            stderr=subprocess.STDOUT,
            cwd=str(Path(__file__).parent)
        )
    except Exception as e:
        logger.error("Backend failed to start: %s", e)
        return None

    logger.info("Backend started (PID: %s)", _backend_proc.pid)
    time.sleep(2)
    return _backend_proc


def start_frontend():
    """Start the Next.js frontend dev server in a background process."""
    global _frontend_proc
    if _frontend_proc is not None:
        logger.info("Frontend already running (PID: %s)", _frontend_proc.pid)
        return _frontend_proc

    frontend_dir = Path(__file__).parent / "frontend"
    if not (frontend_dir / "package.json").exists():
        logger.warning("Frontend directory not found, skipping frontend start.")
        return None

    npm_exe = _find_executable("npm")
    if not npm_exe:
        logger.warning("Frontend not started: npm is not installed or not in PATH.")
        return None

    # next.config.ts uses output: "export" + distDir: "dist", so a production
    # build is a STATIC EXPORT in frontend/dist — `next start` cannot serve it.
    # Serve the export with Python's static server (trailingSlash config means
    # directory URLs resolve to index.html). NEXT_PUBLIC_API_URL is inlined at
    # build time (frontend/.env.local points it at the local API); without an
    # export we fall back to the dev server, which inlines the env var below.
    if (frontend_dir / "dist" / "index.html").exists():
        logger.info("Serving frontend static export on http://localhost:3001 ...")
        # serve.py is python -m http.server plus the things a static export
        # needs: woff2 font types (so preloaded fonts are not fetched twice),
        # threaded requests and cache headers (immutable hashed assets,
        # no-cache HTML so a fresh build shows up on reload).
        cmd = [sys.executable, str(frontend_dir / "serve.py"),
               "--port", "3001", "--bind", "127.0.0.1",
               "--directory", str(frontend_dir / "dist")]
        env = None
    else:
        logger.info("No static export found — starting frontend dev server "
                    "on http://localhost:3001 ...")
        cmd = [npm_exe, "run", "dev", "--", "--port", "3001"]
        # The frontend is a static export with no server-side proxy, so the
        # browser calls the API origin directly. NEXT_PUBLIC_ vars are inlined
        # by Next at compile time, so it must be in the env before the dev
        # server starts, not just at request time.
        env = os.environ.copy()
        env.setdefault("NEXT_PUBLIC_API_URL", f"http://localhost:{config.api_port}")
    try:
        _frontend_proc = subprocess.Popen(
            cmd,
            stdout=_open_proc_log("frontend_web.log"),
            stderr=subprocess.STDOUT,
            cwd=str(frontend_dir),
            env=env,
        )
    except Exception as e:
        logger.error("Frontend failed to start: %s", e)
        return None

    logger.info("Frontend started (PID: %s)", _frontend_proc.pid)
    time.sleep(5)
    return _frontend_proc


def stop_servers():
    """Gracefully terminate backend and frontend processes."""
    global _backend_proc, _frontend_proc
    for name, proc in [("backend", _backend_proc), ("frontend", _frontend_proc)]:
        if proc is not None:
            logger.info("Stopping %s (PID: %s)...", name, proc.pid)
            if sys.platform == 'win32':
                # terminate() only kills the launcher shell (npm.cmd/uvicorn),
                # orphaning the node/uvicorn children. Kill the whole tree.
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    capture_output=True
                )
            else:
                proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            logger.info("%s stopped.", name.capitalize())
    _backend_proc = None
    _frontend_proc = None
    _close_proc_logs()


def _drop_stale_signals(signals: list) -> list:
    """Drop signals whose candle closed more than ENTRY_MAX_AGE_MIN ago.

    A restart mid-candle (or a scan after downtime) would otherwise alert /
    enter a hours-old signal. Each scan only sees its own newest candle, so
    anything older than the limit is dropped, not deferred. Signals without
    a parseable candle_time are kept (legacy rows).
    """
    if config.entry_max_age_min <= 0 or not signals:
        return signals
    now = datetime.now(timezone.utc)
    fresh = []
    for sig in signals:
        try:
            ct = datetime.fromisoformat(sig['candle_time'])
            if ct.tzinfo is None:
                ct = ct.replace(tzinfo=timezone.utc)
        except (KeyError, ValueError, TypeError):
            fresh.append(sig)
            continue
        age_min = (now - ct).total_seconds() / 60.0
        if age_min > config.entry_max_age_min:
            logger.warning(
                "Skip stale signal %s %s: candle closed %.0f min ago "
                "(> %d min limit)",
                sig.get('symbol'), sig.get('direction'), age_min,
                config.entry_max_age_min)
            continue
        fresh.append(sig)
    return fresh


def run_scan():
    """Full 4H scan: exits first, then entries — both on closed candles."""
    logger.info("=== 4H SUPERTREND TREND-RIDE SCAN STARTED ===")

    # Open positions are ALWAYS fetched, even when their symbol fell out of
    # the top-100 universe (rank ~90-110 churns constantly): otherwise the
    # trail, flip and time-stop exits silently stop for that position. They
    # are kept out of breadth and entry checks — they are not a breadth
    # sample, and an open position must not re-trigger its own entry.
    held = {p["symbol"] for p in position_tracker.get_open_positions()}
    universe = scanner.get_combined_symbols()
    symbols = list(universe) + sorted(held - set(universe))
    market_data = scanner.prepare_market_data(symbols, config.scan_timeframe,
                                              held_symbols=held,
                                              breadth_symbols=set(universe))
    total = len(market_data['symbols'])
    if total == 0:
        logger.warning("No market data prepared — skipping scan")
        return
    logger.info(
        "Scanning %d symbols on %s (%d held) (ST ATR%d/%s, EMA%d longs, "
        "BTC-ST shorts, trail %sxATR, time stop %d short/%d long) breadth=%.2f risk=%s",
        total, config.scan_timeframe, len(held), config.supertrend_atr_period,
        config.supertrend_multiplier, config.ema_filter_period,
        config.trail_atr_mult, config.time_stop_bars,
        config.time_stop_long_bars,
        market_data['breadth'],
        'full' if market_data['breadth'] >= config.breadth_threshold else 'half',
    )

    # closes that failed on an earlier scan (network drop): the virtual
    # position is already gone, so without this the exchange side would
    # sit unmanaged until a restart
    executor.retry_pending_closes()

    # 1) manage open virtual positions (trail / flip / time-stop exits).
    # The tracker has already deleted+saved each exiting position by the
    # time we get the event, so the exchange close comes FIRST and each
    # step is individually guarded: a failure here must never prevent the
    # remaining closes (close_position registers its own pending retry).
    exits, orphan_alerts = position_tracker.process_exits(market_data)
    for trade in exits:
        try:
            executor.close_position(trade, reason=trade['exit_reason'])
        except Exception:
            logger.exception("Executor close failed for %s (stop stays in "
                             "force)", trade['symbol'])
        try:
            telegram.send_exit_alert(trade)
        except Exception:
            logger.exception("Exit alert failed for %s", trade['symbol'])
        time.sleep(0.5)
    for orphan in orphan_alerts:
        try:
            telegram.send_orphan_alert(orphan)
        except Exception:
            logger.exception("Orphan alert failed for %s", orphan['symbol'])
        time.sleep(0.5)

    # protective stops follow each scan's ratcheted trail
    for pos in position_tracker.get_open_positions():
        executor.sync_stop(pos)

    # 2) new entries on the just-closed candle. A failed BTC fetch must
    #    skip them: rs_ok would silently go False for every symbol (full
    #    margin for strong-RS longs) and the short gate would block every
    #    short — sizing/trading on partial data is worse than not trading.
    if not market_data.get('btc_ok', True):
        logger.error("BTC regime fetch failed — entries SKIPPED this scan "
                     "(exits ran normally). RS tier and the short gate "
                     "would be wrong on stale/missing BTC data.")
        try:
            telegram.send_error_alert(
                "scan: BTC fetch failed",
                RuntimeError("BTC candle fetch failed — entries skipped "
                             "this scan (exits ran normally)"))
        except Exception:
            logger.exception("Failed to send BTC-fetch error alert")
        _write_last_run("scan_4h_4h")
        return

    volume_list = scanner.get_top_100_symbols()
    marketcap_list = scanner.get_top_100_by_market_cap()
    signals = scanner.check_entries(market_data, volume_list, marketcap_list,
                                    skip_symbols=held)

    # Never execute a stale flip: a restart mid-candle (or a scan after
    # downtime) would enter an hours-old signal at market.
    signals = _drop_stale_signals(signals)

    if not signals:
        logger.info("No new 4H entries detected.")
        _write_last_run("scan_4h_4h")
        return

    logger.info("Entries detected: %d", len(signals))
    # Deterministic order, best quality first; within a tier, higher relative
    # volume first (Round-8: evidence-ranked ordering when the position cap
    # rejects same-scan candidates), then symbol.
    _quality_rank = {"A": 0, "B": 1, "C": 2, "D": 3}

    def _signal_sort_key(s: dict):
        qr = _quality_rank.get(s.get("quality", "C"), 2)
        if getattr(config, "rank_by_volume", True):
            try:
                vr = -float(s.get("vol_ratio") or 0.0)
            except (TypeError, ValueError):
                vr = 0.0
            if not math.isfinite(vr):
                vr = 0.0
            return (qr, vr, s['symbol'])
        return (qr, s['symbol'])

    signals.sort(key=_signal_sort_key)
    alerted = 0
    pending_closes = (executor.pending_close_symbols()
                      if hasattr(executor, "pending_close_symbols") else set())
    for sig in signals:
        if alerted >= config.max_signals_per_scan:
            logger.info(
                "Reached max signals per scan (%s), stopping",
                config.max_signals_per_scan,
            )
            break
        is_new = signal_tracker.record_signal(sig)
        if not is_new:
            continue

        # One bad symbol (disk hiccup, unexpected exchange payload) must not
        # abort alerting the remaining signals in this scan.
        try:
            # Telegram alerts are informational and must fire for every new
            # signal; virtual-position capacity only decides whether the bot
            # also tracks it.
            at_cap = (len(position_tracker.get_open_positions())
                      >= config.max_open_positions)
            vp_note = None
            pos = None
            if at_cap:
                vp_note = (f"not opened — max {config.max_open_positions} "
                           f"positions reached")
            elif sig['symbol'] in pending_closes:
                # A previous close for this symbol is still retrying on the
                # exchange; reopening would make that pending close target
                # the new position's quantity on the next scan.
                vp_note = ("not opened — previous close for this symbol is "
                           "still pending")
            else:
                pos = position_tracker.open_position(sig)
                if pos is None:
                    vp_note = "not opened — position already open"
                else:
                    try:
                        opened_ok = executor.open_position(pos)
                    except Exception as exc:
                        logger.exception("Executor open failed for %s",
                                         sig['symbol'])
                        opened_ok = False
                    sizing_fields = {
                        k: pos[k] for k in (
                            'execution_sizing_mode',
                            'execution_notional_usdt',
                            'execution_margin_usdt', 'execution_risk_usdt')
                        if k in pos
                    }
                    if sizing_fields:
                        position_tracker.set_execution_sizing(
                            sig['symbol'], sizing_fields)
                    if executor.enabled and not opened_ok:
                        # Remember this is a paper-only row so its later exit
                        # never sends exchange orders for an untracked symbol.
                        pos['execution_opened'] = False
                        position_tracker.set_execution_status(sig['symbol'], False)
                    if not opened_ok and executor.mode == "live":
                        vp_note = ("virtual only — executor did NOT open this "
                                   "(sizing/cap/exchange)")
            sent = telegram.send_entry_alert(sig, vp_note=vp_note)
            if sent:
                # Only mark alerted on success. NOTE: an unalerted signal is
                # NOT retried by the next routine scan — each scan only sees
                # its own candle; the retry in SignalTracker fires only if the
                # bot restarts before this flip candle leaves the scan window.
                signal_tracker.mark_alerted(sig['id'])
            else:
                logger.warning(
                    "Telegram send failed for %s %s — retry only happens if "
                    "the bot restarts on the same candle",
                    sig['symbol'], sig['direction'],
                )
            alerted += 1
            time.sleep(0.5)

            if at_cap:
                logger.warning(
                    "Max open positions (%s) reached — %s %s alerted but no "
                    "virtual position opened",
                    config.max_open_positions, sig['symbol'], sig['direction'],
                )
        except Exception as exc:
            logger.exception("Entry handling failed for %s %s",
                             sig.get('symbol'), sig.get('direction'))
            try:
                telegram.send_error_alert(
                    f"entry({sig.get('symbol')})", exc)
            except Exception:
                logger.exception("Failed to send entry error alert")
            alerted += 1

    logger.info(
        "=== 4H SUPERTREND TREND-RIDE SCAN COMPLETE ==="
    )
    # Second stop-sync pass: repairs stops placed after an entry that hit a
    # transient stop-placement failure this scan (no 4h wait for protection).
    for pos in position_tracker.get_open_positions():
        executor.sync_stop(pos)
    _write_last_run("scan_4h_4h")


def safe_run_scan():
    """Job wrapper: a failing scan must never kill the scheduler loop."""
    try:
        run_scan()
    except Exception as e:
        logger.exception("Scheduled 4H scan failed")
        try:
            telegram.send_error_alert("4H scan", e)
        except Exception:
            logger.exception("Failed to send Telegram error alert")


def run_ema_cross_scan():
    """4H EMA fast/slow crossover pass — SIGNAL ONLY.

    Records and alerts; it never touches PositionTracker or the executor
    (see ema_cross.py). Dedupe is per strategy, so an ST flip and an EMA
    cross on the same 4H close both survive.
    """
    if ema_scanner is None:
        return
    logger.info("=== 4H EMA CROSS SCAN STARTED ===")
    logger.info(
        "v2 rule: EMA %d/%d on %s, direction=%s, trend EMA%d, volume >= %sx "
        "20-bar avg, %d confirm bar(s), advisory stop %sxATR (min %s%%)",
        config.ema_cross_fast, config.ema_cross_slow, config.scan_timeframe,
        config.ema_cross_direction, config.ema_cross_trend_ema,
        config.ema_cross_vol_mult, config.ema_cross_confirm_bars,
        config.ema_cross_stop_atr_mult, config.ema_cross_stop_min_pct * 100)
    result = ema_scanner.scan(config.scan_timeframe)
    if result.get('regime') == 'bear':
        logger.info("EMA cross pass skipped: BTC below its %d EMA (gate on)",
                    config.ema_cross_trend_ema)
        _write_last_run("scan_ema_4h")
        return
    logger.info(
        "Scanned %d symbols on %s — %d cross(es) (%d after the %d-alert cap), "
        "%d without a cross, %d not evaluable",
        result['scanned'], result['interval'], result['candidates'],
        len(result['signals']), config.ema_cross_max_signals_per_scan,
        result['no_cross'], result['failed'])

    signals = _drop_stale_signals(result['signals'])
    if not signals:
        logger.info("No fresh 4H EMA crosses detected")
        _write_last_run("scan_ema_4h")
        logger.info("=== 4H EMA CROSS SCAN COMPLETE ===")
        return

    alerted = 0
    for sig in signals:
        # One bad symbol/disk hiccup must not abort the rest of the pass.
        try:
            if not signal_tracker.record_signal(sig):
                continue
            if telegram.send_ema_cross_alert(sig):
                signal_tracker.mark_alerted(sig['id'])
                alerted += 1
            else:
                logger.warning(
                    "EMA cross alert failed for %s %s — recorded, not alerted",
                    sig['symbol'], sig['direction'])
        except Exception as exc:
            logger.exception("EMA cross signal handling failed for %s %s",
                             sig.get('symbol'), sig.get('direction'))
            try:
                telegram.send_error_alert(
                    f"ema_cross({sig.get('symbol')})", exc)
            except Exception:
                logger.exception("Failed to send EMA cross error alert")
        time.sleep(0.5)   # Telegram rate limit

    logger.info("EMA cross pass complete: %d new, %d alerted",
                len(signals), alerted)
    _write_last_run("scan_ema_4h")
    logger.info("=== 4H EMA CROSS SCAN COMPLETE ===")


def safe_run_ema_cross_scan():
    """Job wrapper: a failing EMA pass must never kill the scheduler loop."""
    if ema_scanner is None:
        return
    try:
        run_ema_cross_scan()
    except Exception as e:
        logger.exception("Scheduled 4H EMA cross scan failed")
        try:
            telegram.send_error_alert("4H EMA cross scan", e)
        except Exception:
            logger.exception("Failed to send Telegram error alert")


def run_weekly_digest():
    try:
        telegram.send_weekly_digest(position_tracker.get_trade_history())
    except Exception as e:
        logger.exception("Weekly digest failed")
        try:
            telegram.send_error_alert("weekly digest", e)
        except Exception:
            logger.exception("Failed to send Telegram error alert")


# ─── Watchdog ────────────────────────────────────────────────────────────────
# In-process guard against a hung scheduler: alerts when the 4H heartbeat
# goes stale. (A fully dead process needs an external monitor — see
# /api/health in api_server.py.)

WATCHDOG_CHECK_SECONDS = 600
WATCHDOG_STALE_HOURS = 8      # 2× the 4H scan interval
WATCHDOG_REALERT_HOURS = 4


def _watchdog_loop():
    last_alert = 0.0
    while True:
        try:
            last = _read_last_run("scan_4h_4h")
            if last is not None:
                hours_stale = (
                    datetime.now(timezone.utc) - last
                ).total_seconds() / 3600.0
                due = time.time() - last_alert >= WATCHDOG_REALERT_HOURS * 3600
                if hours_stale >= WATCHDOG_STALE_HOURS and due:
                    telegram.send_watchdog_alert(hours_stale)
                    last_alert = time.time()
        except Exception:
            logger.exception("Watchdog check failed")
        time.sleep(WATCHDOG_CHECK_SECONDS)


def run_startup():
    logger.info("Scanner starting — running initial scan...")
    safe_run_scan()
    logger.info("Startup complete. Scheduler running.")


if __name__ == "__main__":
    if not acquire_lock():
        print("ERROR: Another instance of the bot is already running.")
        print("If the bot crashed, delete the bot.lock file manually.")
        exit(1)

    atexit.register(release_lock)

    logger.info("=" * 50)
    logger.info("  4H SUPERTREND TREND-RIDE SCANNER — Starting")
    logger.info("=" * 50)
    logger.info(f"Process ID: {os.getpid()} - Lock acquired")

    if not config.validate():
        logger.error("Config validation failed. Check your .env file.")
        exit(1)

    logger.info(f"Strategy: ST ATR{config.supertrend_atr_period}/{config.supertrend_multiplier} "
                f"trail {config.trail_atr_mult}x ({config.trail_atr_mode} "
                f"ATR{config.trail_atr_period}), initial stop {config.initial_stop_atr_mult}x, "
                f"{config.stop_trigger_mode}-trigger, time stop {config.time_stop_bars} bars short / "
                    f"{config.time_stop_long_bars} bars long, sizing {config.execution_sizing}")
    if config.stop_trigger_mode == "close" and config.disaster_stop_mult <= 0:
        logger.warning("DISASTER_STOP_MULT=0: close-triggered positions run "
                       "with NO resting exchange stop between scans")
    logger.info(f"Gates: longs EMA{config.ema_filter_period}, shorts BTC-ST; "
                f"breadth risk {config.breadth_threshold}; Long RSI>={config.btc_rsi_long_min} ext<={config.long_max_ema_dist}, "
                f"flip range>={config.long_min_range_atr}xATR{config.supertrend_atr_period}; short ADX<={config.short_adx_max}, "
                f"ATR>={config.short_atr_min_pct}%, ret20>={config.short_min_ret20}; skipStrongRS={config.skip_strong_rs_longs}")
    logger.info(f"Timeframe: {config.scan_timeframe} | Max per scan: {config.max_signals_per_scan}")
    if ema_scanner is not None:
        logger.info(f"Second strategy: EMA{config.ema_cross_fast}/"
                    f"{config.ema_cross_slow} cross on "
                    f"{config.scan_timeframe} — SIGNAL ONLY (alerts + "
                    f"dashboard, no virtual position, no order)")
    else:
        logger.info("Second strategy: EMA cross scan disabled "
                    "(EMA_CROSS_ENABLED=false)")

    backend_started = start_backend()
    frontend_started = start_frontend()
    if backend_started and frontend_started:
        logger.info("Web servers startup complete.")
    else:
        if not backend_started:
            logger.error("Backend server failed to start.")
        if not frontend_started:
            logger.error("Frontend server failed to start.")
        logger.warning("Continuing without web servers. Scanner will still run.")

    # Register the recurring jobs BEFORE the blocking startup scans. If a
    # startup scan straddles a :05/:10 boundary, the job becomes due and the
    # first schedule.run_pending() runs it immediately instead of skipping
    # that candle until the next 4H slot. (Same-candle duplicates are still
    # suppressed by SignalTracker's per-strategy candle dedupe.)
    for at in ("00:05", "04:05", "08:05", "12:05", "16:05", "20:05"):
        schedule.every().day.at(at, "UTC").do(safe_run_scan)
    # EMA cross pass runs 5 minutes after the ST pass, on the same candle
    # grid: exits (the ST critical path) are never delayed by it, and the
    # two passes never contend for the shared Binance rate budget.
    if ema_scanner is not None:
        for at in ("00:10", "04:10", "08:10", "12:10", "16:10", "20:10"):
            schedule.every().day.at(at, "UTC").do(safe_run_ema_cross_scan)
    # Weekly performance digest over closed virtual trades
    schedule.every().monday.at("09:00", "UTC").do(run_weekly_digest)

    # Reconcile BEFORE the first scan: the startup scan runs exits, and a
    # close needs the tracked quantity + protective stop that only
    # reconcile restores after downtime (an untracked close used to cancel
    # the stop and forget the position).
    executor.reconcile(position_tracker.get_open_positions())
    run_startup()
    # Startup EMA pass: fresh crosses (candle closed < ENTRY_MAX_AGE_MIN ago)
    # alert immediately; anything older is dropped as stale.
    safe_run_ema_cross_scan()
    telegram.send_startup_message()
    # Do NOT blindly write the ST heartbeat here: safe_run_scan already
    # stamped it on success, and stamping after a failed startup scan would
    # hide the failure from /api/health and the watchdog for 8 hours.

    watchdog = threading.Thread(
        target=_watchdog_loop, name="watchdog", daemon=True
    )
    watchdog.start()

    logger.info("Scheduler active. Watching for signals...\n")
    logger.info("  4H scan: 00:05/04:05/08:05/12:05/16:05/20:05 UTC")
    if ema_scanner is not None:
        logger.info("  4H EMA %d/%d cross scan: same times at :10 UTC "
                    "(signal-only)", config.ema_cross_fast,
                    config.ema_cross_slow)
    logger.info("  Weekly digest: Mondays 09:00 UTC")
    logger.info("  Watchdog: alerts if no scan for %dh\n", WATCHDOG_STALE_HOURS)

    try:
        while True:
            schedule.run_pending()
            time.sleep(30)
    except KeyboardInterrupt:
        logger.info("Shutting down...")
    finally:
        stop_servers()
