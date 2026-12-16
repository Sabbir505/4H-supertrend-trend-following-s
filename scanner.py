"""
CryptoScanner — Fetches top 100 symbols by 24h volume (Binance) and top 100
by market cap (CoinGecko) and detects 4H Supertrend trend-ride entries
(backtest round-4 final config) with EMA200 long gate, BTC-regime short gate
and market-breadth measurement for position sizing.
"""

import requests
import pandas as pd
import numpy as np
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from config import Config

logger = logging.getLogger(__name__)


class CryptoScanner:
    def __init__(self, config: Config):
        self.config = config
        self.base_url = config.binance_base_url
        self._session = requests.Session()
        self._symbol_cache = []
        self._cache_time = 0
        self._cache_ttl = 3600  # Refresh symbol list every 1H
        self._symbol_retry_after = 0.0
        self._tickers_cache = []
        self._tickers_cache_time = 0
        self._tickers_retry_after = 0.0
        self._tickers_fail_ttl = 60
        self._marketcap_cache = []
        self._marketcap_cache_time = 0
        self._marketcap_retry_after = 0.0
        self._marketcap_fail_ttl = 300   # back off 5m after CoinGecko errors
        self._futures_symbols = None
        self._futures_cache_time = 0
        self._futures_fail_ttl = 300
        self._server_time_offset_ms = 0
        self._server_time_synced_at = 0.0
        self._server_time_ttl = 600
        self._server_time_lock = threading.Lock()
        # Closed candles are immutable: the ST pass and the EMA-cross pass
        # (5 minutes later) can share one fetch. Ten minutes never spans a
        # 4H candle close during the scheduled :05/:10 runs.
        self._candles_cache = {}
        self._candles_cache_ttl = 600
        self._candles_cache_max = 800

    def _get_futures_symbols(self) -> dict:
        """Fetch available symbols from Binance Futures API.
        Returns a dict mapping spot base names to their futures symbol name.
        e.g. {'PEPE': '1000PEPEUSDT', 'BTC': 'BTCUSDT'}
        """
        now = time.time()
        if self._futures_symbols is not None:
            ttl = self._cache_ttl if self._futures_symbols else self._futures_fail_ttl
            if now - self._futures_cache_time < ttl:
                return self._futures_symbols
        try:
            url = "https://fapi.binance.com/fapi/v1/exchangeInfo"
            response = self._session.get(url, timeout=15)
            response.raise_for_status()
            data = response.json()
            new_map: dict = {}
            for s in data.get('symbols', []):
                if s.get('status') == 'TRADING' and s['symbol'].endswith('USDT'):
                    futures_sym = s['symbol']
                    futures_base = futures_sym.replace('USDT', '')
                    new_map[futures_base] = futures_sym
                    if futures_base.startswith('1000'):
                        spot_base = futures_base.replace('1000', '', 1)
                        if spot_base not in new_map:
                            new_map[spot_base] = futures_sym
            self._futures_symbols = new_map
            self._futures_cache_time = time.time()
            logger.info(f"Futures symbol map loaded: {len(self._futures_symbols)} entries")
            return self._futures_symbols
        except Exception as e:
            logger.warning(f"Failed to fetch futures symbols: {e}, using empty filter")
            if self._futures_symbols is None:
                self._futures_symbols = {}
            # Retry in 5 minutes rather than locking an empty (fail-open)
            # map in for a full hour after a transient exchangeInfo failure.
            self._futures_cache_time = time.time()
            return self._futures_symbols

    def _is_futures_available(self, spot_symbol: str) -> bool:
        """Check if a spot symbol has a futures equivalent."""
        futures_map = self._get_futures_symbols()
        if not futures_map:
            return True
        base = spot_symbol.replace('USDT', '')
        return base in futures_map

    def get_futures_symbol(self, spot_symbol: str) -> str:
        """Get the correct futures symbol name for a spot symbol."""
        futures_map = self._get_futures_symbols()
        base = spot_symbol.replace('USDT', '')
        if base in futures_map:
            return futures_map[base]
        return spot_symbol

    def get_futures_contract(self, spot_symbol: str) -> tuple:
        """Map a spot symbol to (futures_symbol, price_scale).

        1000x-quoted contracts (PEPEUSDT -> 1000PEPEUSDT) trade at 1000x the
        spot price, so spot-named entry/stop levels must be scaled by 1000.
        """
        futures_sym = self.get_futures_symbol(spot_symbol)
        spot_base = spot_symbol.replace('USDT', '')
        fut_base = futures_sym.replace('USDT', '')
        scale = 1000.0 if fut_base.startswith('1000') and not spot_base.startswith('1000') else 1.0
        return futures_sym, scale

    def _is_valid_pair(self, symbol: str) -> bool:
        """Check if a symbol is a valid crypto pair (not stable/forex/low-liq)."""
        if not symbol.endswith('USDT'):
            return False
        if not self._is_futures_available(symbol):
            return False
        if symbol in self.config.excluded_pairs:
            return False
        base = symbol.replace('USDT', '')
        if base in self.config.stable_coins:
            return False
        return True

    def _fetch_24h_tickers(self) -> list:
        """Raw /ticker/24hr rows, cached for an hour. Both the volume list
        and the market-cap list validate against the same snapshot, so one
        download serves both (instead of two multi-megabyte requests)."""
        now = time.time()
        if self._tickers_cache and (now - self._tickers_cache_time) < self._cache_ttl:
            return self._tickers_cache
        if now < self._tickers_retry_after:
            return self._tickers_cache
        try:
            url = f"{self.base_url}/api/v3/ticker/24hr"
            response = self._session.get(url, timeout=15)
            response.raise_for_status()
            tickers = response.json()
            if not isinstance(tickers, list):
                raise ValueError("unexpected ticker payload")
            self._tickers_cache = tickers
            self._tickers_cache_time = now
            return tickers
        except Exception as e:
            logger.error(f"Failed to fetch 24h tickers: {e}")
            self._tickers_retry_after = now + self._tickers_fail_ttl
            return self._tickers_cache

    @staticmethod
    def _retry_after_seconds(response, default: float) -> float:
        try:
            return max(0.0, float(response.headers.get("Retry-After", default)))
        except (TypeError, ValueError, AttributeError):
            return default

    def get_top_100_symbols(self) -> list:
        """Returns top 100 USDT pairs by 24h quote volume, excluding stablecoins."""
        now = time.time()
        if self._symbol_cache and (now - self._cache_time) < self._cache_ttl:
            return self._symbol_cache
        if now < self._symbol_retry_after:
            return self._symbol_cache

        try:
            tickers = self._fetch_24h_tickers()
            if not tickers:
                self._symbol_retry_after = now + self._tickers_fail_ttl
                return self._symbol_cache

            usdt_pairs = []
            for t in tickers:
                try:
                    symbol = t['symbol']
                    if not self._is_valid_pair(symbol):
                        continue
                    volume = float(t['quoteVolume'])
                    usdt_pairs.append((symbol, volume))
                except (ValueError, KeyError, TypeError):
                    continue

            usdt_pairs.sort(key=lambda x: x[1], reverse=True)
            top_symbols = [s[0] for s in usdt_pairs[:self.config.top_n_coins]]

            if not top_symbols:
                self._symbol_retry_after = now + self._tickers_fail_ttl
                return self._symbol_cache
            self._symbol_cache = top_symbols
            self._cache_time = now
            self._symbol_retry_after = 0.0

            logger.info(f"Symbol list refreshed: {len(top_symbols)} symbols")
            return top_symbols

        except Exception as e:
            logger.error(f"Failed to fetch symbols: {e}")
            self._symbol_retry_after = now + self._tickers_fail_ttl
            return self._symbol_cache

    def get_top_100_by_market_cap(self) -> list:
        """
        Returns up to top_n_coins USDT pairs by CoinGecko market cap,
        filtered to pairs that trade on Binance with a futures equivalent.
        Results are cached for 1 hour to respect CoinGecko rate limits;
        failures back off for 5 minutes and keep serving the stale list so
        a 429 burst does not turn into a request storm across scans.
        """
        now = time.time()
        if self._marketcap_cache and (now - self._marketcap_cache_time) < self._cache_ttl:
            return self._marketcap_cache
        if now < self._marketcap_retry_after:
            return self._marketcap_cache

        try:
            # Build set of valid Binance USDT pairs (with futures) from the
            # shared 24h ticker snapshot (one download serves both lists).
            tickers = self._fetch_24h_tickers()
            valid_symbols = set()
            for t in tickers:
                try:
                    symbol = t['symbol']
                    if self._is_valid_pair(symbol):
                        valid_symbols.add(symbol)
                except (KeyError, TypeError):
                    continue
            if not valid_symbols:
                raise RuntimeError("24h ticker snapshot contained no valid "
                                   "Binance USDT futures pairs")

            # Fetch pages from CoinGecko until we have enough valid symbols
            top_symbols = []
            page = 1
            max_pages = 4  # Safety cap (400 coins should cover >100 Binance futures pairs)
            page_error = None

            while len(top_symbols) < self.config.top_n_coins and page <= max_pages:
                cg_url = "https://api.coingecko.com/api/v3/coins/markets"
                params = {
                    'vs_currency': 'usd',
                    'order': 'market_cap_desc',
                    'per_page': self.config.top_n_coins,
                    'page': page,
                }
                if getattr(self.config, 'coingecko_api_key', None):
                    params['x_cg_demo_api_key'] = self.config.coingecko_api_key

                coins = None
                last_exc = None
                for attempt in range(3):
                    try:
                        response = self._session.get(cg_url, params=params,
                                                     timeout=15)
                        if response.status_code in (429, 418):
                            wait = self._retry_after_seconds(
                                response, 2.0 * (attempt + 1))
                            last_exc = RuntimeError(
                                f"CoinGecko rate limited ({response.status_code})")
                            if attempt < 2:
                                logger.warning(
                                    "CoinGecko page %d rate limited (%s) — "
                                    "retrying in %.1fs",
                                    page, response.status_code, min(wait, 10))
                                time.sleep(min(wait, 10))
                            continue
                        response.raise_for_status()
                        coins = response.json()
                        break
                    except Exception as e:
                        last_exc = e
                        if attempt < 2:
                            time.sleep(min(1.5 * (attempt + 1), 5))
                if coins is None:
                    page_error = last_exc or RuntimeError("CoinGecko fetch failed")
                    logger.warning(
                        "CoinGecko page %d failed after retries (%s) — %s",
                        page, page_error,
                        "using stale cache" if self._marketcap_cache else
                        "using any pages collected")
                    break
                if not isinstance(coins, list) or not coins:
                    break

                for coin in coins:
                    base = str(coin.get('symbol', '') or '').upper()
                    if not base:
                        continue
                    symbol = f"{base}USDT"
                    if symbol in valid_symbols and symbol not in top_symbols:
                        top_symbols.append(symbol)
                        if len(top_symbols) >= self.config.top_n_coins:
                            break

                page += 1

            if not top_symbols:
                # Nothing usable came back (page 1 failed or mapping empty).
                self._marketcap_retry_after = now + self._marketcap_fail_ttl
                if page_error:
                    logger.error("Failed to fetch market cap symbols: %s", page_error)
                return self._marketcap_cache

            if page_error:
                # Keep previously-known names behind the freshly ranked ones
                # so a late-page 429 does not silently shrink the universe.
                for sym in self._marketcap_cache:
                    if sym not in top_symbols:
                        top_symbols.append(sym)
                    if len(top_symbols) >= self.config.top_n_coins:
                        break

            self._marketcap_cache = top_symbols[:self.config.top_n_coins]
            self._marketcap_cache_time = now
            self._marketcap_retry_after = 0.0

            logger.info(
                f"Market-cap list refreshed: {len(self._marketcap_cache)} symbols "
                f"(scanned {min(page - 1, max_pages)} CoinGecko page(s))"
            )
            return self._marketcap_cache

        except Exception as e:
            logger.error(f"Failed to fetch market cap symbols: {e}")
            self._marketcap_retry_after = time.time() + self._marketcap_fail_ttl
            return self._marketcap_cache

    @staticmethod
    def combine_symbols(volume_symbols: list, marketcap_symbols: list) -> list[str]:
        """Deduplicated union, volume ranks first."""
        seen = set()
        combined = []
        for sym in list(volume_symbols or []) + list(marketcap_symbols or []):
            if sym not in seen:
                seen.add(sym)
                combined.append(sym)
        return combined

    def get_combined_symbols(self) -> list[str]:
        """Get deduplicated list of volume top-100 and market-cap top-100."""
        return self.combine_symbols(self.get_top_100_symbols(),
                                    self.get_top_100_by_market_cap())

    def _binance_now_ms(self) -> int:
        """Binance server time with a local-clock offset, refreshed every
        10 minutes. A fast Windows clock otherwise drops the newest closed
        candle or treats the live candle as closed; fall back to local time
        if the time endpoint is unreachable."""
        now = time.time()
        if now - self._server_time_synced_at >= self._server_time_ttl:
            with self._server_time_lock:
                now = time.time()
                if now - self._server_time_synced_at >= self._server_time_ttl:
                    # Mark as attempted before the network call so a burst of
                    # worker threads doesn't queue up duplicate /time calls.
                    self._server_time_synced_at = now
                    try:
                        r = self._session.get(f"{self.base_url}/api/v3/time",
                                              timeout=5)
                        r.raise_for_status()
                        server_ms = int(r.json()["serverTime"])
                        self._server_time_offset_ms = server_ms - int(now * 1000)
                    except Exception as e:
                        logger.debug("Binance server-time sync failed (%s) "
                                     "— using local clock", e)
        return int(time.time() * 1000) + self._server_time_offset_ms

    def _get_symbol_source(self, symbol: str, volume_list: list, marketcap_list: list) -> str:
        """Determine which scanner list(s) a symbol belongs to."""
        in_volume = symbol in volume_list
        in_marketcap = symbol in marketcap_list
        if in_volume and in_marketcap:
            return "both"
        if in_volume:
            return "volume"
        if in_marketcap:
            return "marketcap"
        return "unknown"

    # ─── Indicator helpers ──────────────────────────────────────────────────

    @staticmethod
    def compute_atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
        """Wilder-style ATR via ewm(com=period-1). df must have high/low/close."""
        high = df['high']
        low = df['low']
        prev_close = df['close'].shift(1)
        tr = pd.concat([
            high - low,
            (high - prev_close).abs(),
            (low - prev_close).abs()
        ], axis=1).max(axis=1)
        return tr.ewm(com=period - 1, adjust=False).mean()

    @staticmethod
    def compute_rsi(close: pd.Series, period: int = 14) -> pd.Series:
        """Wilder RSI — same recurrence as backtest/indicators.rsi with the
        flat-series edge cases handled (100 when only gains, 50 when flat)."""
        delta = close.diff()
        gain = delta.clip(lower=0.0)
        loss = (-delta).clip(lower=0.0)
        avg_gain = gain.ewm(alpha=1 / period, adjust=False).mean()
        avg_loss = loss.ewm(alpha=1 / period, adjust=False).mean()
        rs = avg_gain / avg_loss.replace(0, np.nan)
        out = 100 - (100 / (1 + rs))
        out = out.where(~((avg_loss == 0) & (avg_gain > 0)), 100.0)
        out = out.where(~((avg_loss == 0) & (avg_gain == 0)), 50.0)
        return out

    @staticmethod
    def compute_adx(df: pd.DataFrame, period: int = 14) -> pd.Series:
        """Wilder ADX — exact parity with backtest/indicators.adx."""
        high, low = df['high'], df['low']
        up = high.diff()
        down = -low.diff()
        plus_dm = pd.Series(
            np.where((up > down) & (up > 0), up, 0.0), index=df.index)
        minus_dm = pd.Series(
            np.where((down > up) & (down > 0), down, 0.0), index=df.index)
        tr_r = CryptoScanner.compute_atr(df, 1)
        atr_s = tr_r.ewm(alpha=1 / period, adjust=False).mean()
        plus_di = (100 * plus_dm.ewm(alpha=1 / period, adjust=False).mean()
                   / atr_s)
        minus_di = (100 * minus_dm.ewm(alpha=1 / period, adjust=False).mean()
                    / atr_s)
        dx = (100 * (plus_di - minus_di).abs()
              / (plus_di + minus_di).replace(0, np.nan))
        return dx.ewm(alpha=1 / period, adjust=False).mean()

    @staticmethod
    def compute_supertrend(
        df: pd.DataFrame,
        atr_period: int = 10,
        multiplier: float = 3.5
    ) -> pd.DataFrame:
        """
        Compute Supertrend. Returns df augmented with columns:
        'atr', 'supertrend', 'supertrend_dir' (1=bullish, -1=bearish).
        Bullish = supertrend below price (support); bearish = above (resistance).
        """
        atr = CryptoScanner.compute_atr(df, atr_period)
        hl2 = (df['high'] + df['low']) / 2.0

        # Final upper/lower bands (with close-of-previous-bar clamp).
        # prev_close[i] is close[i-1] (the bar whose close can clamp the
        # previous band). The old `prev_close.iloc[i - 1]` read close[i-2]
        # and silently diverged from the backtest on gap/volatile candles.
        prev_close = df['close'].shift(1)
        basic_upper = hl2 + multiplier * atr
        basic_lower = hl2 - multiplier * atr

        final_upper = basic_upper.copy()
        final_lower = basic_lower.copy()

        n = len(df)
        # Vectorized iterative computation — bands carry forward and clamp
        for i in range(1, n):
            if basic_upper.iloc[i] <= final_lower.iloc[i - 1] or prev_close.iloc[i] > final_upper.iloc[i - 1]:
                final_upper.iloc[i] = basic_upper.iloc[i]
            else:
                final_upper.iloc[i] = basic_upper.iloc[i] if basic_upper.iloc[i] < final_upper.iloc[i - 1] else final_upper.iloc[i - 1]

            if basic_lower.iloc[i] >= final_upper.iloc[i - 1] or prev_close.iloc[i] < final_lower.iloc[i - 1]:
                final_lower.iloc[i] = basic_lower.iloc[i]
            else:
                final_lower.iloc[i] = basic_lower.iloc[i] if basic_lower.iloc[i] > final_lower.iloc[i - 1] else final_lower.iloc[i - 1]

        # Supertrend and direction
        supertrend = pd.Series(index=df.index, dtype=float)
        direction = pd.Series(index=df.index, dtype=float)

        def _seed(at: int):
            """Initial state from the first valid band pair. The old seed
            paired direction=1 with the upper band (and direction=-1 with
            the lower band) — the opposite of the state machine below.
            A bullish state sits on the lower band, bearish on the upper."""
            direction.iloc[at] = 1 if df['close'].iloc[at] >= final_upper.iloc[at] else -1
            supertrend.iloc[at] = (final_lower.iloc[at] if direction.iloc[at] == 1
                                   else final_upper.iloc[at])

        first_atr_valid = (
            n > 0
            and not pd.isna(final_upper.iloc[0])
            and not pd.isna(final_lower.iloc[0])
        )
        if first_atr_valid:
            _seed(0)

        for i in range(1, n):
            prev_dir_i = direction.iloc[i - 1]
            prev_st_i = supertrend.iloc[i - 1]
            close_i = df['close'].iloc[i]

            if pd.isna(prev_dir_i) or pd.isna(prev_st_i):
                # Still in warmup — leave supertrend NaN so signal logic ignores it
                if not pd.isna(final_upper.iloc[i]) and not pd.isna(final_lower.iloc[i]):
                    _seed(i)
                continue

            # Switch to upper (resistance → bearish) when close crosses below prev supertrend
            if prev_dir_i == 1 and close_i < prev_st_i:
                direction.iloc[i] = -1
                supertrend.iloc[i] = final_upper.iloc[i]
            # Switch to lower (support → bullish) when close crosses above prev supertrend
            elif prev_dir_i == -1 and close_i > prev_st_i:
                direction.iloc[i] = 1
                supertrend.iloc[i] = final_lower.iloc[i]
            else:
                direction.iloc[i] = prev_dir_i
                # Trailing: supertrend = upper if bearish, lower if bullish (clamped band)
                supertrend.iloc[i] = final_upper.iloc[i] if prev_dir_i == -1 else final_lower.iloc[i]

        direction = direction.astype('Int64')

        out = df.copy()
        out['atr'] = atr
        out['supertrend'] = supertrend
        out['supertrend_dir'] = direction
        return out

    # ─── 4H trend-ride strategy (backtest round-4 final) ────────────────────

    def _prepare_symbol(self, symbol: str, interval: str, fetch_limit: int,
                        st_period: int, st_mult: float, ema_period: int,
                        btc_close: pd.Series | None = None) -> dict | None:
        """Fetch candles + compute indicators for one symbol. Returns the
        per-symbol payload for market_data['symbols'], or None on failure.
        btc_close: BTC closes on the same 4h grid — used for the round-7
        RS-vs-BTC tier (None when the regime fetch failed -> tier inert)."""
        df = self.fetch_candles(symbol, interval, limit=fetch_limit)
        if df is None:
            return None
        # Symbols with too little history (recent listings) are excluded
        # from entries AND breadth — config.min_history_bars (default: the
        # full fetch window, ~EMA200 x3 warmup). Deliberate, not an
        # accident of the fetch size.
        if len(df) < self.config.min_history_bars:
            return None
        df = self.compute_supertrend(df, st_period, st_mult)
        i = len(df) - 1
        close_i = df['close'].iloc[i]
        ema_i = float(df['close'].ewm(span=ema_period, adjust=False).mean().iloc[i])
        atr_i = float(df['atr'].iloc[i])
        dir_i = df['supertrend_dir'].iloc[i]
        dir_prev = df['supertrend_dir'].iloc[i - 1]
        if any(pd.isna(x) for x in [close_i, ema_i, atr_i, dir_i, dir_prev]) or atr_i <= 0:
            return None

        flip = 0
        if dir_prev == -1 and dir_i == 1:
            flip = 1
        elif dir_prev == 1 and dir_i == -1:
            flip = -1

        # Round-7 RS-vs-BTC tier: the symbol/BTC close ratio versus its own
        # EMA(RS_FILTER_EMA) on the shared 4h grid, BTC ffilled onto the
        # symbol's index. Missing BTC context, a disabled filter, or a NaN
        # ratio/EMA at the final bar all leave rs_ok False (weak = full
        # margin), matching the backtest's pandas comparison semantics.
        rs_ok = False
        if btc_close is not None and self.config.rs_filter_ema > 0:
            btc = btc_close.reindex(df.index).ffill()
            ratio = df['close'] / btc
            ratio_ema = ratio.ewm(span=self.config.rs_filter_ema,
                                  adjust=False).mean()
            rs_ok = bool(ratio.iloc[i] > ratio_ema.iloc[i])

        # Round-8 entry-quality features (causal, computed on closed bars):
        # extension above EMA200, current volume vs its 20-bar mean and
        # ADX(14) for the round-9 short-trend-age filter.
        dist_ema200 = (float(close_i) / ema_i - 1.0) if ema_i > 0 else float('nan')
        vol_ratio = 1.0
        try:
            vol_tail = df['volume'].iloc[-20:]
            vol_mean = float(vol_tail.mean())
            if np.isfinite(vol_mean) and vol_mean > 0:
                vol_ratio = float(df['volume'].iloc[-1]) / vol_mean
            else:
                vol_ratio = 0.0
        except Exception:
            vol_ratio = 0.0
        if not np.isfinite(vol_ratio):
            vol_ratio = 0.0
        try:
            adx_i = float(self.compute_adx(df, 14).iloc[i])
        except Exception:
            adx_i = float('nan')
        try:
            range_atr = (float(df['high'].iloc[i] - df['low'].iloc[i]) / atr_i
                         if atr_i > 0 else float('nan'))
        except Exception:
            range_atr = float('nan')
        try:
            prev20 = float(df['close'].iloc[i - 20]) if i >= 20 else float('nan')
            ret20 = (float(close_i) / prev20 - 1.0) if prev20 > 0 else float('nan')
        except Exception:
            ret20 = float('nan')

        return {
            'df': df,
            'close': float(close_i),
            'ema200': ema_i,
            'atr': atr_i,
            'supertrend_value': float(df['supertrend'].iloc[i]),
            'dir': int(dir_i),
            'flip': flip,
            'flip_candle_open': df.index[i],
            'candle_time': df['close_time'].iloc[i].isoformat(),
            'rs_ok': rs_ok,
            'dist_ema200': dist_ema200,
            'vol_ratio': vol_ratio,
            'adx': adx_i,
            'range_atr': range_atr,
            'ret20': ret20,
        }

    def prepare_market_data(self, symbols: list, interval: str = '4h',
                            held_symbols: set = None,
                            breadth_symbols: set = None) -> dict:
        """Phase 1 of the scan: fetch candles + precompute indicators for every
        symbol, BTC's Supertrend direction (short gate) and market breadth
        (fraction of the scan universe above its own EMA200). All on CLOSED
        candles. Fetches run in a small thread pool; failures are counted
        and logged (skipped symbols skew breadth, so the count must be
        visible).

        breadth_symbols: the actual scan universe. Open positions that left
        the universe are still fetched (so their exits work) but must not be
        counted in breadth; held symbols that ARE still in the universe do
        count (backtest parity — the old code excluded every held symbol,
        quietly biasing breadth with book composition)."""
        fetch_limit = self.config.candle_fetch_limit
        ema_period = self.config.ema_filter_period
        st_period = self.config.supertrend_atr_period
        st_mult = self.config.supertrend_multiplier

        # BTC regime (short gate) + BTC closes for RS-vs-BTC + Round-8 BTC
        # momentum context (RSI14 for longs, 60-bar return for shorts).
        btc_dir = 0
        btc_close = None
        btc_rsi = float('nan')
        btc_ret60 = float('nan')
        btc_ok = False
        try:
            btc_df = self.fetch_candles('BTCUSDT', interval, limit=fetch_limit)
            if btc_df is not None and len(btc_df) >= max(st_period * 3, 61):
                btc_close = btc_df['close']
                rsi_s = self.compute_rsi(btc_close, 14)
                btc_rsi = float(rsi_s.iloc[-1])
                c_now = float(btc_close.iloc[-1])
                c_prev60 = float(btc_close.iloc[-61])
                btc_ret60 = (c_now / c_prev60 - 1.0) if c_prev60 > 0 else float('nan')
                btc_df = self.compute_supertrend(btc_df, st_period, st_mult)
                btc_dir = int(btc_df['supertrend_dir'].iloc[-1])
                btc_ok = bool(np.isfinite(btc_rsi) and np.isfinite(btc_ret60))
        except Exception as e:
            logger.warning(f"BTC regime fetch failed: {e}")

        held = set(held_symbols or ())
        in_breadth = (set(breadth_symbols) if breadth_symbols is not None
                      else set(symbols) - held)
        symbols_out = {}
        above = 0
        total = 0
        failed = 0
        with ThreadPoolExecutor(max_workers=max(1, self.config.fetch_workers)) as pool:
            futures = {
                pool.submit(self._prepare_symbol, symbol, interval,
                            fetch_limit, st_period, st_mult, ema_period,
                            btc_close): symbol
                for symbol in symbols
            }
            for fut in as_completed(futures):
                symbol = futures[fut]
                try:
                    payload = fut.result()
                except Exception as e:
                    logger.warning(f"Prepare failed for {symbol}: {e}")
                    payload = None
                if payload is None:
                    failed += 1
                    continue
                symbols_out[symbol] = payload
                if symbol in in_breadth:
                    above += 1 if payload['close'] > payload['ema200'] else 0
                    total += 1

        if failed:
            logger.warning(
                "Skipped %d/%d symbols (fetch/indicator failure) — "
                "breadth is computed over the successful subset",
                failed, len(symbols),
            )

        breadth = (above / total) if total else 0.0
        logger.info(
            "Market data ready: %d symbols (%d failed), breadth=%.2f, BTC ST dir=%+d",
            total, failed, breadth, btc_dir,
        )
        return {'btc_dir': btc_dir, 'btc_ok': btc_ok, 'breadth': breadth,
                'btc_rsi': btc_rsi, 'btc_ret60': btc_ret60,
                'symbols': symbols_out, 'interval': interval}

    def check_entries(self, market_data: dict, volume_list: list = None,
                      marketcap_list: list = None,
                      skip_symbols: set = None) -> list:
        """Phase 2a: entry signals on the just-closed 4H candle.
        Long: bullish ST flip + close > EMA200.
        Short: bearish ST flip + BTC Supertrend bearish.
        Round-5b filters (REPORT §6f, 3-year OOS): no entries at all while
        breadth is below config.breadth_gate, and flip candles that open on
        Sunday are skipped (config.skip_sunday).
        skip_symbols: symbols already held — no duplicate entries while a
        position is open.
        """
        if volume_list is None or marketcap_list is None:
            volume_list = self.get_top_100_symbols()
            marketcap_list = self.get_top_100_by_market_cap()

        breadth = market_data['breadth']
        btc_dir = market_data['btc_dir']
        # Round-8 context: present in live market_data; legacy/unit payloads
        # that omit the keys keep the gates inert rather than failing open
        # silently on NaN in production (main also skips entries if btc_ok).
        has_btc_rsi = 'btc_rsi' in market_data
        has_btc_ret60 = 'btc_ret60' in market_data
        btc_rsi = market_data.get('btc_rsi')
        btc_ret60 = market_data.get('btc_ret60')
        risk_level = 'full' if breadth >= self.config.breadth_threshold else 'half'

        if breadth < self.config.breadth_gate:
            logger.info(
                "Breadth %.2f below entry gate %.2f — no entries this scan",
                breadth, self.config.breadth_gate,
            )
            return []

        def quality_tier(direction: str, symbol: str) -> tuple[str, str]:
            """A–D quality label from the 3-year trade study (REPORT §6f):
            LONG pays when breadth confirms (>= threshold); the best SHORTs
            fire when breadth is collapsing (< threshold) or very high;
            mid-breadth shorts and shorts on BTC itself are the weak sets."""
            thr = self.config.breadth_threshold
            if direction == 'BUY':
                if breadth >= thr:
                    return 'A', f"trend-confirmed long (breadth {breadth:.2f})"
                return 'C', f"low-breadth long (breadth {breadth:.2f})"
            if symbol == 'BTCUSDT':
                return 'D', "short on BTC (historically ~breakeven)"
            if breadth < thr:
                return 'B', f"flush short (breadth {breadth:.2f})"
            if breadth >= 0.5:
                return 'B', f"high-breadth short (breadth {breadth:.2f})"
            return 'C', f"mid-breadth short (breadth {breadth:.2f})"

        signals = []
        skipped_quality = 0
        skipped_strong_rs = 0
        # Held positions must not re-trigger their own entry. Normalize to
        # base names so 1000x contract names (1000PEPEUSDT) match spot names.
        def _base(sym: str) -> str:
            b = sym.replace('USDT', '')
            return b[4:] if b.startswith('1000') else b

        skip_bases = {_base(s) for s in (skip_symbols or set())}
        excluded = self.config.exclude_symbols
        for symbol, d in market_data['symbols'].items():
            if skip_bases and _base(symbol) in skip_bases:
                continue
            # Config-level exclusions (EXCLUDE_SYMBOLS, e.g. BTCUSDT whose
            # lot minimum cannot fit the account) never generate entries —
            # they still count toward the breadth/regime gates upstream.
            if symbol in excluded:
                continue
            atr_pct_i = d['atr'] / d['close'] * 100.0 if d['close'] else 0
            if atr_pct_i < self.config.atr_min_pct or atr_pct_i > self.config.atr_max_pct:
                continue
            has_adx = 'adx' in d
            adx_f = None
            if has_adx:
                try:
                    adx_f = float(d['adx'])
                except (TypeError, ValueError):
                    adx_f = float('nan')
            has_range = 'range_atr' in d
            range_atr_f = None
            if has_range:
                try:
                    range_atr_f = float(d['range_atr'])
                except (TypeError, ValueError):
                    range_atr_f = float('nan')
            has_ret20 = 'ret20' in d
            ret20_f = None
            if has_ret20:
                try:
                    ret20_f = float(d['ret20'])
                except (TypeError, ValueError):
                    ret20_f = float('nan')

            # Sunday-open flip candles are skipped (weekend liquidity)
            if self.config.skip_sunday and d['flip_candle_open'].dayofweek == 6:
                continue

            if d['flip'] == 1 and d['close'] > d['ema200']:
                direction = 'BUY'
            elif d['flip'] == -1 and btc_dir == -1:
                direction = 'SELL'
            else:
                continue

            close_i = d['close']
            atr_i = d['atr']
            # Round-8 entry-quality gates. BTC momentum context comes from
            # prepare_market_data; a present-but-NaN value blocks entries
            # (partial-data safety), while omitted keys keep unit payloads
            # compatible.
            dist_ema200 = d.get('dist_ema200')
            if dist_ema200 is None or not np.isfinite(dist_ema200):
                dist_ema200 = (close_i / d['ema200'] - 1.0) if d['ema200'] else float('nan')
            if direction == 'BUY':
                if getattr(self.config, 'skip_strong_rs_longs', False) \
                        and bool(d.get('rs_ok', False)):
                    skipped_strong_rs += 1
                    continue
                if has_btc_rsi and (btc_rsi is None or not np.isfinite(btc_rsi)
                                    or btc_rsi < self.config.btc_rsi_long_min):
                    continue
                if not np.isfinite(dist_ema200) or \
                        dist_ema200 > self.config.long_max_ema_dist + 1e-12:
                    continue
                # Round-10: skip tiny indecisive long flip candles.
                if getattr(self.config, 'long_min_range_atr', 0.0) > 0 \
                        and has_range:
                    if range_atr_f is None or not np.isfinite(range_atr_f) or \
                            range_atr_f < self.config.long_min_range_atr - 1e-12:
                        continue
            else:
                if has_btc_ret60 and (btc_ret60 is None or not np.isfinite(btc_ret60)
                                      or btc_ret60 > self.config.short_btc_ret60_max):
                    continue
                # Round-9/10 short filters: skip exhausted high-ADX trends,
                # low-volatility shorts and post-capitulation entries.
                if atr_pct_i < getattr(self.config, 'short_atr_min_pct', 0.0):
                    continue
                if has_adx:
                    if adx_f is None or not np.isfinite(adx_f) or \
                            adx_f > self.config.short_adx_max + 1e-12:
                        continue
                if has_ret20:
                    if ret20_f is None or not np.isfinite(ret20_f) or \
                            ret20_f < self.config.short_min_ret20 - 1e-12:
                        continue
            quality, quality_reason = quality_tier(direction, symbol)
            # Quality filter (REPORT §6f): default trades only A/B — the
            # weak C/D sets historically had negative expectancy.
            if quality not in self.config.quality_tiers:
                skipped_quality += 1
                continue
            signals.append({
                'symbol': symbol,
                'direction': direction,
                'price': round(close_i, 8),
                'ema200': round(d['ema200'], 8),
                'atr': round(atr_i, 8),
                'atr_pct': round(atr_i / close_i * 100.0, 4),
                'supertrend_value': round(d['supertrend_value'], 8),
                'interval': market_data.get('interval', '4h'),
                'strategy': 'st_trail_v2',
                'candle_time': d['candle_time'],
                # open time of the flip candle — PositionTracker derives the
                # entry bar (next bar) from this; must never be dropped
                'flip_candle_open': d['flip_candle_open'].isoformat(),
                'breadth': round(breadth, 4),
                'risk_level': risk_level,
                'vol_ratio': round(float(d.get('vol_ratio', 0.0) or 0.0), 4),
                'dist_ema200': round(float(dist_ema200), 6),
                'btc_rsi': (round(float(btc_rsi), 2)
                            if btc_rsi is not None and np.isfinite(btc_rsi) else None),
                'btc_ret60': (round(float(btc_ret60), 6)
                              if btc_ret60 is not None and np.isfinite(btc_ret60) else None),
                'adx': (round(adx_f, 4)
                        if has_adx and adx_f is not None
                        and np.isfinite(adx_f) else None),
                'range_atr': (round(range_atr_f, 4)
                              if has_range and range_atr_f is not None
                              and np.isfinite(range_atr_f) else None),
                'ret20': (round(ret20_f, 6)
                          if has_ret20 and ret20_f is not None
                          and np.isfinite(ret20_f) else None),
                # Round-7 RS-vs-BTC tier (longs only): True when the
                # symbol/BTC ratio sits above its EMA(RS_FILTER_EMA).
                # Absent (pre-round-7 payloads) -> weak -> full margin.
                'rs_ok': bool(d.get('rs_ok', False)),
                'btc_dir': btc_dir,
                'quality': quality,
                'quality_reason': quality_reason,
                # Same floor the tracker/engine apply: max(INITIAL_STOP_ATR_MULT xATR, 2% of
                # price). Without it the alerted stop is wider than the one
                # actually enforced whenever ATR% < 0.4.
                'initial_stop': round(close_i - (1 if direction == 'BUY' else -1)
                                      * max(self.config.initial_stop_atr_mult * atr_i,
                                            0.02 * close_i), 8),
                'detected_at': datetime.now(timezone.utc).isoformat(),
                'source': self._get_symbol_source(symbol, volume_list, marketcap_list),
            })
        if skipped_quality:
            logger.info("Quality filter %s skipped %d signal(s) this scan",
                        ",".join(sorted(self.config.quality_tiers)),
                        skipped_quality)
        if skipped_strong_rs:
            logger.info("Strong-RS long filter skipped %d signal(s) this scan",
                        skipped_strong_rs)
        return signals

    def fetch_candles(self, symbol: str, interval: str, limit: int = 100,
                      retries: int = 3) -> pd.DataFrame:
        """
        Fetches OHLCV candles from Binance for a symbol/interval.
        Returns DataFrame with columns: open, high, low, close, volume
        containing only closed candles (the live candle is dropped).
        Honors 429/418 Retry-After so a rate-limit burst doesn't silently
        drop symbols from the scan; retries transient network/5xx errors.
        Successful closed-candle frames are cached briefly (10 min) so the
        EMA-cross pass 5 minutes after the ST pass reuses the same data.
        """
        cache_key = (symbol, interval, limit)
        if self._candles_cache:
            cached = self._candles_cache.get(cache_key)
            if cached is not None:
                if cached[0] > time.time():
                    return cached[1].copy()
                self._candles_cache.pop(cache_key, None)

        url = f"{self.base_url}/api/v3/klines"
        params = {
            'symbol': symbol,
            'interval': interval,
            # +1 so that after the live candle is trimmed below, callers
            # still receive the full `limit` of closed candles.
            'limit': min(limit + 1, 1000)
        }
        attempts = max(1, int(retries or 1))
        raw = None
        last_error = None
        for attempt in range(attempts):
            try:
                response = self._session.get(url, params=params, timeout=10)
            except requests.RequestException as e:
                last_error = e
                if attempt + 1 < attempts:
                    time.sleep(min(1.0 * (2 ** attempt), 4))
                continue

            status = response.status_code
            if status in (429, 418):
                wait = self._retry_after_seconds(response, float(2 ** attempt))
                logger.warning(
                    f"{symbol} {interval}: rate limited ({status}), "
                    f"backing off {min(wait, 30):g}s "
                    f"(attempt {attempt + 1}/{attempts})")
                if attempt + 1 < attempts:
                    time.sleep(min(wait, 30))
                continue
            if status >= 500:
                last_error = RuntimeError(
                    f"HTTP {status}: {str(getattr(response, 'text', ''))[:120]}")
                if attempt + 1 < attempts:
                    time.sleep(min(1.0 * (2 ** attempt), 4))
                continue
            try:
                response.raise_for_status()
                raw = response.json()
                if not isinstance(raw, list):
                    raise ValueError("unexpected kline payload")
                last_error = None
                break
            except Exception as e:
                last_error = e
                if attempt + 1 < attempts:
                    time.sleep(min(1.0 * (2 ** attempt), 4))

        if raw is None:
            logger.error(f"{symbol} {interval}: candle fetch failed after "
                         f"{attempts} attempt(s): {last_error}")
            return None
        if not raw or len(raw) < 2:
            return None

        try:
            df = pd.DataFrame(raw, columns=[
                'timestamp', 'open', 'high', 'low', 'close', 'volume',
                'close_time', 'quote_volume', 'trades', 'taker_buy_base',
                'taker_buy_quote', 'ignore'
            ])

            # Check if last candle is actually closed before discarding.
            # Compare against Binance server time (offset-corrected), not a
            # drifting local clock: a fast clock can otherwise treat the
            # live candle as final.
            now_ms = self._binance_now_ms()
            last_close_ms = int(df['close_time'].iloc[-1])
            if last_close_ms > now_ms + 5000:
                df = df.iloc[:-1]
                logger.debug(f"{symbol} {interval}: Excluded incomplete last candle")
            if len(df) < 1:
                return None

            # Cache validity must not cross the NEXT candle close: a startup
            # scan at 03:59 caching the 20:00 candle must expire at 04:00,
            # otherwise the 04:05 scheduled scan reuses stale bars and misses
            # the newly closed 00:00 candle. 10 minutes is the cap so the
            # :05 ST pass and :10 EMA-cross pass share one fetch.
            last_open_ms = int(df['timestamp'].iloc[-1])
            last_closed_close_ms = int(df['close_time'].iloc[-1])
            step_ms = max(1, last_closed_close_ms - last_open_ms + 1)
            ms_to_next_close = max(
                0, last_open_ms + 2 * step_ms - now_ms)
            cache_expiry = time.time() + min(
                self._candles_cache_ttl, ms_to_next_close / 1000.0 + 1.0)

            df['timestamp'] = pd.to_datetime(df['timestamp'], unit='ms')
            for col in ['open', 'high', 'low', 'close', 'volume']:
                df[col] = df[col].astype(float)
            df['close_time'] = pd.to_datetime(df['close_time'], unit='ms', utc=True)
            # Drop rows with unusable prices (malformed upstream rows)
            df = df.dropna(subset=['open', 'high', 'low', 'close'])
            if len(df) < 1:
                return None

            df = df.rename(columns={'timestamp': 'open_time'})
            df.set_index('open_time', inplace=True)
            out = df[['open', 'high', 'low', 'close', 'volume', 'close_time']]
            if len(self._candles_cache) >= self._candles_cache_max:
                now = time.time()
                for k in [k for k, v in list(self._candles_cache.items())
                          if v[0] <= now][:max(1, len(self._candles_cache) // 4)]:
                    self._candles_cache.pop(k, None)
            self._candles_cache[cache_key] = (cache_expiry, out.copy())
            return out
        except Exception as e:
            logger.debug(f"Candle parse failed for {symbol} {interval}: {e}")
            return None
