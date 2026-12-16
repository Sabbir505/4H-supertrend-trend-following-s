"""
TradeEdge API Server
Serves Supertrend signal data to the frontend
"""

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional, Dict
import json
import os
import re
import time
import hashlib
import hmac
import threading
from urllib.parse import urlencode
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
import logging

import requests

from dotenv import load_dotenv
# Anchor to the project directory: starting uvicorn from another cwd skipped
# .env entirely, silently removing Binance keys, API_TOKEN and overrides.
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

from fastapi.middleware.gzip import GZipMiddleware

app = FastAPI(title="TradeEdge API", version="3.0.0")

# Candle payloads are repetitive JSON: 5,000 4H bars is ~380 KiB raw and
# ~35 KiB gzipped. Cheap win for anything not on loopback.
app.add_middleware(GZipMiddleware, minimum_size=1024)

logger = logging.getLogger(__name__)

# Enable CORS for the dashboard. Exact extra origins (your deployed
# frontends) go in the CORS_ORIGINS env var, comma-separated. The regex is
# loopback-only: *.netlify.app / *.railway.app subdomains are registrable
# by anyone, and a wildcard here let any of those pages read this API
# (balance, positions, PnL) from a visitor's browser.
_cors_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",")
                 if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins or [
        "http://localhost:3000",
        "http://localhost:3001",
    ],
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1):\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Optional shared-token guard for /api/* — only needed when binding beyond
# loopback (API_HOST != 127.0.0.1). When API_TOKEN is set, every /api
# request must carry the matching X-API-Token header. The frontend is
# served from localhost and needs no token while the default bind holds.
API_TOKEN = os.getenv("API_TOKEN", "").strip()
if API_TOKEN:
    from fastapi.responses import JSONResponse

    @app.middleware("http")
    async def _token_guard(request, call_next):
        # Let CORS preflight through: browsers never attach X-API-Token to
        # OPTIONS, and an outer guard returning 401 here breaks every
        # cross-origin request when API_TOKEN is configured.
        if request.method == "OPTIONS":
            return await call_next(request)
        if request.url.path.startswith("/api"):
            supplied = request.headers.get("X-API-Token", "")
            if not hmac.compare_digest(supplied, API_TOKEN):
                return JSONResponse(status_code=401,
                                    content={"detail": "unauthorized"})
        return await call_next(request)

# ─── Configuration ──────────────────────────────────────────────────────────

BASE_DIR = Path(__file__).parent
SIGNALS_FILE = BASE_DIR / "signals.json"
DATA_DIR = BASE_DIR / "data" / "signals"
LAST_RUN_FILE = BASE_DIR / "data" / "scanner_last_run.json"
TRADES_FILE = BASE_DIR / "data" / "trade_history.json"
POSITIONS_FILE = BASE_DIR / "data" / "positions.json"
MONITORED_FILE = BASE_DIR / "monitored.json"

# Executor sizing (mirrors config.py defaults) — used to turn a position's
# percent return into a USD P/L figure. Read at startup; restart after
# changing these in .env.
def _env_float(name, default):
    try:
        return float(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


def _env_int(name, default):
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


EXECUTION_MARGIN_USDT = _env_float("EXECUTION_MARGIN_USDT", 4.0)
if EXECUTION_MARGIN_USDT <= 0:
    EXECUTION_MARGIN_USDT = 4.0
EXECUTION_LEVERAGE = min(5, max(1, _env_int("EXECUTION_LEVERAGE", 5)))
# Risk tiers mirrored from config.py/executor.py so estimated USD P&L sizes
# half-breadth and strong-RS longs like the executor actually does.
RS_FILTER_EMA = max(0, _env_int("RS_FILTER_EMA", 50))
RS_STRONG_LONG_RISK = _env_float("RS_STRONG_LONG_RISK", 0.5)
if not (0 < RS_STRONG_LONG_RISK <= 1):
    RS_STRONG_LONG_RISK = 0.5

# Live exchange account (when API keys are configured, /api/positions serves
# the REAL futures positions from /fapi/v2/positionRisk instead of the bot's
# tracked virtual positions).
BINANCE_API_KEY = os.getenv("BINANCE_API_KEY", "").strip()
BINANCE_API_SECRET = os.getenv("BINANCE_API_SECRET", "").strip()
FUTURES_BASE_URL = os.getenv("FUTURES_BASE_URL", "https://fapi.binance.com").rstrip("/")
POSITION_RISK_TTL_OK = 20    # success: cached 20s (frontend polls every 30s)
POSITION_RISK_TTL_FAIL = 30

_position_risk_cache: dict = {"expires": 0.0, "data": None}


_futures_session: Optional[requests.Session] = None
_futures_time_offset_ms = 0
_futures_banned_until = 0.0
_futures_ban_logged = False


def _futures_http() -> requests.Session:
    # keep-alive session: one SSL handshake for the whole income pass instead
    # of one per page — a flaky network path kills handshakes far more often
    # than established connections
    global _futures_session
    if _futures_session is None:
        _futures_session = requests.Session()
    return _futures_session


def _sync_futures_time() -> int:
    """Resync the signed-request timestamp against Binance server time."""
    global _futures_time_offset_ms
    r = _futures_http().get(f"{FUTURES_BASE_URL}/fapi/v1/time", timeout=10)
    r.raise_for_status()
    _futures_time_offset_ms = int(
        float(r.json()["serverTime"]) - time.time() * 1000)
    return _futures_time_offset_ms


def _signed_futures_get(path: str, params: dict | None = None) -> list | dict:
    """Signed GET against the USDT-M futures API (mirrors executor.py).

    - timestamps use a server-time offset and retry once on -1021, so a
      drifting local clock does not take the dashboard's P&L offline;
    - a 418 IP ban is remembered and no further request is sent until it
      expires (every request during a ban only extends it)."""
    global _futures_banned_until, _futures_ban_logged
    now = time.time()
    if _futures_banned_until and now < _futures_banned_until:
        raise RuntimeError(
            f"{path} -> IP banned until {int(_futures_banned_until * 1000)} "
            f"(request not sent)")
    if _futures_banned_until:
        _futures_banned_until = 0.0
        _futures_ban_logged = False

    base_params = dict(params or {})
    resp = None
    for attempt in range(2):
        p = dict(base_params)
        p["timestamp"] = int(time.time() * 1000) + _futures_time_offset_ms
        p["recvWindow"] = 10000
        query = urlencode(p, True)
        sig = hmac.new(BINANCE_API_SECRET.encode("utf-8"),
                       query.encode("utf-8"), hashlib.sha256).hexdigest()
        resp = _futures_http().get(
            f"{FUTURES_BASE_URL}{path}?{query}&signature={sig}",
            headers={"X-MBX-APIKEY": BINANCE_API_KEY},
            timeout=10,
        )
        if resp.status_code == 400 and "-1021" in resp.text and attempt == 0:
            try:
                _sync_futures_time()
            except Exception as e:
                logger.warning("Futures time resync failed: %s", e)
            continue
        break

    if resp.status_code == 418:
        m = re.search(r"banned until (\d+)", resp.text)
        _futures_banned_until = (int(m.group(1)) / 1000.0 if m
                                 else time.time() + 60.0)
        if not _futures_ban_logged:
            _futures_ban_logged = True
            logger.error(
                "Binance IP ban active — signed API requests paused until %s",
                time.strftime("%H:%M:%S", time.localtime(_futures_banned_until)))
        raise RuntimeError(f"{path} -> {resp.status_code}: {resp.text[:200]}")
    if resp.status_code >= 400:
        raise RuntimeError(f"{path} -> {resp.status_code}: {resp.text[:200]}")
    return resp.json()


def _fetch_position_risk() -> Optional[list]:
    """Real open futures positions. Cached briefly; None when unavailable
    (no keys, network error) so callers fall back to tracked positions."""
    now = time.time()
    if _position_risk_cache["expires"] > now:
        return _position_risk_cache["data"]
    data = None
    if BINANCE_API_KEY and BINANCE_API_SECRET:
        try:
            rows = _signed_futures_get("/fapi/v2/positionRisk")
            data = [p for p in rows if float(p.get("positionAmt", 0) or 0) != 0]
        except Exception as e:
            logger.warning(f"positionRisk fetch failed: {e}")
            data = None
            m = re.search(r"banned until (\d+)", str(e))
            if m:
                # IP-banned: keep polling only extends the ban — go quiet
                # until it expires (capped at 10 min per cache cycle)
                quiet = min(max(int(m.group(1)) / 1000.0 - now, 30), 600)
                _position_risk_cache["data"] = None
                _position_risk_cache["expires"] = now + quiet
                logger.error(
                    "Binance IP ban active — /api/positions serves tracked "
                    "positions until %s",
                    time.strftime("%H:%M:%S", time.localtime(now + quiet)))
                return None
    _position_risk_cache["data"] = data
    _position_risk_cache["expires"] = now + (
        POSITION_RISK_TTL_OK if data is not None else POSITION_RISK_TTL_FAIL)
    return data


def _parse_utc(iso_str: str):
    """Parse an ISO datetime string to a timezone-aware UTC datetime."""
    try:
        dt = datetime.fromisoformat(iso_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except (ValueError, TypeError):
        return None


def load_signals_from_data_dir() -> list:
    """Load all signals from the data/signals/ directory structure"""
    signals = []
    if not DATA_DIR.exists():
        return signals

    for year_dir in sorted(DATA_DIR.iterdir(), reverse=True):
        if not year_dir.is_dir():
            continue
        for month_dir in sorted(year_dir.iterdir(), reverse=True):
            if not month_dir.is_dir():
                continue
            for json_file in sorted(month_dir.glob("*.json")):
                data = _cached_json(json_file, [])
                if isinstance(data, list):
                    signals.extend(data)

    return signals


# ─── Data Models ────────────────────────────────────────────────────────────

class Signal(BaseModel):
    id: str
    symbol: str
    direction: str  # BUY | SELL
    price: float    # entry
    atr: float
    atr_pct: float
    interval: str   # 4h | 30m
    detected_at: str
    source: str     # volume | marketcap | both
    alerted: bool = False

    # Legacy RR-based fields (pre round-4 rows only)
    sl: Optional[float] = None
    tp: Optional[float] = None
    rr: Optional[float] = None
    rsi: Optional[float] = None

    # 4H Supertrend trend-ride fields
    initial_stop: Optional[float] = None
    candle_time: Optional[str] = None  # close time of the flip candle (dedup key)
    strategy: Optional[str] = None
    breadth: Optional[float] = None
    risk_level: Optional[str] = None
    ema200: Optional[float] = None
    supertrend_value: Optional[float] = None
    # Round-5b quality tier (A best … D worst) from the 3-year study
    quality: Optional[str] = None
    quality_reason: Optional[str] = None
    # Round-7 RS-vs-BTC tier: True = symbol/BTC ratio above its EMA
    # (strong RS — longs trade at reduced margin; REPORT §6i)
    rs_ok: Optional[bool] = None
    # Round-8 entry-quality context carried on signals
    vol_ratio: Optional[float] = None
    dist_ema200: Optional[float] = None
    btc_rsi: Optional[float] = None
    btc_ret60: Optional[float] = None
    adx: Optional[float] = None
    range_atr: Optional[float] = None
    ret20: Optional[float] = None

    # 4H EMA cross strategy (signal-only): EMA snapshot at the cross bar
    ema_fast: Optional[float] = None
    ema_slow: Optional[float] = None
    ema_gap_pct: Optional[float] = None


class DashboardStats(BaseModel):
    total_signals: int
    signals_24h: int
    buy_count: int
    sell_count: int
    by_interval: Dict[str, int]


class ScannerStatus(BaseModel):
    scan_4h: Optional[str] = None
    # EMA cross pass heartbeat (signal-only second strategy)
    scan_ema_4h: Optional[str] = None


class VirtualTrade(BaseModel):
    symbol: str
    direction: str  # BUY | SELL (as recorded by PositionTracker)
    entry: float
    exit: float
    exit_reason: str  # stop | flip | time
    gross_r: float
    net_r: float
    bars_held: int
    entry_time: str
    exit_time: str
    risk_level: Optional[str] = None
    strategy: Optional[str] = None


# ─── Helpers ────────────────────────────────────────────────────────────────

# mtime-keyed cache: the dashboard polls every 30s but these files only
# change when the scanner writes them, so re-read only on mtime change.
_json_cache: dict = {}


def _cached_json(path: Path, default):
    try:
        mtime = path.stat().st_mtime_ns
    except OSError:
        return default
    cached = _json_cache.get(str(path))
    if cached is not None and cached[0] == mtime:
        return cached[1]
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        logger.warning(f"Failed to read {path.name}: {e}")
        return default
    _json_cache[str(path)] = (mtime, data)
    return data


def load_signals() -> list:
    """Merge the weekly archives with signals.json (authoritative full
    snapshot, deduped by signal id with the main file taking precedence).
    A stale/partial archive save or a retry that crossed a week boundary can
    no longer hide newer rows or duplicate an id in the dashboard."""
    archive = load_signals_from_data_dir()
    main = []
    if SIGNALS_FILE.exists():
        data = _cached_json(SIGNALS_FILE, [])
        if isinstance(data, list):
            main = data

    if not archive and not main:
        return []
    if not main:
        return [s for s in archive if isinstance(s, dict)]
    if not archive:
        return [s for s in main if isinstance(s, dict)]

    merged: dict = {}
    unkeyed: list = []
    for sig in archive:
        if not isinstance(sig, dict):
            continue
        sid = sig.get("id")
        if sid:
            merged[sid] = sig
        else:
            unkeyed.append(sig)
    for sig in main:
        if not isinstance(sig, dict):
            continue
        sid = sig.get("id")
        if sid:
            merged[sid] = sig     # full DB snapshot wins on the same id
        else:
            unkeyed.append(sig)
    return list(merged.values()) + unkeyed


# ─── Monitored signals ───────────────────────────────────────────────────────

_monitored_lock = threading.Lock()


def _signal_sort_key(sig: dict) -> datetime:
    """Parsed UTC instant so mixed ISO offsets sort chronologically (plain
    string sort puts '+00:00' rows before equivalent offsets incorrectly)."""
    dt = _parse_utc(str(sig.get("detected_at") or ""))
    return dt or datetime.min.replace(tzinfo=timezone.utc)


def load_monitored_ids() -> list:
    if not MONITORED_FILE.exists():
        return []
    try:
        data = json.loads(MONITORED_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_monitored_ids(ids: list) -> None:
    tmp = MONITORED_FILE.with_suffix(".tmp")
    last_exc = None
    for attempt in range(3):
        try:
            tmp.write_text(json.dumps(ids, indent=2), encoding="utf-8")
            tmp.replace(MONITORED_FILE)
            return
        except OSError as e:
            last_exc = e
            time.sleep(0.1 * (attempt + 1))
    raise last_exc


@app.get("/api/monitor", response_model=List[Signal])
async def get_monitored_signals():
    """All signals the user marked for monitoring, newest first."""
    ids = set(load_monitored_ids())
    if not ids:
        return []
    signals = [s for s in load_signals() if s.get("id") in ids]
    signals.sort(key=_signal_sort_key, reverse=True)
    return signals


# ─── Live ticker (1s ticks for the chart heartbeat) ───────────────────────────

_ticker_cache: dict = {}  # symbol -> (expires_at, price)


@app.get("/api/ticker")
def get_ticker(symbol: str = Query(..., description="Symbol, e.g. BTCUSDT")):
    """Latest trade price for one symbol — cheap enough to poll every second."""
    sym = symbol.upper()
    now = time.time()
    cached = _ticker_cache.get(sym)
    if cached and cached[0] > now:
        return {"symbol": sym, "price": cached[1]}
    price = None
    for url in (BINANCE_TICKER_URL, BINANCE_FUTURES_TICKER_URL):
        try:
            resp = _http.get(url, params={"symbol": sym}, timeout=4)
            if resp.status_code == 200:
                price = float(resp.json()["price"])
                break
        except (requests.RequestException, ValueError, KeyError):
            continue
    if price is None:
        raise HTTPException(status_code=503, detail="Ticker unavailable")
    _ticker_cache[sym] = (now + 1.0, price)
    return {"symbol": sym, "price": price}


# ─── Chart drawing storage (per-symbol, server-side) ──────────────────────────

DRAWINGS_DIR = BASE_DIR / "data" / "drawings"


class DrawingStore(BaseModel):
    drawings: list


def _drawing_path(symbol: str) -> Path:
    """File path for one symbol's drawings — symbol sanitized hard, since it
    becomes a filename."""
    safe = re.sub(r"[^A-Z0-9]", "", symbol.upper())[:24]
    if not safe:
        raise HTTPException(status_code=400, detail="Invalid symbol")
    return DRAWINGS_DIR / f"{safe}.json"


_drawings_lock = threading.Lock()


@app.get("/api/drawings/{symbol}")
def get_drawings(symbol: str):
    """Saved chart annotations for one symbol, for syncing across devices."""
    path = _drawing_path(symbol)
    if not path.exists():
        return {"symbol": symbol.upper(), "drawings": [], "updatedAt": None}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload
    except (json.JSONDecodeError, OSError):
        return {"symbol": symbol.upper(), "drawings": [], "updatedAt": None}


@app.put("/api/drawings/{symbol}")
def put_drawings(symbol: str, store: DrawingStore):
    """Replace the stored annotation set for one symbol."""
    path = _drawing_path(symbol)
    payload = {
        "symbol": re.sub(r"[^A-Z0-9]", "", symbol.upper())[:24],
        "drawings": store.drawings,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    with _drawings_lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        last_exc = None
        for attempt in range(3):
            try:
                tmp.write_text(json.dumps(payload), encoding="utf-8")
                tmp.replace(path)
                last_exc = None
                break
            except OSError as e:
                last_exc = e
                time.sleep(0.1 * (attempt + 1))
        if last_exc is not None:
            raise HTTPException(status_code=500, detail="drawing save failed")
    return {"ok": True, "count": len(store.drawings)}


@app.post("/api/monitor/{signal_id}/toggle")
async def toggle_monitored(signal_id: str):
    """Toggle a signal's monitored mark. Persisted to monitored.json."""
    with _monitored_lock:
        ids = load_monitored_ids()
        if signal_id in ids:
            ids.remove(signal_id)
            monitored = False
        else:
            ids.append(signal_id)
            monitored = True
        save_monitored_ids(ids)
    return {"id": signal_id, "monitored": monitored}


# ─── Endpoints ──────────────────────────────────────────────────────────────

@app.get("/")
async def root():
    return {"message": "TradeEdge API", "version": "3.0.0"}


@app.get("/api/signals", response_model=List[Signal])
async def get_signals(
    interval: Optional[str] = Query(None, description="Filter by interval: 4h, 30m"),
    direction: Optional[str] = Query(None, description="Filter by direction: BUY, SELL"),
    limit: int = Query(1000, ge=1, le=10000, description="Max signals returned"),
    offset: int = Query(0, ge=0, description="Pagination offset"),
):
    """Get signals (newest first), optionally filtered and paginated."""
    signals = load_signals()

    if interval:
        signals = [x for x in signals if x.get('interval') == interval]
    if direction:
        signals = [x for x in signals if x.get('direction') == direction]

    signals.sort(key=_signal_sort_key, reverse=True)
    return signals[offset:offset + limit]


@app.get("/api/signals/recent", response_model=List[Signal])
async def get_recent_signals():
    """Get signals from the last 24 hours."""
    signals = load_signals()
    cutoff = datetime.now(timezone.utc) - timedelta(hours=24)

    recent = []
    for sig in signals:
        dt = _parse_utc(sig.get('detected_at', ''))
        if dt is not None and dt >= cutoff:
            recent.append(sig)

    recent.sort(key=_signal_sort_key, reverse=True)
    return recent


@app.get("/api/dashboard/stats", response_model=DashboardStats)
async def get_dashboard_stats():
    """Get dashboard statistics for signals."""
    signals = load_signals()

    total_signals = len(signals)

    cutoff = datetime.now(timezone.utc) - timedelta(hours=24)
    recent = []
    for sig in signals:
        dt = _parse_utc(sig.get('detected_at', ''))
        if dt is not None and dt >= cutoff:
            recent.append(sig)
    signals_24h = len(recent)

    buy = len([x for x in signals if x.get('direction') == 'BUY'])
    sell = len([x for x in signals if x.get('direction') == 'SELL'])

    by_interval = {}
    for sig in signals:
        interval = sig.get('interval', 'unknown')
        by_interval[interval] = by_interval.get(interval, 0) + 1

    return DashboardStats(
        total_signals=total_signals,
        signals_24h=signals_24h,
        buy_count=buy,
        sell_count=sell,
        by_interval=by_interval,
    )


@app.get("/api/scanner/status", response_model=ScannerStatus)
async def get_scanner_status():
    """Return last-run timestamps for the scanner's main scan job."""
    if not LAST_RUN_FILE.exists():
        return ScannerStatus(scan_4h=None, scan_ema_4h=None)

    try:
        with open(LAST_RUN_FILE, 'r', encoding='utf-8-sig') as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        logger.warning(f"Failed to read scanner last-run file: {e}")
        return ScannerStatus(scan_4h=None, scan_ema_4h=None)

    scan_4h = (
        data.get("scan_4h_4h")
        or data.get("scan_4h")
        or data.get("scan_4h_1h")
        or data.get("scan_4h_2h")
        or data.get("scan_4h_6h")
        or data.get("scan_4h_8h")
        or data.get("scan_4h_12h")
    )
    scan_ema_4h = data.get("scan_ema_4h")
    return ScannerStatus(scan_4h=scan_4h, scan_ema_4h=scan_ema_4h)


def _load_json_file(path: Path, default):
    return _cached_json(path, default)


@app.get("/api/health")
async def get_health():
    """Liveness + scan freshness. Point an external uptime monitor at this
    endpoint: it reports stale=true when the 4H heartbeat is older than 8h
    (2× scan interval), which catches a dead or hung scanner even though
    this API process is still serving."""
    last_scan = None
    if LAST_RUN_FILE.exists():
        try:
            with open(LAST_RUN_FILE, 'r', encoding='utf-8-sig') as f:
                data = json.load(f)
            last_scan = (
                data.get("scan_4h_4h") or data.get("scan_4h")
                or data.get("scan_4h_1h") or data.get("scan_4h_2h")
                or data.get("scan_4h_6h") or data.get("scan_4h_8h")
                or data.get("scan_4h_12h")
            )
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f"Failed to read scanner last-run file: {e}")

    stale = True
    if last_scan:
        try:
            dt = datetime.fromisoformat(last_scan)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            stale = (datetime.now(timezone.utc) - dt).total_seconds() > 8 * 3600
        except ValueError:
            pass

    return {
        "status": "ok",
        "last_scan": last_scan,
        "scan_stale": stale,
        "server_time": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/trades", response_model=List[VirtualTrade])
async def get_virtual_trades():
    """Closed virtual positions (4H trend-ride trade management)."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        return []
    trades = [t for t in trades if isinstance(t, dict)]
    trades.sort(key=lambda t: str(t.get('exit_time') or ''), reverse=True)
    return trades


def _symbol_base_and_scale(symbol) -> tuple[str, float]:
    """'1000PEPEUSDT' -> ('PEPE', 1000.0); 'PEPEUSDT' -> ('PEPE', 1.0)."""
    base = str(symbol or "").strip().upper()
    if base.endswith("USDT"):
        base = base[:-4]
    if base.startswith("1000") and len(base) > 4:
        return base[4:], 1000.0
    return base, 1.0


def _tracked_positions_by_symbol() -> dict:
    raw = _load_json_file(POSITIONS_FILE, {})
    rows = raw.values() if isinstance(raw, dict) else raw
    tracked = {}
    if isinstance(rows, (list, tuple)) or hasattr(rows, "__iter__"):
        for p in rows:
            if isinstance(p, dict) and p.get("symbol"):
                tracked[str(p["symbol"])] = p
    return tracked


def _notional_for(pos: dict) -> float:
    """Actual executor notional when recorded (risk or fixed sizing),
    otherwise the fixed-margin estimate with the same breadth x RS risk
    tiers as the executor (mirrored here so estimated P&L is not overstated
    2x on half-risk positions / strong-RS longs)."""
    try:
        stored = float(pos.get("execution_notional_usdt") or 0.0)
        if stored > 0:
            return stored
    except (TypeError, ValueError):
        pass
    margin = EXECUTION_MARGIN_USDT
    if str(pos.get("risk_level", "")).lower() == "half":
        margin *= 0.5
    if (RS_FILTER_EMA > 0 and pos.get("direction") == "BUY"
            and pos.get("rs_ok") is True):
        margin *= RS_STRONG_LONG_RISK
    return margin * EXECUTION_LEVERAGE


def _positions_with_pnl() -> list:
    """Open positions, enriched with P/L. When API keys are configured this
    is the REAL futures account (/fapi/v2/positionRisk: actual size, entry,
    mark price, leverage, and Binance-computed unrealized PnL), merged with
    the tracker's trail-stop metadata by symbol (including 1000x contract
    aliases, with stop levels scaled to the contract's price). Without keys
    it falls back to the bot's tracked virtual positions with estimated
    P/L."""
    tracked = _tracked_positions_by_symbol()
    tracked_by_base = {}
    for sym, p in tracked.items():
        base, _ = _symbol_base_and_scale(sym)
        tracked_by_base.setdefault(base, p)

    risk = _fetch_position_risk()
    if isinstance(risk, list):
        out = []
        for p in risk:
            try:
                amt = float(p.get("positionAmt", 0) or 0)
            except (TypeError, ValueError):
                continue
            if amt == 0:
                continue
            try:
                entry = float(p.get("entryPrice", 0) or 0)
                mark = float(p.get("markPrice", 0) or 0)
                upnl = float(p.get("unRealizedProfit", 0) or 0)
                lev = float(p.get("leverage", 0) or 0)
            except (TypeError, ValueError):
                continue
            roe = None
            if entry > 0 and amt != 0:
                # ROE on initial margin, matching Binance's app convention
                notional = abs(amt) * entry
                roe = round(upnl / (notional / (lev or 1)) * 100, 2)

            live_symbol = str(p.get("symbol") or "")
            t = tracked.get(live_symbol)
            meta_scale = 1.0
            if t is None:
                base, live_scale = _symbol_base_and_scale(live_symbol)
                t = tracked_by_base.get(base, {})
                if t:
                    _, t_scale = _symbol_base_and_scale(t.get("symbol"))
                    meta_scale = live_scale / t_scale if t_scale else 1.0

            def scaled(key):
                value = t.get(key)
                try:
                    return round(float(value) * meta_scale, 10) \
                        if value is not None else None
                except (TypeError, ValueError):
                    return None

            out.append({
                "symbol": live_symbol,
                "direction": "BUY" if amt > 0 else "SELL",
                "entry": entry,
                "position_amt": abs(amt),
                "leverage": lev,
                "liquidation_price": float(p.get("liquidationPrice", 0) or 0) or None,
                "margin_type": p.get("marginType"),
                "current_price": mark or None,
                "pnl_usd": round(upnl, 2),
                "pnl_pct": roe,
                # tracker metadata (may be absent for manual positions)
                "initial_stop": scaled("initial_stop"),
                "trail_stop": scaled("trail_stop"),
                "trail_stop_asof": t.get("trail_stop_asof"),
                "risk_level": t.get("risk_level"),
                "entry_time": t.get("entry_time"),
                "interval": t.get("interval", "4h"),
                "source": "exchange",
            })
        out.sort(key=lambda x: x["pnl_usd"] or 0, reverse=True)
        return out

    # ── fallback: tracked virtual positions, estimated P/L ──
    positions = [dict(p) for p in tracked.values()]
    if not positions:
        return []

    symbols = sorted({p["symbol"] for p in positions})
    with ThreadPoolExecutor(max_workers=min(8, len(symbols))) as pool:
        price_list = list(pool.map(_fetch_live_price, symbols))
    prices = dict(zip(symbols, price_list))

    for p in positions:
        sym = p.get("symbol")
        try:
            entry = float(p.get("entry") or 0)
        except (TypeError, ValueError):
            entry = 0.0
        cur = prices.get(sym)
        p["current_price"] = cur
        p["pnl_pct"] = p["pnl_usd"] = None
        if cur and entry > 0:
            sign = 1 if p.get("direction") == "BUY" else -1
            ret = sign * (cur - entry) / entry
            p["pnl_pct"] = round(ret * 100, 2)
            p["pnl_usd"] = round(_notional_for(p) * ret, 2)
        p["source"] = "tracked"
    return positions


@app.get("/api/positions")
def get_open_positions():
    return _positions_with_pnl()


# ─── Realized + unrealized P/L totals (for /api/pnl/summary) ────────────────

REALIZED_INCOME_TTL_OK = 60   # success: serve from cache for 60s
REALIZED_INCOME_TTL_FAIL = 30

_realized_pnl_cache: dict = {"expires": 0.0, "data": None}

# /fapi/v1/income never returns more than the LAST 7 DAYS unless an explicit
# startTime/endTime window is sent (and a single window may not exceed 7
# days), so all-time coverage means paging backward in sub-7-day windows.
INCOME_WINDOW_MS = ((6 * 24 + 12) * 3600 * 1000)      # 6.5 days < 7-day cap
INCOME_MAX_LOOKBACK_MS = 365 * 24 * 3600 * 1000       # bounded worst case
# an empty window means no closes in those 6.5 days — not necessarily the
# account's start (quiet stretches happen). Only ~52 days of consecutive
# silence (8 windows) concludes "nothing older"; the cap bounds the rest.
INCOME_EMPTY_STOP = 8


_income_build_lock = threading.Lock()   # one income pass at a time — every
# extra concurrent pass multiplies the request rate and earns 429s for the
# bot's own traffic


def _page_income(income_type: Optional[str] = None,
                 lookback_ms: int = INCOME_MAX_LOOKBACK_MS,
                 empty_stop: Optional[int] = INCOME_EMPTY_STOP) -> list:
    """Income records paged backward in sub-7-day windows (/fapi/v1/income
    never returns more than the trailing 7 days unless an explicit window is
    sent). income_type=None fetches ALL types in one pass. empty_stop=N stops
    after N consecutive empty windows (a heuristic for "account start" that
    trades completeness for request weight); None pages to the lookback cap
    no matter what. Requests are spaced to stay under the IP weight budget on
    long passes; saturated windows are re-queried from the top."""
    with _income_build_lock:
        return _page_income_locked(income_type, lookback_ms, empty_stop)


def _page_income_locked(income_type: Optional[str],
                        lookback_ms: int,
                        empty_stop: Optional[int]) -> list:
    records: list = []
    end_time = int(time.time() * 1000)
    oldest = end_time - lookback_ms
    empty_streak = 0
    for _ in range(400):    # 400 x 6.5d > 7y — bounded by the cap anyway
        start_time = max(end_time - INCOME_WINDOW_MS, oldest)
        params = {
            "startTime": start_time,
            "endTime": end_time,
            "limit": 1000,
        }
        if income_type:
            params["incomeType"] = income_type
        # one dropped request must not kill a 100+ window pass; the bot's
        # own traffic shares this IP budget, so leave real headroom
        page = None
        attempt = 0
        while attempt < 5:
            try:
                page = _signed_futures_get("/fapi/v1/income", params)
                break
            except Exception as e:
                attempt += 1
                if attempt >= 5:
                    raise
                is_429 = "429" in str(e) or "-1003" in str(e)
                wait = 20.0 * attempt if is_429 else 2.0 * attempt
                logger.warning(
                    "income page %s..%s failed (%s) — retry %d/4 in %.0fs",
                    start_time, end_time, e, attempt, wait)
                time.sleep(wait)
        time.sleep(1.1)     # ~54 req/min ≈ 1630 weight/min — headroom left
        if not isinstance(page, list):
            break
        records.extend(page)
        if len(page) >= 1000:
            # window saturated: re-query its remainder from the top
            end_time = min(int(r.get("time", 0)) for r in page) - 1
            empty_streak = 0
            continue
        if not page:
            if empty_stop is not None:
                # nothing in this window; consecutive silence = nothing
                # older exists on the account (windows are contiguous, so
                # this stops at the account's first trade, not the cap)
                empty_streak += 1
                if empty_streak >= empty_stop or start_time <= oldest:
                    break
        else:
            empty_streak = 0
        if start_time <= oldest:
            break
        end_time = start_time - 1
    return records


def _fetch_realized_pnl() -> Optional[dict]:
    """All-time realized P/L of the LIVE account: the sum of REALIZED_PNL
    income records (one per position close; excludes commissions and funding
    fees, matching the fee-free unrealized figure shown next to it). Returns
    {"usd", "count", "winners", "losers", "months"} — months groups the same
    records by UTC calendar month for /api/pnl/monthly — or None when
    unavailable."""
    now = time.time()
    if _realized_pnl_cache["expires"] > now:
        return _realized_pnl_cache["data"]
    stale = _realized_pnl_cache["data"]
    if stale is not None and not _realized_pnl_cache.get("refreshing"):
        # serve the stale series immediately; a rebuild takes ~45s of paged
        # Binance requests and must never hold a dashboard request (or the
        # event loop) hostage — refresh in the background instead
        _realized_pnl_cache["refreshing"] = True

        def _refresh():
            try:
                _fetch_realized_pnl_build()
            finally:
                _realized_pnl_cache["refreshing"] = False

        threading.Thread(target=_refresh, daemon=True,
                         name="realized-refresh").start()
        return stale
    if stale is not None:
        return stale            # a refresh is already running
    if _income_build_lock.acquire(blocking=False):
        _income_build_lock.release()
        return _fetch_realized_pnl_build()
    return None                 # warmup is paging Binance right now;
                                # /api/pnl/* falls back to estimated data


def _fetch_realized_pnl_build() -> Optional[dict]:
    data = None
    previous = _realized_pnl_cache.get("data")
    failed = False
    try:
        records = _page_income("REALIZED_PNL")
        incomes = [float(r.get("income", 0) or 0) for r in records]
        by_month: dict = {}
        by_day: dict = {}
        for r, inc in zip(records, incomes):
            ts = time.gmtime(int(r.get("time", 0)) / 1000)
            month = time.strftime("%Y-%m", ts)
            m = by_month.setdefault(
                month, {"month": month, "pnl_usd": 0.0,
                        "trades": 0, "winners": 0, "losers": 0})
            m["pnl_usd"] += inc
            m["trades"] += 1
            m["winners" if inc >= 0 else "losers"] += 1
            day = time.strftime("%Y-%m-%d", ts)
            d = by_day.setdefault(
                day, {"date": day, "pnl_usd": 0.0,
                      "trades": 0, "winners": 0, "losers": 0})
            d["pnl_usd"] += inc
            d["trades"] += 1
            d["winners" if inc >= 0 else "losers"] += 1

        def _series(src: dict, key: str) -> list:
            return [
                {**src[k], "pnl_usd": round(src[k]["pnl_usd"], 2)}
                for k in sorted(src)
            ]

        data = {
            "usd": round(sum(incomes), 2),
            "count": len(records),
            "winners": sum(1 for v in incomes if v >= 0),
            "losers": sum(1 for v in incomes if v < 0),
            "months": _series(by_month, "month"),
            "days": _series(by_day, "date"),
            "records": _enrich_income_records(records),
        }
    except Exception as e:
        logger.warning(f"realized-PnL income fetch failed: {e}")
        data = previous          # keep serving stale data on a failed refresh
        failed = True
    _realized_pnl_cache["data"] = data
    _realized_pnl_cache["expires"] = time.time() + (
        REALIZED_INCOME_TTL_FAIL if failed else max(REALIZED_INCOME_TTL_OK, 300))
    return data


def _enrich_income_records(records: list) -> list:
    """Raw REALIZED_PNL income records shaped for the history page, with the
    direction / R multiple / strategy joined in from the tracker's closed
    virtual trades (matched by symbol + exit time within half a bar — the
    exchange close and the virtual close are the same decision). Unmatched
    rows (manual closes, pre-tracker history) simply carry no direction."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        trades = []
    by_symbol: dict = {}
    for t in trades:
        if not isinstance(t, dict):
            continue
        try:
            dt = datetime.fromisoformat(str(t["exit_time"]))
            if dt.tzinfo is None:
                # tracker bar times are UTC without an offset suffix
                dt = dt.replace(tzinfo=timezone.utc)
            t_time = int(dt.timestamp() * 1000)
        except (KeyError, ValueError, TypeError):
            continue
        # Income rows use the futures contract name (1000PEPEUSDT) while the
        # virtual trade carries the spot name (PEPEUSDT) — match on the
        # underlying base, not the raw string.
        base_key = _symbol_base_and_scale(t.get("symbol"))[0]
        by_symbol.setdefault(base_key, []).append((t_time, t))

    out = []
    for r in records:
        try:
            ts = int(r.get("time", 0))
            inc = float(r.get("income", 0) or 0)
        except (TypeError, ValueError):
            continue
        row = {
            "time": time.strftime("%Y-%m-%dT%H:%M:%S+00:00",
                                  time.gmtime(ts / 1000)),
            "ts": ts,
            "symbol": r.get("symbol") or "?",
            "pnl_usd": round(inc, 4),
        }
        # nearest virtual close for the same symbol. Tolerance 4.5h: the
        # virtual exit time is a BAR open, while the exchange fill is the
        # real execution moment — a close-triggered exit fills at the next
        # scan (~minutes) and an exchange disaster stop fills intrabar, so
        # anything within the 4h bar (plus slack) is the same decision.
        best = None
        row_base = _symbol_base_and_scale(row["symbol"])[0]
        for t_time, t in by_symbol.get(row_base, []):
            gap = abs(t_time - ts)
            if gap <= int(4.5 * 3600 * 1000) and (best is None or gap < best[0]):
                best = (gap, t)
        if best is not None:
            t = best[1]
            row["direction"] = t.get("direction")
            row["net_r"] = t.get("net_r")
            row["exit_reason"] = t.get("exit_reason")
            row["strategy"] = t.get("strategy")
        out.append(row)
    out.sort(key=lambda x: x["ts"], reverse=True)
    return out


# Round-trip cost assumption mirrored from position_tracker.COST_RT so
# estimated USD P&L reconciles with the ledger's net_r (price move minus
# fees/slippage), not a fee-free gross return.
TRADE_COST_RT = 0.0016


def _estimated_realized_pnl() -> dict:
    """Closed virtual trades valued with the same tiered notional as the
    fallback open-position P/L, net of the 0.16% round-trip cost assumption
    — the trades' R multiples carry no USD meaning without an account equity
    to anchor them."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        trades = []
    usd = 0.0
    winners = losers = 0
    for t in trades:
        if not isinstance(t, dict):
            continue
        try:
            entry = float(t.get("entry") or 0)
            exit_ = float(t.get("exit") or 0)
        except (TypeError, ValueError):
            continue
        if entry <= 0 or exit_ <= 0:
            continue
        sign = 1 if t.get("direction") == "BUY" else -1
        pnl = sign * (exit_ - entry) / entry - TRADE_COST_RT
        usd += _notional_for(t) * pnl
        if pnl >= 0:
            winners += 1
        else:
            losers += 1
    return {
        "usd": round(usd, 2),
        "count": winners + losers,
        "winners": winners,
        "losers": losers,
    }


def _estimated_daily_pnl() -> list:
    """Closed virtual trades grouped by UTC calendar day, valued the same
    way _estimated_realized_pnl values the all-time total."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        trades = []
    by_day: dict = {}
    for t in trades:
        if not isinstance(t, dict):
            continue
        try:
            entry = float(t.get("entry") or 0)
            exit_ = float(t.get("exit") or 0)
        except (TypeError, ValueError):
            continue
        exit_time = str(t.get("exit_time") or "")
        if entry <= 0 or exit_ <= 0 or len(exit_time) < 10:
            continue
        sign = 1 if t.get("direction") == "BUY" else -1
        pnl = _notional_for(t) * (sign * (exit_ - entry) / entry
                                  - TRADE_COST_RT)
        day = exit_time[:10]                     # ISO "YYYY-MM-DD..."
        d = by_day.setdefault(
            day, {"date": day, "pnl_usd": 0.0,
                  "trades": 0, "winners": 0, "losers": 0})
        d["pnl_usd"] += pnl
        d["trades"] += 1
        d["winners" if pnl >= 0 else "losers"] += 1
    return [
        {**by_day[k], "pnl_usd": round(by_day[k]["pnl_usd"], 2)}
        for k in sorted(by_day)
    ]


def _estimated_monthly_pnl() -> list:
    """Closed virtual trades grouped by UTC calendar month, valued the same
    way _estimated_realized_pnl values the all-time total."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        trades = []
    by_month: dict = {}
    for t in trades:
        if not isinstance(t, dict):
            continue
        try:
            entry = float(t.get("entry") or 0)
            exit_ = float(t.get("exit") or 0)
        except (TypeError, ValueError):
            continue
        exit_time = str(t.get("exit_time") or "")
        if entry <= 0 or exit_ <= 0 or len(exit_time) < 7:
            continue
        sign = 1 if t.get("direction") == "BUY" else -1
        pnl = _notional_for(t) * (sign * (exit_ - entry) / entry
                                  - TRADE_COST_RT)
        month = exit_time[:7]                      # ISO "YYYY-MM-..."
        m = by_month.setdefault(
            month, {"month": month, "pnl_usd": 0.0,
                    "trades": 0, "winners": 0, "losers": 0})
        m["pnl_usd"] += pnl
        m["trades"] += 1
        m["winners" if pnl >= 0 else "losers"] += 1
    return [
        {**by_month[k], "pnl_usd": round(by_month[k]["pnl_usd"], 2)}
        for k in sorted(by_month)
    ]


@app.get("/api/pnl/summary")
def get_pnl_summary():
    """Realized (closed) + unrealized (open) P/L in USD for the positions
    page. Realized comes from the live account's income history when API
    keys are configured, otherwise from valuing the closed virtual trades."""
    positions = _positions_with_pnl()
    unrealized = sum(float(p.get("pnl_usd") or 0) for p in positions)

    live = (_fetch_realized_pnl()
            if (BINANCE_API_KEY and BINANCE_API_SECRET) else None)
    if live is not None:
        realized = live["usd"]
        closed_count = live["count"]
        closed_winners = live["winners"]
        closed_losers = live["losers"]
        source = "exchange"
    else:
        est = _estimated_realized_pnl()
        realized = est["usd"]
        closed_count = est["count"]
        closed_winners = est["winners"]
        closed_losers = est["losers"]
        source = "estimated"

    return {
        "unrealized_usd": round(unrealized, 2),
        "realized_usd": realized,
        "total_usd": round(unrealized + realized, 2),
        "open_count": len(positions),
        "closed_count": closed_count,
        "closed_winners": closed_winners,
        "closed_losers": closed_losers,
        "source": source,
    }


@app.get("/api/pnl/monthly")
def get_pnl_monthly():
    """Realized P/L grouped by UTC calendar month (ascending) for the
    positions-page chart. Same source rule as /api/pnl/summary: the live
    account's income history when API keys are configured, else the
    estimated virtual trades."""
    live = (_fetch_realized_pnl()
            if (BINANCE_API_KEY and BINANCE_API_SECRET) else None)
    if live is not None:
        return {"source": "exchange", "months": live.get("months") or []}
    return {"source": "estimated", "months": _estimated_monthly_pnl()}


@app.get("/api/pnl/daily")
def get_pnl_daily():
    """Realized P/L grouped by UTC calendar day (ascending) for the
    positions-page heatmap. Same source rule as /api/pnl/summary: the live
    account's income history when API keys are configured, else the
    estimated virtual trades."""
    live = (_fetch_realized_pnl()
            if (BINANCE_API_KEY and BINANCE_API_SECRET) else None)
    if live is not None:
        return {"source": "exchange", "days": live.get("days") or []}
    return {"source": "estimated", "days": _estimated_daily_pnl()}


@app.get("/api/pnl/records")
def get_pnl_records():
    """Every closed position as one record (newest first) for the history
    page: exchange REALIZED_PNL income rows enriched with the tracker's
    direction / R / exit reason where a matching virtual close exists.
    Falls back to estimated records built from the virtual trade log when
    API keys are not configured."""
    live = (_fetch_realized_pnl()
            if (BINANCE_API_KEY and BINANCE_API_SECRET) else None)
    if live is not None:
        return {"source": "exchange", "records": live.get("records") or []}
    return {"source": "estimated", "records": _estimated_records()}


def _estimated_records() -> list:
    """Virtual closed trades as history records (no API keys configured)."""
    trades = _load_json_file(TRADES_FILE, [])
    if not isinstance(trades, list):
        trades = []
    out = []
    for t in trades:
        if not isinstance(t, dict):
            continue
        exit_time = str(t.get("exit_time") or "")
        if len(exit_time) < 10:
            continue
        try:
            dt = datetime.fromisoformat(exit_time)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            ts = int(dt.timestamp())
        except (ValueError, TypeError):
            continue
        out.append({
            "time": exit_time,
            "ts": ts * 1000,
            "symbol": t.get("symbol"),
            "pnl_usd": None,          # R multiples only — no USD anchor
            "direction": t.get("direction"),
            "net_r": t.get("net_r"),
            "exit_reason": t.get("exit_reason"),
            "strategy": t.get("strategy"),
        })
    out.sort(key=lambda x: x["ts"], reverse=True)
    return out


# ─── Live account snapshot (for the dashboard KPI strip) ────────────────────

ACCOUNT_TTL_OK = 30
ACCOUNT_TTL_FAIL = 30
_account_cache: dict = {"expires": 0.0, "data": None}


def _fetch_account() -> Optional[dict]:
    """Real account snapshot from /fapi/v2/account: wallet balance, cross
    unrealized P/L, equity (wallet + unrealized) and available margin, all
    in USDT. None when keys are missing or the fetch fails."""
    now = time.time()
    if _account_cache["expires"] > now:
        return _account_cache["data"]
    data = None
    if BINANCE_API_KEY and BINANCE_API_SECRET:
        try:
            acct = _signed_futures_get("/fapi/v2/account", {})
            data = {
                "wallet_balance": round(float(acct.get("totalWalletBalance", 0) or 0), 2),
                "unrealized": round(float(acct.get("totalUnrealizedProfit", 0) or 0), 2),
                "equity": round(float(acct.get("totalMarginBalance", 0) or 0), 2),
                "available": round(float(acct.get("availableBalance", 0) or 0), 2),
                "update_time": acct.get("updateTime"),
            }
        except Exception as e:
            logger.warning(f"account snapshot fetch failed: {e}")
            data = None
    _account_cache["data"] = data
    _account_cache["expires"] = now + (
        ACCOUNT_TTL_OK if data is not None else ACCOUNT_TTL_FAIL)
    return data


@app.get("/api/account")
def get_account():
    """Live USDT-M futures account snapshot (dashboard KPI strip)."""
    snap = _fetch_account()
    if snap is None:
        raise HTTPException(status_code=503, detail=(
            "account snapshot unavailable — API keys missing or fetch failed"))
    return snap


# ─── Commissions + funding (reconciles with Binance's lifetime PnL) ─────────

FEES_TTL_OK = 3600         # slow-moving totals, expensive to build: 1 hour
FEES_TTL_FAIL = 120
FEES_LOOKBACK_MS = 8 * 365 * 24 * 3600 * 1000   # effectively account creation
# tolerate up to ~6.5-month dead gaps before concluding "nothing older" —
# Binance's lifetime counter covers the account's entire history, so a fixed
# recent cap would silently miss earlier trading eras
FEES_EMPTY_STOP = 30
_fees_cache: dict = {"expires": 0.0, "data": None}
# the cold pass takes minutes; without this lock every timed-out client
# request would start its own pass and multiply the Binance request rate
_fees_build_lock = threading.Lock()


def _fees_cache_worker():
    """Build the fees/funding cache in a background thread (lock held)."""
    try:
        _build_fees_funding()
    except Exception:
        logger.exception("fees/funding background refresh failed")
    finally:
        _fees_cache["refreshing"] = False
        _fees_build_lock.release()


def _build_fees_funding() -> Optional[dict]:
    """Actual lifetime fees/funding build; caller holds _fees_build_lock."""
    now = time.time()
    if _fees_cache["expires"] > now:
        return _fees_cache["data"]
    data = None
    previous = _fees_cache.get("data")
    failed = False
    try:
        recs = _page_income(income_type=None, lookback_ms=FEES_LOOKBACK_MS,
                            empty_stop=FEES_EMPTY_STOP)
        sums = {"REALIZED_PNL": 0.0, "COMMISSION": 0.0, "FUNDING_FEE": 0.0}
        for r in recs:
            t = r.get("incomeType")
            if t in sums:
                sums[t] += float(r.get("income", 0) or 0)
        data = {
            "realized_all_time_usd": round(sums["REALIZED_PNL"], 2),
            "commission_usd": round(sums["COMMISSION"], 2),
            "funding_usd": round(sums["FUNDING_FEE"], 2),
            "lifetime_usd": round(sums["REALIZED_PNL"] + sums["COMMISSION"]
                                  + sums["FUNDING_FEE"], 2),
            "records": len(recs),
            # A fresh account with no income rows is valid: zeros, not
            # an exception that turns the endpoint into a permanent 503.
            "oldest": (time.strftime(
                "%Y-%m-%d", time.gmtime(
                    min(int(r.get("time", 0)) for r in recs) / 1000))
                if recs else None),
        }
    except Exception as e:
        logger.warning(f"fees/funding fetch failed: {e}")
        data = previous            # never throw away a stale good snapshot
        failed = True
    _fees_cache["data"] = data
    _fees_cache["expires"] = time.time() + (
        FEES_TTL_FAIL if failed else FEES_TTL_OK)
    return data


def _fetch_fees_funding() -> Optional[dict]:
    """TRUE lifetime figures in ONE combined pass over every income type
    (no type filter, no early stop — pages to the true account start or an
    8-year cap, whichever comes first). Binance's 'lifetime PnL' display
    folds price P&L, commissions and funding together; the dashboard's
    realized figure is price-P&L-only and skips quiet eras, so this is the
    number that reconciles with what the app shows. Cold pass is ~1-2 min
    (rate-limit spacing), hence the 1-hour cache and background refresh
    (stale data is served while the expired entry rebuilds)."""
    now = time.time()
    if _fees_cache["expires"] > now:
        return _fees_cache["data"]
    if _fees_cache["data"] is not None:
        if not _fees_cache.get("refreshing") and \
                _fees_build_lock.acquire(blocking=False):
            _fees_cache["refreshing"] = True
            threading.Thread(target=_fees_cache_worker, daemon=True,
                             name="fees-funding-refresh").start()
        return _fees_cache["data"]
    if not _fees_build_lock.acquire(blocking=False):
        return None               # cold pass already running (warmup) — the
                                  # dashboard hides the lifetime line until
                                  # the warm thread fills the cache
    try:
        return _build_fees_funding()
    finally:
        _fees_build_lock.release()


@app.get("/api/pnl/costs")
def get_pnl_costs():
    """True lifetime PnL reconciliation: price-P&L, commissions, funding and
    the Binance-style lifetime sum, over the account's FULL income history.
    Served from cache; cold build runs in the startup warmup (1-2 min)."""
    live = (_fetch_fees_funding()
            if (BINANCE_API_KEY and BINANCE_API_SECRET) else None)
    if live is None:
        raise HTTPException(status_code=503, detail=(
            "costs unavailable — API keys missing or fetch failed"))
    return live


def _warm_caches() -> None:
    """Pre-warm the slow income-history caches in the background so the
    first dashboard request after a restart is served warm instead of
    timing out while ~24 signed Binance pages build up."""
    threading.Thread(target=_run_warmup, daemon=True, name="income-warmup").start()


def _run_warmup():
    if not (BINANCE_API_KEY and BINANCE_API_SECRET):
        logger.info("income cache warmup skipped — Binance API keys not set")
        return
    try:
        _fetch_realized_pnl()
    except Exception:
        logger.exception("warmup: realized pnl failed")
    try:
        _fetch_account()
    except Exception:
        logger.exception("warmup: account failed")
    try:
        _fetch_fees_funding()
    except Exception:
        logger.exception("warmup: fees/funding failed")
    logger.info("income caches warmed")


# Register without the deprecated @app.on_event decorator.
app.router.add_event_handler("startup", _warm_caches)


# ─── Live spot prices (for the open-positions P/L) ──────────────────────────

SPOT_TICKER_URL = "https://api.binance.com/api/v3/ticker/price"
PRICE_TTL_OK = 30    # success: serve from cache for 30s
PRICE_TTL_FAIL = 30  # failure: don't retry the same symbol for 30s

_price_cache: dict = {}  # symbol -> (expires_at, price|None)


def _fetch_live_price(symbol: str) -> Optional[float]:
    """Last traded spot price for a symbol (falls back to the most recent
    15m close for futures-only listings). Returns None on failure."""
    now = time.time()
    cached = _price_cache.get(symbol)
    if cached and cached[0] > now:
        return cached[1]
    price = None
    try:
        resp = _http.get(SPOT_TICKER_URL,
                            params={"symbol": symbol}, timeout=8)
        if resp.status_code == 200:
            price = float(resp.json()["price"])
    except (requests.RequestException, ValueError, KeyError):
        price = None
    if price is None:  # futures-only symbol: fall back to the kline cache path
        k = _fetch_symbol_klines(symbol, "15m", 2)
        if k:
            price = k.get("current")
    _price_cache[symbol] = (
        now + (PRICE_TTL_OK if price is not None else PRICE_TTL_FAIL), price)
    return price


# ─── Price klines (for frontend sparklines) ─────────────────────────────────

BINANCE_KLINES_URL = "https://api.binance.com/api/v3/klines"
BINANCE_TICKER_URL = "https://api.binance.com/api/v3/ticker/price"
BINANCE_FUTURES_TICKER_URL = "https://fapi.binance.com/fapi/v1/ticker/price"

# One pooled session for every upstream call. A bare requests.get() opens a
# fresh TCP + TLS connection (through the local proxy here) on each kline
# fetch, which was a large slice of a cold chart load.
_http = requests.Session()
_http.mount("https://", requests.adapters.HTTPAdapter(
    pool_connections=8, pool_maxsize=16))
KLINE_INTERVALS = {"5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w"}

_INTERVAL_MS = {
    "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000,
    "2h": 7_200_000, "4h": 14_400_000, "1d": 86_400_000, "1w": 604_800_000,
}
KLINE_TTL_OK = 60     # success: serve from cache for 60s
KLINE_TTL_FAIL = 30   # failure: don't retry the same symbol for 30s

_klines_cache: dict = {}  # (symbol, interval, limit) -> (expires_at, data|None)
_klines_cache_lock = threading.Lock()
KLINES_CACHE_MAX = 2000  # the endpoint accepts arbitrary symbol combos, so an
# unbounded cache is a memory-leak vector on a public deployment
_klines_pool = ThreadPoolExecutor(max_workers=10, thread_name_prefix="klines")


def _cache_put(key, value):
    """Insert into _klines_cache, evicting expired entries first, then the
    soonest-to-expire, when over the size cap. Serialized: concurrent candle
    requests used to mutate the dict while another thread iterated it."""
    with _klines_cache_lock:
        if len(_klines_cache) >= KLINES_CACHE_MAX:
            now = time.time()
            for k in [k for k, v in _klines_cache.items() if v[0] <= now]:
                _klines_cache.pop(k, None)
        while len(_klines_cache) >= KLINES_CACHE_MAX:
            _klines_cache.pop(
                min(_klines_cache, key=lambda k: _klines_cache[k][0]), None)
        _klines_cache[key] = value


def _fetch_symbol_klines(symbol: str, interval: str, limit: int) -> Optional[dict]:
    """Fetch close prices for one symbol from Binance (spot first, futures
    fallback for futures-only listings). Returns None on failure."""
    key = (symbol, interval, limit)
    now = time.time()
    cached = _klines_cache.get(key)
    if cached and cached[0] > now:
        return cached[1]
    data = None
    for url in (BINANCE_KLINES_URL, BINANCE_FUTURES_KLINES_URL):
        try:
            resp = _http.get(
                url,
                params={"symbol": symbol, "interval": interval, "limit": limit},
                timeout=8,
            )
            if resp.status_code == 200:
                rows = resp.json()
                closes = [float(r[4]) for r in rows]
                if closes:
                    data = {"closes": closes, "current": closes[-1]}
                    break
        except (requests.RequestException, ValueError, KeyError, IndexError):
            continue
    _cache_put(key, (now + (KLINE_TTL_OK if data else KLINE_TTL_FAIL), data))
    return data


@app.get("/api/klines")
def get_klines(
    symbols: str = Query(..., description="Comma-separated symbols, e.g. AVAXUSDT,NMRUSDT"),
    interval: str = Query("1h", description="Kline interval"),
    limit: int = Query(168, ge=10, le=1000, description="Number of candles"),
):
    """Batch close-price history for sparklines. Symbols that fail (delisted,
    rate-limited) are simply absent from the response; the frontend treats
    sparklines as best-effort."""
    interval = interval if interval in KLINE_INTERVALS else "1h"
    wanted = []
    for s in symbols.split(","):
        s = s.strip().upper()
        if s and s not in wanted:
            wanted.append(s)
    # Cap symbols per request: each uncached symbol is an outbound Binance
    # kline call from THIS server's IP (the same IP the executor trades
    # from, which has been rate-limited before). Sparklines need ~20.
    wanted = wanted[:20]

    futures = {
        s: _klines_pool.submit(_fetch_symbol_klines, s, interval, limit)
        for s in wanted
    }
    out = {}
    for s, f in futures.items():
        try:
            data = f.result()
        except Exception:
            data = None
        if data is not None:
            out[s] = data
    return out


# ─── OHLC candles (for the chart views) ───────────────────────────────────────

BINANCE_FUTURES_KLINES_URL = "https://fapi.binance.com/fapi/v1/klines"


def _parse_kline_rows(rows: list) -> list:
    """Binance kline rows → OHLCV dicts with second-resolution open times."""
    candles = []
    for r in rows or []:
        try:
            candles.append({
                "time": int(r[0]) // 1000,
                "open": float(r[1]),
                "high": float(r[2]),
                "low": float(r[3]),
                "close": float(r[4]),
                "volume": float(r[5]),
            })
        except (TypeError, ValueError, IndexError):
            continue
    return candles


def _fetch_ohlc(symbol: str, interval: str, limit: int) -> Optional[list]:
    """OHLCV candles for one symbol.

    Spot first — the scanner itself quotes spot klines — with the perpetual
    market as a fallback for symbols that only list there.
    """
    key = ("ohlc", symbol, interval, limit)
    now = time.time()
    cached = _klines_cache.get(key)
    if cached and cached[0] > now:
        return cached[1]
    data = None
    for url in (BINANCE_KLINES_URL, BINANCE_FUTURES_KLINES_URL):
        try:
            if limit <= 1000:
                resp = _http.get(
                    url,
                    params={"symbol": symbol, "interval": interval, "limit": limit},
                    timeout=8,
                )
                if resp.status_code == 200:
                    candles = _parse_kline_rows(resp.json())
                    if candles:
                        data = candles
                        break
                continue
            # Deep history: Binance caps a single call at 1000 klines. The
            # span is split into interval-aligned windows and fetched
            # concurrently — five pages used to be five serial round trips,
            # which is why "All" took ~6s to paint.
            step_ms = _INTERVAL_MS.get(interval, 14_400_000)
            now_ms = int(time.time() * 1000)
            last_open = (now_ms // step_ms) * step_ms
            # (limit - 1) so the window ends on the candle forming right now.
            start_ms = last_open - (limit - 1) * step_ms
            pages_n = (limit + 999) // 1000
            windows = [
                (
                    start_ms + k * 1000 * step_ms,
                    None if k == pages_n - 1
                    else start_ms + (k + 1) * 1000 * step_ms - 1,
                )
                for k in range(pages_n)
            ]

            def _window(span):
                w_start, w_end = span
                params = {
                    "symbol": symbol,
                    "interval": interval,
                    "limit": 1000,
                    "startTime": w_start,
                }
                if w_end is not None:
                    params["endTime"] = w_end
                resp = _http.get(url, params=params, timeout=8)
                if resp.status_code != 200:
                    return []
                return _parse_kline_rows(resp.json())

            merged: dict = {}
            with ThreadPoolExecutor(max_workers=min(len(windows), 5)) as pool:
                for page in pool.map(_window, windows):
                    for candle in page:
                        merged[candle["time"]] = candle
            if merged:
                data = [merged[t] for t in sorted(merged)][-limit:]
                break
        except (requests.RequestException, ValueError, KeyError, IndexError):
            continue
    _cache_put(key, (now + (KLINE_TTL_OK if data else KLINE_TTL_FAIL), data))
    return data


@app.get("/api/candles")
def get_candles(
    symbol: str = Query(..., description="Symbol, e.g. BTCUSDT"),
    interval: str = Query("4h", description="Kline interval"),
    limit: int = Query(300, ge=10, le=5000, description="Number of candles"),
):
    """OHLCV candles for one symbol — the data behind the chart views.

    One symbol per request: a chart draws a single series, and a per-symbol
    call keeps every upstream response individually cacheable.
    """
    symbol = symbol.strip().upper()
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol is required")
    interval = interval if interval in KLINE_INTERVALS else "4h"
    candles = _fetch_ohlc(symbol, interval, limit)
    if not candles:
        raise HTTPException(
            status_code=404, detail=f"No candles available for {symbol} {interval}"
        )
    return {"symbol": symbol, "interval": interval, "candles": candles}


BINANCE_TICKER_PRICE_URL = "https://api.binance.com/api/v3/ticker/price"
PRICE_TTL_SECONDS = 15


def _fetch_price(symbol: str) -> Optional[float]:
    """Last traded price for one symbol.

    Short TTL on purpose: the alert runner polls this and needs a price that
    is fresher than a candle, without hammering the upstream ticker.
    """
    key = ("price", symbol)
    now = time.time()
    cached = _klines_cache.get(key)
    if cached and cached[0] > now:
        return cached[1]

    price: Optional[float] = None
    for url in (BINANCE_TICKER_PRICE_URL, BINANCE_FUTURES_TICKER_URL):
        try:
            resp = _http.get(url, params={"symbol": symbol}, timeout=5)
            if resp.status_code == 200:
                price = float(resp.json()["price"])
                if price > 0:
                    break
                price = None
        except (requests.RequestException, ValueError, KeyError, TypeError):
            continue

    _cache_put(key, (now + (PRICE_TTL_SECONDS if price else 5), price))
    return price


@app.get("/api/prices")
def get_prices(symbols: str = Query(..., description="Comma-separated symbols")):
    """Last traded price for several symbols in one call.

    One request covers every armed alert, instead of a candle-sized request
    per level the way the chart views fetch.
    """
    wanted = list(dict.fromkeys(
        s.strip().upper() for s in symbols.split(",") if s.strip()))[:50]
    if not wanted:
        return {"prices": {}}

    prices: dict = {}
    with ThreadPoolExecutor(max_workers=min(8, len(wanted))) as pool:
        for symbol, price in zip(wanted, pool.map(_fetch_price, wanted)):
            if price is not None:
                prices[symbol] = price
    return {"prices": prices}


# ─── Startup ────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    # Loopback by default: this API serves balance/positions/PnL with no
    # auth. Binding wider requires API_TOKEN to be set (see the middleware
    # above) and is strongly discouraged.
    host = os.getenv("API_HOST", "127.0.0.1")
    if host != "127.0.0.1" and not API_TOKEN:
        raise SystemExit(
            "Refusing to bind API to %s without API_TOKEN set — the API "
            "serves balance/positions/PnL and has no other auth. Set "
            "API_HOST=127.0.0.1 (default) or configure API_TOKEN." % host)
    uvicorn.run(app, host=host, port=int(os.getenv("API_PORT", "8001")))
