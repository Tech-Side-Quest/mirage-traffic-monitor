#!/usr/bin/env bash
# MIRAGE PLAYGROUND: one-time setup. Needs network once; everything after runs offline.
#
#   1. picks a Python 3.11–3.13 interpreter (override with MIRAGE_PYTHON=/path/to/python3.12)
#   2. creates an isolated virtual environment in ./.venv (nothing global is touched)
#   3. installs the pinned dependencies from requirements.lock.txt
#   4. downloads the official Mirage weights (~21.6 MB) and Cactus engine (~1.6 MB)
#      from Cactus Compute's Hugging Face repositories at pinned commits, verifies
#      their SHA-256 checksums and stores them in ./models
#   5. runs an offline smoke test on a bundled CC0 demo photo
#
# Tested on macOS (Apple Silicon). Other platforms are untested; see README.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
VENV="$ROOT/.venv"
export CACTUS_TELEMETRY=0 DO_NOT_TRACK=1   # opt out of the Cactus SDK usage counter everywhere

bold() { printf "\033[1m%s\033[0m\n" "$*"; }
step() { printf "\n\033[1m[setup %s]\033[0m %s\n" "$1" "$2"; }
fail() { printf "\n\033[1;31m[setup] error:\033[0m %s\n" "$*" >&2; exit 1; }

bold "MIRAGE PLAYGROUND · Tech Side Quest · Experiment 001"

# --- platform ---------------------------------------------------------------
OS="$(uname -s)"; ARCH="$(uname -m)"
step 1/5 "platform: $OS $ARCH"
if [[ "$OS" == "Darwin" && "$ARCH" == "arm64" ]]; then
  echo "  macOS on Apple Silicon: the tested configuration."
elif [[ "${MIRAGE_ALLOW_UNTESTED:-0}" == "1" ]]; then
  echo "  WARNING: $OS $ARCH is untested. Continuing because MIRAGE_ALLOW_UNTESTED=1."
else
  fail "$OS $ARCH is untested. The project was only verified on macOS / Apple Silicon.
       Cactus publishes engines for other platforms, so it may work:
       re-run with MIRAGE_ALLOW_UNTESTED=1 ./setup.sh to try anyway."
fi

# --- python -----------------------------------------------------------------
py_ok() {  # accept 3.11 <= version < 3.14
  "$1" -c 'import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] < (3,14) else 1)' >/dev/null 2>&1
}
PY=""
if [[ -n "${MIRAGE_PYTHON:-}" ]]; then
  py_ok "$MIRAGE_PYTHON" || fail "MIRAGE_PYTHON=$MIRAGE_PYTHON is not Python 3.11–3.13"
  PY="$MIRAGE_PYTHON"
else
  for c in python3.12 python3.13 python3.11 python3; do
    if command -v "$c" >/dev/null 2>&1 && py_ok "$(command -v "$c")"; then PY="$(command -v "$c")"; break; fi
  done
fi
step 2/5 "isolated environment: $VENV"
if [[ -x "$VENV/bin/python" ]] && py_ok "$VENV/bin/python"; then
  echo "  reusing existing .venv ($("$VENV/bin/python" --version))"
elif [[ -n "$PY" ]]; then
  echo "  creating venv with $PY ($("$PY" --version))"
  "$PY" -m venv "$VENV" || fail "could not create a virtual environment with $PY"
elif command -v uv >/dev/null 2>&1; then
  echo "  no Python 3.11–3.13 on PATH; using uv to provision Python 3.12"
  uv venv --python 3.12 --seed "$VENV" || fail "uv could not create a Python 3.12 environment"
else
  fail "Python 3.11, 3.12 or 3.13 is required and none was found.
       Install one, e.g.  brew install python@3.12   (or https://www.python.org/downloads/)
       then re-run ./setup.sh, or point MIRAGE_PYTHON at an interpreter."
fi
VPY="$VENV/bin/python"

# --- dependencies -----------------------------------------------------------
step 3/5 "installing pinned dependencies (requirements.lock.txt)"
"$VPY" -m pip install --disable-pip-version-check --quiet --upgrade pip \
  || fail "could not upgrade pip (check your network connection)"
if ! "$VPY" -m pip install --disable-pip-version-check --progress-bar on -r requirements.lock.txt; then
  fail "dependency installation failed. Check your network connection and Python version
       ($("$VPY" --version)). The lock file was produced on Python 3.12 / macOS arm64."
fi

# --- model ------------------------------------------------------------------
step 4/5 "downloading + verifying the official Mirage weights and Cactus engine"
echo "  source: huggingface.co/Cactus-Compute/mirage and huggingface.co/Cactus-Compute/cactus (pinned commits)"
"$VPY" scripts/fetch_model.py \
  || fail "model download or verification failed. Check your connection to huggingface.co and retry.
       Partial downloads are safe to retry; files are only used after their SHA-256 matches."

# --- smoke test -------------------------------------------------------------
step 5/5 "offline smoke test on samples/demo_desk.jpg"
if "$VPY" scripts/smoke_test.py > "$ROOT/.smoke-test.log" 2>&1; then
  grep -E "parameters|weights bytes|backend|inference on|decode" "$ROOT/.smoke-test.log" | sed 's/^/  /'
  rm -f "$ROOT/.smoke-test.log"
else
  cat "$ROOT/.smoke-test.log" >&2
  fail "smoke test failed (log above, also in .smoke-test.log)"
fi

bold ""
bold "Setup complete. Start the playground with:  ./start.sh   →   http://localhost:8000"
