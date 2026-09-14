#!/usr/bin/env bash
# The advisory gate: a published vulnerability in a dependency we install fails CI.
#
#   infra/ci/audit.sh            # both ecosystems
#   infra/ci/audit.sh npm        # or one
#   infra/ci/audit.sh pip
#
# npm — the WHOLE tree, dev included, at high and critical. The dev tree is vite,
#       vitest, typescript, eslint, playwright and the Capacitor CLI: the packages that
#       execute during `npm run build` and `cap sync`, so omitting them would audit
#       everything except the code that builds what ships. Moderate and below print
#       but do not fail — a threshold that reddens every PR for a moderate ReDoS in a
#       test runner is a threshold people learn to override.
# pip — apps/server/requirements.lock.txt, the exact set the image installs. pip-audit
#       does not carry a reliable severity, so ANY advisory fails here; the allowlist
#       is how one that genuinely does not apply is waved through, with its reason.
#
# infra/ci/audit-ignore.json lists the advisories to wave through, each with a reason
# and an `until` date. A listed id that no longer matches anything is reported as stale
# so the file cannot silently accumulate (for pip as well as npm: pip-audit runs
# without --ignore-vuln and the gate applies the list itself, because pip-audit never
# says which ignores matched nothing), and an entry past its date fails the gate until
# someone looks again. Nothing here needs credentials or touches anything but the
# lockfiles and the public advisory databases.
set -euo pipefail
cd "$(dirname "$0")/../.."                 # -> repo root

IGNORE_FILE="infra/ci/audit-ignore.json"
PIP_AUDIT="${PIP_AUDIT:-pip-audit}"       # CI passes the venv's binary
WHICH="${1:-both}"
FAILED=0
# Per-run report files (see the npm branch for why not a fixed name); both cleaned up
# here so a pip-only run does not trip `set -u` on a report the npm branch never made.
REPORT=""
PIP_REPORT=""
trap 'rm -f "$REPORT" "$PIP_REPORT"' EXIT

# ---- npm ---------------------------------------------------------------------------
if [ "$WHICH" = "both" ] || [ "$WHICH" = "npm" ]; then
  echo "==> npm audit (whole tree; fails on high/critical)"
  # `npm audit` exits non-zero when it finds anything at all; the JSON is the answer.
  # A per-run file, not a fixed name under $TMPDIR: the runners on this host are one
  # user, so $TMPDIR is one directory, and two advisory jobs at once would read each
  # other's report — a clean PR's file under a vulnerable PR's gate, or a truncated
  # file mid-write. $RUNNER_TEMP is per job on the runner; mktemp covers a local run.
  # npm's stderr is kept, as pip-audit's is below: when the registry is down or npm
  # itself is the wrong one, the reason is only ever there, and the gate's "no
  # readable report" points at it.
  REPORT="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/npm-audit.XXXXXX")"
  npm audit --json > "$REPORT" || true
  if ! python3 infra/ci/npm_audit_gate.py "$REPORT" "$IGNORE_FILE"; then
    FAILED=1
  fi
fi

# ---- pip ---------------------------------------------------------------------------
if [ "$WHICH" = "both" ] || [ "$WHICH" = "pip" ]; then
  echo "==> pip-audit apps/server/requirements.lock.txt (fails on any advisory)"
  if ! command -v "$PIP_AUDIT" >/dev/null 2>&1; then
    echo "::error::pip-audit is not available (PIP_AUDIT=$PIP_AUDIT). CI builds it in a venv; locally: pip install pip-audit"
    FAILED=1
  else
    # --no-deps: the lock is already the complete resolution; resolving again here
    # would be a second, possibly different, answer. No --strict: with it pip-audit
    # exits on the first dependency it cannot audit BEFORE writing the report, so the
    # gate saw an empty file and could say only "did it run at all?" — the package's
    # name never reached the log. Without it a skipped dependency is written into the
    # JSON with its skip_reason, and the gate fails on that by name. No --ignore-vuln:
    # the gate applies the ignore list, so it can also say which entries match nothing
    # any more. pip-audit exits 1 when it finds anything; the JSON is the answer, and
    # an empty file is the gate's error, not a pass. Its stderr is kept: when it does
    # stop short — an OSV outage, a lock it cannot parse — that stream is the only
    # place the reason appears, and the gate's "no readable report" points at it.
    PIP_REPORT="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pip-audit.XXXXXX")"
    "$PIP_AUDIT" -r apps/server/requirements.lock.txt --no-deps --progress-spinner off \
         --desc on --format json --output "$PIP_REPORT" || true
    if ! python3 infra/ci/pip_audit_gate.py "$PIP_REPORT" "$IGNORE_FILE"; then
      FAILED=1
    fi
  fi
fi

exit $FAILED
