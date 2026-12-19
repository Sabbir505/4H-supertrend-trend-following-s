"""Static server for the exported frontend (frontend/dist).

Why not `python -m http.server`:

* this machine's mimetypes map has no entry for .woff2, so the fonts go out as
  application/octet-stream; the browser then discards the <link rel=preload>
  tags ("preloaded but not used") and fetches every font a second time;
* the stock server is single-threaded, so the page's chunks and fonts load one
  after another;
* it sends no Cache-Control, so content-hashed assets are re-validated on every
  visit while the HTML may be served from the heuristic cache.

The handler below fixes all three: proper font/types, threading, immutable
caching for hashed assets and no-cache for everything else (so a fresh
`next build` shows up on the next reload).
"""

from __future__ import annotations

import argparse
import functools
import http.server
from pathlib import Path

DIST_DIR = Path(__file__).resolve().parent / "dist"


class ExportHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".woff2": "font/woff2",
        ".woff": "font/woff",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
    }

    def end_headers(self) -> None:
        if self.path.startswith("/_next/static/"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format, *args) -> None:  # noqa: A002 - stdlib signature
        # Only failures are worth a line; a page load is dozens of assets.
        status = str(args[1]) if len(args) > 1 else ""
        if status.startswith(("4", "5")):
            super().log_message(format, *args)


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve frontend/dist on localhost.")
    parser.add_argument("--port", type=int, default=3001)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--directory", default=str(DIST_DIR))
    args = parser.parse_args()

    handler = functools.partial(ExportHandler, directory=args.directory)
    server = http.server.ThreadingHTTPServer((args.bind, args.port), handler)
    print(f"Serving {args.directory} on http://{args.bind}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
