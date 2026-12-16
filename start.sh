#!/usr/bin/env bash
set -euo pipefail

# Always start from the project folder, no matter where the script is called from.
cd "$(dirname "${BASH_SOURCE[0]}")"

if [[ ! -f .env ]]; then
  echo "ERROR: .env not found in $(pwd)" >&2
  echo "Copy .env.example to .env and fill in your settings first." >&2
  exit 1
fi

if command -v python >/dev/null 2>&1; then
  PY=python
elif command -v python3 >/dev/null 2>&1; then
  PY=python3
else
  echo "ERROR: python/python3 not found in PATH" >&2
  exit 1
fi

if [[ ! -f main.py ]]; then
  echo "ERROR: main.py not found in $(pwd)" >&2
  exit 1
fi

export PYTHONIOENCODING="${PYTHONIOENCODING:-utf-8}"
echo "Starting TradeEdge from $(pwd) ..."
exec "$PY" main.py "$@"
