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

# Reachable from the LAN by default, because that is what the product asks for. The app's
# own Settings ▸ server-override help says "On a phone, use your computer's address (e.g.
# http://192.168.1.20:8000)", and this script is the server it means — bound to loopback
# it answers the Mac and nothing else, and a phone gets connection-refused with nothing on
# screen here to connect it to. Keep it local when you are not testing on a device:
#     HOST=127.0.0.1 ./run.sh
#
# What binding the network exposes is said out loud on every start instead, because it is
# real: this is a RELOADING dev server with /docs enabled and the classic register/login
# paths open — both are closed only by env vars set on the ECS task, so locally they are
# always on — serving whatever database the .env above named.
HOST="${HOST:-0.0.0.0}"

case "$HOST" in
  127.0.0.1 | localhost | ::1 | "") ;;
  *)
    # Never network-reachable AND pointed at production. The runbooks hand out the
    # production DSN for one-off migrations and .env is sourced above without comment, so
    # the two drift together silently; Aurora's own firewall is a single residential /32 —
    # this machine — so it would not stop it either. Every variable a store resolves its
    # DSN from is checked, not just DATABASE_URL: a .env that names Aurora only through
    # the library's own override — the natural thing while debugging the shelf sync — is
    # exactly as exposed. tests/test_deploy_artifacts.py derives this list from the
    # resolve_dsn calls in app/ and fails when a store's variable is missing here.
    if [ "${TENTACLE_ALLOW_REMOTE_DB_BIND:-0}" != "1" ]; then
      for dsn in "${DATABASE_URL:-}" "${TENTACLE_COMMUNITY_DB:-}" \
                 "${TENTACLE_ANALYTICS_DB:-}" "${TENTACLE_STUDENT_DB:-}" \
                 "${TENTACLE_LESSONS_DB:-}" "${TENTACLE_LIBRARY_USER_DB:-}"; do
        case "$dsn" in
          *rds.amazonaws.com*)
            echo "REFUSING to bind $HOST while a database URL points at Aurora." >&2
            echo "  That serves the production database — accounts, classroom rosters," >&2
            echo "  under-13 records — to everyone on this network, through a dev server" >&2
            echo "  with /docs and open registration." >&2
            echo "  Point .env at a local database, or keep it off the network with" >&2
            echo "  HOST=127.0.0.1 ./run.sh" >&2
            echo "  Deliberate, on a network you trust: TENTACLE_ALLOW_REMOTE_DB_BIND=1" >&2
            exit 1
            ;;
        esac
      done
    fi
    echo "==> listening on $HOST:${PORT:-8000} — reachable from every device on this"
    echo "    network, including /docs and open sign-up. Local only: HOST=127.0.0.1 ./run.sh"
    ;;
esac

exec uvicorn app.main:app --reload --host "$HOST" --port "${PORT:-8000}"
