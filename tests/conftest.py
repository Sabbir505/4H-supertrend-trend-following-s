"""
Session-wide test sandbox.

pytest imports conftest.py BEFORE any test module, so the trackers'
module-level paths (SIGNALS_FILE / POSITIONS_FILE / TRADES_FILE) always
resolve inside a throwaway temp dir — even when a test module import pulls
signal_tracker in first (test_ema_cross does, alphabetically before
test_regression). Without this, whichever module imports first freezes the
path, and the live bot's signals.json becomes the test target.

The chdir is defense-in-depth: any future hard-coded relative path also
lands in the sandbox instead of clobbering live state.
"""

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Force a non-empty .env (validate() refuses to start without one).
if not os.environ.get("TELEGRAM_BOT_TOKEN"):
    os.environ["TELEGRAM_BOT_TOKEN"] = "test-token"
if not os.environ.get("TELEGRAM_CHAT_ID"):
    os.environ["TELEGRAM_CHAT_ID"] = "test-chat-id"

SANDBOX = Path(
    os.environ.get("TRADEEDGE_TEST_SANDBOX")
    or tempfile.mkdtemp(prefix="tradeedge_tests_")
)
os.environ["TRADEEDGE_TEST_SANDBOX"] = str(SANDBOX)
os.environ.setdefault("SIGNALS_FILE", str(SANDBOX / "signals.json"))
os.environ.setdefault("POSITIONS_FILE", str(SANDBOX / "data" / "positions.json"))
os.environ.setdefault("TRADES_FILE", str(SANDBOX / "data" / "trade_history.json"))
os.environ.setdefault("SIGNALS_DATA_DIR", str(SANDBOX / "data" / "signals"))
(SANDBOX / "data").mkdir(parents=True, exist_ok=True)
os.chdir(SANDBOX)
