#!/usr/bin/env bash
# Create the venv (first run), install deps, and start the API with reload.
set -euo pipefail
cd "$(dirname "$0")"

PY="${PYTHON:-python3}"

if [ ! -d .venv ]; then
  echo "Creating virtualenv (.venv)…"
  "$PY" -m venv .venv
fi

# shellcheck disable=SC1091
source .venv/bin/activate
pip install --quiet --upgrade pip
pip install --quiet -r requirements.txt

# Load local secrets/config (gitignored) so e.g. ANTHROPIC_API_KEY reaches the app.
if [ -f .env ]; then
  echo "Loading .env"
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

exec uvicorn app.main:app --reload --host 0.0.0.0 --port "${PORT:-8000}"
