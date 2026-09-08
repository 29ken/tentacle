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

# Load local secrets/config (gitignored) so e.g. DATABASE_URL reaches the app.
if [ -f .env ]; then
  echo "Loading .env"
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

# Loopback by default. This is a RELOADING dev server with /docs enabled and the classic
# register/login paths open — both are closed only by env vars set on the ECS task, so
# locally they are always on — serving whatever database the .env above named. Bound to
# 0.0.0.0 on a café or school network, every device on that Wi-Fi gets the full route
# map and an open sign-up, and no CORS or Cloudflare check is in the path for a
# non-browser client. Device testing genuinely needs the LAN address, so ask for it:
#     HOST=0.0.0.0 ./run.sh
HOST="${HOST:-127.0.0.1}"

# …but never network-reachable AND pointed at production. The runbooks hand out the
# production DSN for one-off migrations, and .env is sourced above without comment, so
# the two can drift together silently; Aurora's own firewall is a single residential
# /32 — this machine — so it would not stop it either.
case "$HOST" in
  127.0.0.1 | localhost | ::1 | "") ;;
  *)
    if [ "${TENTACLE_ALLOW_REMOTE_DB_BIND:-0}" != "1" ]; then
      for dsn in "${DATABASE_URL:-}" "${TENTACLE_COMMUNITY_DB:-}" \
                 "${TENTACLE_ANALYTICS_DB:-}" "${TENTACLE_STUDENT_DB:-}"; do
        case "$dsn" in
          *rds.amazonaws.com*)
            echo "REFUSING to bind $HOST while a database URL points at Aurora." >&2
            echo "  That serves the production database — accounts, classroom rosters," >&2
            echo "  under-13 records — to everyone on this network, through a dev server" >&2
            echo "  with /docs and open registration." >&2
            echo "  Point .env at a local database, or bind loopback (drop HOST=)." >&2
            echo "  Deliberate, on a network you trust: TENTACLE_ALLOW_REMOTE_DB_BIND=1" >&2
            exit 1
            ;;
        esac
      done
    fi
    ;;
esac

exec uvicorn app.main:app --reload --host "$HOST" --port "${PORT:-8000}"
