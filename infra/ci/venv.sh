#!/usr/bin/env bash
# One cached virtualenv, shared safely by the runners on this host.
#
#     VENV="$(infra/ci/venv.sh <key> [pip install args...])"
#
# Prints the venv's path on stdout — everything else goes to stderr — and builds it
# first when this key has not been built this ISO week. The three venvs CI keeps (the
# server suite's, cfn-lint's, pip-audit's) all come through here, because the rules
# below were written once for the server venv and then copied by hand for the tool
# venvs without the two parts that matter, and a venv that skips them is not a
# smaller problem than one that has them — it is the same problem in the component
# whose job is to say "no known advisories".
#
# The key includes the ISO week, so a venv is never rebuilt in place: a rebuild is a
# NEW directory nobody is reading, and the retired one is swept only once no live job
# could still hold it (a job is capped at 60 minutes; the sweep waits 8 days). That is
# also what bounds what a PR's tests can leave inside the interpreter every later run
# imports — to a week, not "until someone edits requirements.txt". Only an isolated
# runner closes that (docs/self-hosted-runner.md § Trust boundary).
#
# Concurrency. Several runners share $HOME, so two jobs can want the same not-yet-built
# venv at once:
#   - Readiness is a MARKER FILE written after pip returns 0, never `bin/<tool>`: pip
#     drops the console script in partway through the install, and a job testing for
#     the binary would call a tree still missing numpy ready.
#   - The build takes a lock (mkdir is the atomic test-and-set; `[ -e ]` then mkdir is
#     not), so the loser waits for the winner instead of installing over the top of it.
#   - A lock is stale when its BUILDER is dead, not when it is old. The builder touches
#     the lock every VENV_HEARTBEAT_S seconds while pip runs, so a legitimately slow
#     install (this runner is on home broadband: one 30 MB wheel is ~15 minutes) keeps
#     its lock, and a lock whose heartbeat has stopped for VENV_STALE_S is reclaimed.
#     Reclaiming on age alone deleted a live builder's tree from under its pip.
#
# The interpreter is $PYTHON when the caller sets it (ci.yml's python.sh step does), and
# otherwise the one the server image runs (infra/ci/python-version.sh). Its version is
# part of the key, taken from the interpreter itself rather than its name: the key was
# once the requirements hash and the week alone, which meant the week the image moved
# from 3.11 to 3.12 a venv built by the old interpreter that Monday answered for the
# new one — pins resolved for cp311, tested green, uninstallable in the image. The
# tool venvs (cfn-lint, pip-audit) get the same treatment for free, which is the point
# of one script.
set -euo pipefail

KEY="${1:?usage: venv.sh <key> [pip install args...]}"
shift

PYTHON="${PYTHON:-python$("$(dirname "$0")/python-version.sh")}"
PY_TAG="py$("$PYTHON" -c 'import sys; print("%d.%d" % sys.version_info[:2])')"

VENVS="$HOME/actions-runner/_venvs"
WEEK="$(date -u +%GW%V)"
VENV="$VENVS/$KEY-$PY_TAG-$WEEK"
READY="$VENV/.ready"
LOCK="$VENVS/.build-$KEY-$PY_TAG-$WEEK.lock"
HEARTBEAT_S="${VENV_HEARTBEAT_S:-60}"
STALE_S="${VENV_STALE_S:-300}"
WAIT_MAX_S="${VENV_WAIT_MAX_S:-3000}"
mkdir -p "$VENVS"

log() { echo "$*" >&2; }

lock_is_stale() {   # no heartbeat for STALE_S — the builder is gone
  local touched now
  touched="$(stat -f %m "$LOCK" 2>/dev/null || stat -c %Y "$LOCK" 2>/dev/null || echo 0)"
  now="$(date +%s)"
  [ "$((now - touched))" -gt "$STALE_S" ]
}

if [ -e "$READY" ]; then
  log "Reusing venv $KEY ($PY_TAG, $WEEK)"
else
  waited=0
  until mkdir "$LOCK" 2>/dev/null; do
    if lock_is_stale; then
      log "Build lock for $KEY has had no heartbeat for ${STALE_S}s — its builder is gone; reclaiming it."
      rm -rf "$LOCK"
      continue
    fi
    if [ "$waited" -ge "$WAIT_MAX_S" ]; then
      log "::error::waited $((WAIT_MAX_S / 60))m for another job to build venv $KEY, and it is still alive."
      exit 1
    fi
    if [ "$((waited % 60))" -eq 0 ]; then
      log "Another job is building venv $KEY — waiting (${waited}s)"
    fi
    sleep 10
    waited=$((waited + 10))
  done
  echo "$$" > "$LOCK/owner"
  # The heartbeat: refreshed while this process lives, so a waiter can tell a slow
  # build from a dead one. Killed with the lock on every exit path. Its stdio is
  # detached because the caller captures this script's stdout with $(...), which
  # waits for every writer to close — including a sleeping child that inherited it.
  ( while sleep "$HEARTBEAT_S"; do touch "$LOCK" 2>/dev/null || exit 0; done ) >/dev/null 2>&1 &
  HEARTBEAT_PID=$!
  trap 'pkill -P "$HEARTBEAT_PID" 2>/dev/null || true; kill "$HEARTBEAT_PID" 2>/dev/null || true; rm -rf "$LOCK"' EXIT

  # Re-test under the lock: the job we queued behind may have just finished the very
  # build we were about to start.
  if [ -e "$READY" ]; then
    log "Another job built venv $KEY while we waited — reusing it."
  else
    log "Building a fresh venv $KEY ($PY_TAG, $WEEK)"
    rm -rf "$VENV"
    "$PYTHON" -m venv "$VENV"
    "$VENV/bin/python" -m pip install --quiet --upgrade pip 1>&2
    if [ "$#" -gt 0 ]; then
      "$VENV/bin/pip" install --quiet "$@" 1>&2
    fi
    # Last, and only on success — this is what makes the venv readable.
    touch "$READY"
  fi
fi

# Sweep venvs no key can reach any more, whatever tool they belong to. Untouched for 8
# days means no running job holds them (60-minute cap), which is what makes deleting
# safe while other runners are mid-suite; left unswept they accumulate at ~700 MB each
# and the host disk is what bounds the runner count. Stale lock directories go the
# same way.
find "$VENVS" -maxdepth 1 -mindepth 1 -mtime +8 -exec rm -rf {} + 2>/dev/null || true

echo "$VENV"
