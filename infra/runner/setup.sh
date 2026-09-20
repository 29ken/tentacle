#!/usr/bin/env bash
#
# Prepare this Mac to act as the CI runner for tentacle.
#
#   ./infra/runner/setup.sh <registration-token> [runner-name]   # register a runner
#   ./infra/runner/setup.sh --refresh [runner-name]              # an existing one
#
# Grab <registration-token> from GitHub → Settings → Actions → Runners →
# "New self-hosted runner". It is single-use and expires an hour after it is
# issued, so copy it right before running this.
#
# Safe to re-run: every step checks before it acts. Run it a second time with a
# fresh token and a new name to add a second runner (see docs/self-hosted-runner.md).
# `--refresh` is the routine re-run for a runner that is already registered — it
# rewrites the runner's PATH and tool cache (the interpreter moved, a formula was
# added) and restarts it, and needs no token because it registers nothing.

set -euo pipefail

REPO_URL="https://github.com/29ken/tentacle"
PG_FORMULA="postgresql@16"
TEST_DB="tentacle_test"
# The toolchains CI tests against, installed on the host rather than downloaded
# per run by actions/setup-*. Keep these in step with the versions ci.yml checks.
#
# node@22, not node@20: Node 20 left maintenance on 2026-04-30, and Homebrew deletes
# formulae once they are dead (node@18 went that way). When the node@20 keg is disabled
# the next `brew upgrade`/`brew cleanup` on this Mac takes it away, the .path entry
# written below points at nothing, and every client job on the only runner this repo
# has starts resolving node to whatever the host uses day to day. ci.yml refuses a
# Node 20 runner outright now that every runner has been moved on: it is below the
# floor package.json declares, which vitest and the Capacitor CLI in the lock enforce.
NODE_FORMULA="node@22"
# The Python is not spelled here: it is whatever apps/server/Dockerfile runs, read by
# infra/ci/python-version.sh — the same script CI's venv asks. This file was one of the
# six places the interpreter used to be written, and the runner is the one that fails
# quietly when forgotten: it keeps listening with the old keg on its .path, and CI's
# own step (infra/ci/python.sh) papers over that per job. Re-run this script after the
# image moves so .path catches up; the brew install below is what puts the keg there.
PY_FORMULA="python@$("$(dirname "$0")/../ci/python-version.sh")"
# ffmpeg is not a toolchain, it is a production dependency the server shells out to:
# apps/server/Dockerfile installs it, and every phone .m4a is decoded through it. The
# pytest cases that pin its guards — the sample-rate clamp that stops a crafted
# container asking for a multi-megahertz resample, and the media-guard probes — skip
# themselves when the binary is missing, so a runner without it reports those tests as
# skipped rather than failing, which nobody reads as a loss of coverage. ci.yml's
# server job now refuses to run without it, so this must install it.
MEDIA_FORMULA="ffmpeg"

# `--refresh` in the token's place is the re-run for a registered runner: the token
# only ever reaches config.sh, which a refresh never calls, so demanding one here
# meant the documented routine re-run had to be fed a dummy.
REFRESH=""
TOKEN="${1:-}"
if [ "$TOKEN" = "--refresh" ]; then REFRESH=1; TOKEN=""; fi
RUNNER_NAME="${2:-tentacle-mac}"
RUNNER_DIR="$HOME/actions-runner/$RUNNER_NAME"
# Shared between runners on purpose — one downloaded Python/Node, not one each.
TOOLS_DIR="$HOME/actions-runner/_tools"

die() { echo "error: $*" >&2; exit 1; }

# The runner executes pull-request code — dependency install scripts, the build, the
# tests — as whoever it runs as. Say so whenever this script runs, including the
# "already registered" re-run, which is the documented routine flow. Names what is
# actually in reach on THIS account rather than lecturing in the abstract; existence
# checks only, nothing is read.
trust_notice() {
  local exposed="" p
  for p in "$HOME/.ssh" "$HOME/.aws" "$HOME/.config/gh/hosts.yml" \
           "$HOME/.docker/config.json" "$RUNNER_DIR/.credentials"; do
    [ -e "$p" ] && exposed="$exposed ~${p#"$HOME"}"
  done
  [ -z "$exposed" ] && return 0
  echo
  echo "  ⚠  This runner executes PR-authored code as $(whoami), which can read:"
  echo "    $exposed"
  echo "  Fork PRs are not run, so the trust boundary is 'who has write access to the"
  echo "  repo' — but what enforces that is GitHub (Settings > Actions > General >"
  echo "  'Fork pull request workflows'); CI's own fork check only backs it up."
  echo "  To take these out of reach, install the runner under a dedicated account"
  echo "  and mark it:  touch ~/.tentacle-ci-isolated"
  echo "  — CI then FAILS if credentials ever reappear in its HOME."
  echo "  See docs/self-hosted-runner.md § Trust boundary."
}

info() { echo "==> $*"; }

[ -n "$TOKEN" ] || [ -n "$REFRESH" ] \
  || die "no registration token given. Usage: $0 <registration-token> [runner-name], or $0 --refresh [runner-name] for one already registered"

command -v brew >/dev/null 2>&1 || die "Homebrew not found. Install it from https://brew.sh first."

# ---------------------------------------------------------------------------
# Postgres. The old CI used a throwaway `postgres:16-alpine` service container,
# which GitHub only supports on Linux runners. On macOS we keep one long-lived
# brew service instead and hand the suite the same DSN it always had:
#   postgresql://postgres:postgres@localhost:5432/tentacle_test
# ---------------------------------------------------------------------------

info "Installing $PG_FORMULA, $NODE_FORMULA, $PY_FORMULA, $MEDIA_FORMULA (skipping any already present)"
for f in "$PG_FORMULA" "$NODE_FORMULA" "$PY_FORMULA" "$MEDIA_FORMULA"; do
  brew list "$f" >/dev/null 2>&1 || brew install "$f"
done

# Google Chrome for the in-browser pitch bench (apps/app/eval/pitch — playwright
# launches it via channel:"chrome"). One cask, instead of playwright downloading
# a ~120MB chromium per version bump, which this network takes ~an hour over.
if [ ! -d "/Applications/Google Chrome.app" ] && ! brew list --cask google-chrome >/dev/null 2>&1; then
  info "Installing Google Chrome (cask) for the in-browser pitch bench"
  brew install --cask google-chrome
fi

PG_BIN="$(brew --prefix "$PG_FORMULA")/bin"
NODE_BIN="$(brew --prefix "$NODE_FORMULA")/bin"
PY_BIN="$(brew --prefix "$PY_FORMULA")/bin"
for d in "$PG_BIN" "$NODE_BIN" "$PY_BIN"; do
  [ -d "$d" ] || die "expected brew binaries at $d but the directory is missing"
done
export PATH="$PG_BIN:$PATH"

wait_for_pg() {
  local n=0
  while [ "$n" -lt "${1:-15}" ]; do
    pg_isready -h localhost -q && return 0
    n=$((n + 1)); sleep 1
  done
  return 1
}

info "Starting $PG_FORMULA as a login service (survives reboot)"
brew services start "$PG_FORMULA" >/dev/null 2>&1 || true

if ! wait_for_pg 15; then
  # `brew services start` prints "Successfully started" and then does nothing:
  # launchd accepts the job but pends the RunAtLoad spawn ("pended nondemand
  # spawn = speculative"), so runs=0 and no log is ever written. Seen on macOS
  # 26.5. kickstart forces the spawn it should have done itself.
  info "Service loaded but never spawned — forcing it (known macOS launchd quirk)"
  launchctl kickstart -p "gui/$(id -u)/homebrew.mxcl.${PG_FORMULA}" >/dev/null 2>&1 || true

  if ! wait_for_pg 15; then
    echo >&2
    echo "Postgres would not start. Useful detail:" >&2
    launchctl print "gui/$(id -u)/homebrew.mxcl.${PG_FORMULA}" 2>&1 \
      | grep -iE '(state|runs =|last exit)' | sed 's/^/  /' >&2 || true
    echo "  log: $(brew --prefix)/var/log/${PG_FORMULA}.log" >&2
    die "Postgres never came up. Starting it by hand still works: pg_ctl -D $(brew --prefix)/var/${PG_FORMULA} start"
  fi
fi

# brew's Postgres makes the current macOS user the superuser, with no `postgres`
# role at all. The suite's DSN expects postgres/postgres, so create it — that way
# ci.yml stays byte-identical to the GitHub-hosted version it replaced.
info "Ensuring the 'postgres' superuser role exists"
if ! psql -h localhost -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='postgres'" | grep -q 1; then
  createuser -h localhost -s postgres
fi
psql -h localhost -d postgres -c "ALTER ROLE postgres WITH LOGIN PASSWORD 'postgres'" >/dev/null

info "Ensuring the scratch database '$TEST_DB' exists"
# NB: scratch only. Every pg_db test drops and recreates its `public` schema, so
# this must never point at anything real.
if ! psql -h localhost -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$TEST_DB'" | grep -q 1; then
  createdb -h localhost -O postgres "$TEST_DB"
fi

pg_isready -h localhost -U postgres -d "$TEST_DB" -q \
  || die "the '$TEST_DB' database is not reachable as user postgres"
info "Postgres ready: postgresql://postgres:postgres@localhost:5432/$TEST_DB"

# ---------------------------------------------------------------------------
# The runner itself.
# ---------------------------------------------------------------------------

# Host config the runner needs, applied whether or not it's already registered —
# re-running the script is how you repair a runner, so this must not sit behind
# the already-configured exit below.
configure_runner_env() {
  local dir="$1"
  (
    cd "$dir" || return 1

    # The runner service starts from a minimal PATH that won't include keg-only
    # brew binaries, so pg_isready/psql would vanish inside a job.
    #
    # .path is ONE colon-separated PATH string, not one entry per line. Writing
    # it line-per-entry silently drops /usr/bin, and the job then dies on
    # "tar: command not found" while unpacking actions/checkout — long before any
    # of our own steps run. Keep the system paths in here: everything from
    # checkout onward needs tar and git.
    #
    # $NODE_FORMULA and $PY_FORMULA (python@3.12) are keg-only and MUST precede
    # $(brew --prefix)/bin, which carries whatever Node and Python the host uses day
    # to day (26 and 3.14 at time of writing). CI has to test the version we ship,
    # not that one. This ordering replaces actions/setup-node and setup-python,
    # which can't work here — they install into /Users/runner/hostedtoolcache, a
    # path that only exists on GitHub's own macOS images. (CI's Python-using jobs
    # also prepend the keg themselves — infra/ci/python.sh — because this file is
    # read once, at listener start, and goes stale the day the image moves.)
    local newpath="$PG_BIN:$NODE_BIN:$PY_BIN:$(brew --prefix)/bin:$(brew --prefix)/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    printf '%s\n' "$newpath" > .path

    # Fail loudly here rather than 20 minutes into a job. The interpreter's name comes
    # from the formula, the way the Node major does below: a third spelling of the
    # version is the one nobody remembers to move.
    local t
    for t in tar git psql pg_isready "python${PY_FORMULA##*@}" node npm ffmpeg ffprobe; do
      PATH="$newpath" command -v "$t" >/dev/null 2>&1 \
        || { echo "error: '$t' is not on the runner's PATH ($newpath)" >&2; return 1; }
    done

    # Ordering is easy to get wrong and silently wrong — assert it. Read the expected
    # major out of $NODE_FORMULA rather than spelling it out again: a hardcoded version
    # here is a third place the pin lives, and the one nobody remembers to move.
    local nv want="${NODE_FORMULA##*@}"
    nv="$(PATH="$newpath" node --version 2>/dev/null)"
    case "$nv" in
      v"$want".*) ;;
      *) echo "error: runner PATH resolves node to $nv, expected v$want (is $(brew --prefix)/bin shadowing $NODE_FORMULA?)" >&2
         return 1 ;;
    esac

    # actions/setup-python and setup-node install into $AGENT_TOOLSDIRECTORY,
    # falling back to $RUNNER_TOOL_CACHE — which resolves to
    # /Users/runner/hostedtoolcache, the path on GitHub's own macOS images where
    # the account is literally named "runner". Here the account is $(whoami), so
    # the install dies with "mkdir: /Users/runner: Permission denied".
    mkdir -p "$TOOLS_DIR"

    # .env only covers foreground `./run.sh`. The launchd service runs runsvc.sh,
    # which exports .path and nothing else — it never reads .env — so as a
    # service this is the only file that can carry the variable. It ships with a
    # comment marking exactly this injection point.
    touch .env
    if ! grep -q '^AGENT_TOOLSDIRECTORY=' .env 2>/dev/null; then
      printf 'AGENT_TOOLSDIRECTORY=%s\n' "$TOOLS_DIR" >> .env
    fi

    if [ -f runsvc.sh ] && ! grep -q 'AGENT_TOOLSDIRECTORY' runsvc.sh; then
      local hook='# insert anything to setup env when running as a service'
      grep -qF "$hook" runsvc.sh || {
        echo "error: runsvc.sh has no env hook — runner layout changed" >&2; return 1; }
      # Insert the exports directly after the hook comment.
      awk -v hook="$hook" -v tools="$TOOLS_DIR" '
        index($0, hook) && !done {
          print
          print "export AGENT_TOOLSDIRECTORY=\"" tools "\""
          print "export RUNNER_TOOL_CACHE=\"$AGENT_TOOLSDIRECTORY\""
          print "mkdir -p \"$AGENT_TOOLSDIRECTORY\""
          done = 1
          next
        }
        { print }
      ' runsvc.sh > runsvc.sh.tmp && mv runsvc.sh.tmp runsvc.sh
      chmod +x runsvc.sh
      bash -n runsvc.sh || { echo "error: patched runsvc.sh is not valid bash" >&2; return 1; }
    fi
  )
}

if [ -n "$REFRESH" ] && [ ! -f "$RUNNER_DIR/.runner" ]; then
  die "no runner named '$RUNNER_NAME' is registered here ($RUNNER_DIR) — register it with a token first"
fi
if [ -f "$RUNNER_DIR/.runner" ]; then
  info "Runner '$RUNNER_NAME' is already registered — refreshing its PATH and tool cache."
  configure_runner_env "$RUNNER_DIR"
  info "Restarting it so .env changes take effect"
  ( cd "$RUNNER_DIR" && ./svc.sh stop >/dev/null 2>&1 || true
    ./svc.sh start >/dev/null 2>&1 || true )
  SVC_LABEL="$(basename "$(ls "$HOME"/Library/LaunchAgents/actions.runner.*.plist 2>/dev/null | head -1)" .plist 2>/dev/null)"
  if ! pgrep -f "$RUNNER_DIR/bin/Runner.Listener" >/dev/null 2>&1 && [ -n "${SVC_LABEL:-}" ]; then
    launchctl kickstart -p "gui/$(id -u)/${SVC_LABEL}" >/dev/null 2>&1 || true
    for _ in $(seq 1 10); do
      pgrep -f "$RUNNER_DIR/bin/Runner.Listener" >/dev/null 2>&1 && break; sleep 1
    done
  fi
  pgrep -f "$RUNNER_DIR/bin/Runner.Listener" >/dev/null 2>&1 \
    && info "Runner is listening for jobs." \
    || die "runner would not restart. Try: cd $RUNNER_DIR && ./run.sh"
  info "To re-register from scratch: cd $RUNNER_DIR && ./svc.sh uninstall && ./config.sh remove"
  trust_notice
  exit 0
fi

case "$(uname -m)" in
  arm64) RUNNER_ARCH="arm64" ;;
  x86_64) RUNNER_ARCH="x64" ;;
  *) die "unsupported CPU architecture: $(uname -m)" ;;
esac

info "Resolving the latest runner release"
RELEASE_JSON="$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest)"
RUNNER_VERSION="$(
  printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -1
)"
[ -n "$RUNNER_VERSION" ] || die "could not determine the latest runner version from the GitHub API"

# The release notes carry each tarball's SHA-256 between HTML markers:
#   <!-- BEGIN SHA osx-arm64 -->abc…def<!-- END SHA osx-arm64 -->
# This is what makes the download an *identified* artefact rather than "whatever the
# release CDN handed back" — 127 MB that then runs PR code on this Mac.
RUNNER_SHA256="$(
  printf '%s' "$RELEASE_JSON" \
    | grep -o "BEGIN SHA osx-${RUNNER_ARCH} -->[0-9a-f]\{64\}" | sed 's/.*-->//' | head -1
)"
[ -n "$RUNNER_SHA256" ] \
  || info "No SHA-256 published for osx-$RUNNER_ARCH — falling back to the archive check alone"

TARBALL="actions-runner-osx-${RUNNER_ARCH}-${RUNNER_VERSION}.tar.gz"
URL="https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${TARBALL}"
info "Downloading runner v$RUNNER_VERSION ($RUNNER_ARCH) — ~127MB"
mkdir -p "$RUNNER_DIR"
cd "$RUNNER_DIR"

# Matches the download against the digest GitHub published for it. Skipped (with a
# note above) only if the release carries no hash, so a marker-format change can't
# wedge setup — but a hash that is present and WRONG is fatal, never a warning.
checksum_ok() {
  [ -n "$RUNNER_SHA256" ] || return 0
  local got
  got="$(shasum -a 256 "$1" | awk '{print $1}')"
  [ "$got" = "$RUNNER_SHA256" ] && return 0
  info "Checksum mismatch: expected $RUNNER_SHA256, got $got"
  return 1
}

# --http1.1: GitHub's CDN intermittently kills this transfer with
#   "curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR"
#   partway through, leaving a truncated file. HTTP/1.1 doesn't hit it.
# -C -: resume rather than restart if it does drop.
# Then verify before extracting — a truncated tarball otherwise unpacks into a
# half-populated runner that fails later with something unrecognisable.
fetch_ok=false
for attempt in 1 2 3; do
  curl -fL --http1.1 --retry 3 --retry-delay 2 -C - -o "$TARBALL" "$URL" \
    --progress-bar 2>&1 | tail -1 || true
  if tar tzf "$TARBALL" >/dev/null 2>&1 && checksum_ok "$TARBALL"; then
    fetch_ok=true; break
  fi
  info "Download incomplete or corrupt (attempt $attempt/3) — retrying"
  # A resume onto a corrupt file just preserves the corruption.
  rm -f "$TARBALL"
done
[ "$fetch_ok" = true ] || die "could not download a runner tarball matching the published SHA-256 from $URL"

info "Extracting"
tar xzf "$TARBALL"
rm -f "$TARBALL"
[ -x ./config.sh ] || die "runner archive extracted but config.sh is missing"

info "Setting the runner's PATH and toolchain cache ($TOOLS_DIR)"
configure_runner_env "$RUNNER_DIR"

info "Registering '$RUNNER_NAME' with $REPO_URL"
./config.sh \
  --url "$REPO_URL" \
  --token "$TOKEN" \
  --name "$RUNNER_NAME" \
  --labels self-hosted,macOS \
  --work _work \
  --unattended \
  --replace

# AGAIN, and this is not redundant: `config.sh` writes its own `.path` and `.env`
# at registration, from the environment it was invoked in, overwriting the ones
# set above. A fresh runner therefore came up pointing at whatever `node` the host
# uses day to day instead of the keg CI pins — and because the keg check lives in
# the workflow, that surfaces a full clone later as "expected Node 22, got v26" on
# every client job, not as an error here.
#
# The first call still earns its place: it fails fast, before a 127MB download and
# a registration, if the host is missing a toolchain. This one makes it stick.
info "Re-applying the runner's PATH (config.sh overwrites it during registration)"
configure_runner_env "$RUNNER_DIR"

info "Installing it as a launchd service so it starts on boot"
./svc.sh install
./svc.sh start >/dev/null 2>&1 || true

# Same launchd quirk as Postgres above: svc.sh reports "Started" while launchd
# quietly pends the spawn (runs=0), so the runner never actually listens and jobs
# queue forever with no obvious cause. Verify by process, not by svc.sh's output.
SVC_LABEL="$(sed -n 's/.*<string>\(actions\.runner\.[^<]*\)<\/string>.*/\1/p' .service 2>/dev/null | head -1)"
[ -n "$SVC_LABEL" ] || SVC_LABEL="$(basename "$(ls ~/Library/LaunchAgents/actions.runner.*.plist | head -1)" .plist)"

runner_up() { pgrep -f "$RUNNER_DIR/bin/Runner.Listener" >/dev/null 2>&1; }

if ! runner_up; then
  info "Service didn't spawn — forcing it (same macOS launchd quirk)"
  launchctl kickstart -p "gui/$(id -u)/${SVC_LABEL}" >/dev/null 2>&1 || true
  for _ in $(seq 1 10); do runner_up && break; sleep 1; done
fi

if runner_up; then
  info "Runner is listening for jobs."
else
  echo >&2
  launchctl print "gui/$(id -u)/${SVC_LABEL}" 2>&1 | grep -iE '(state|runs =|last exit)' | sed 's/^/  /' >&2 || true
  die "runner registered but its service will not start. Try: cd $RUNNER_DIR && ./run.sh (foreground)"
fi

echo
info "Done. '$RUNNER_NAME' should now show as Idle at:"
info "  $REPO_URL/settings/actions/runners"
echo
info "Useful from $RUNNER_DIR:"
echo "    ./svc.sh status | stop | start"
echo "    tail -f _diag/Runner_*.log"
echo "    launchctl kickstart -p gui/$(id -u)/${SVC_LABEL}   # if it won't start"

trust_notice
