#!/usr/bin/env bash
# MIRAGE: launch the local vision playground at http://localhost:8000
# Runs fully offline: no telemetry, no Hugging Face requests, localhost only.
#   MIRAGE_PORT=8001 ./start.sh      # another port
#   MIRAGE_THREADS=0 ./start.sh      # let the engine choose its thread count
#   ./start.sh --no-browser          # do not open a browser tab
set -euo pipefail
cd "$(dirname "$0")"
ENV="$(pwd)/.venv"

if [[ ! -x "$ENV/bin/python" || ! -f models/mirage.cact || ! -f models/engine/libcactus.dylib ]]; then
  echo "[start] not set up yet; running ./setup.sh first (needs network once)"
  ./setup.sh
fi

export CACTUS_TELEMETRY=0 HF_HUB_OFFLINE=1 DO_NOT_TRACK=1
export MIRAGE_HOST="${MIRAGE_HOST:-127.0.0.1}" MIRAGE_PORT="${MIRAGE_PORT:-8000}"
URL="http://localhost:${MIRAGE_PORT}"

if lsof -nP -iTCP:"$MIRAGE_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[start] port $MIRAGE_PORT is already in use. Is MIRAGE already running? Try $URL or MIRAGE_PORT=8001 ./start.sh"
  exit 1
fi

if [[ "${1:-}" != "--no-browser" ]]; then
  ( for _ in $(seq 1 60); do
      if curl -fsS "$URL/api/status" >/dev/null 2>&1; then
        if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; fi
        exit 0
      fi
      sleep 0.5
    done ) &
fi

echo "[start] MIRAGE PLAYGROUND · Local Vision Intelligence → $URL   (Ctrl+C to stop)"
exec "$ENV/bin/python" -m backend.server
