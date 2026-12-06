#!/usr/bin/env bash

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

SCRIPT_DIR=""
if command -v python3 >/dev/null 2>&1; then
  SCRIPT_DIR="$(python3 -c 'import os,sys; print(os.path.dirname(os.path.realpath(sys.argv[1])))' "$0" 2>/dev/null || true)"
fi
if [ -z "$SCRIPT_DIR" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
fi
cd "$SCRIPT_DIR" || exit 1

if [ -d "$SCRIPT_DIR/.git" ] && command -v git >/dev/null 2>&1; then
  git -c http.lowSpeedLimit=1 -c http.lowSpeedTime=3 pull --ff-only >/dev/null 2>&1 || true
fi

killall PTPCamera ptpcamerad >/dev/null 2>&1 || true

if [ -x "$SCRIPT_DIR/.venv/bin/python" ]; then
  PYTHON_BIN="$SCRIPT_DIR/.venv/bin/python"
else
  PYTHON_BIN="$(command -v python3)"
fi

(sleep 2 && open "http://localhost:8000") >/dev/null 2>&1 &

"$PYTHON_BIN" "$SCRIPT_DIR/app.py"
STATUS=$?
if [ "$STATUS" -ne 0 ]; then
  echo ""
  read -r -p "App stopped (exit $STATUS). Press Enter to close..."
fi
