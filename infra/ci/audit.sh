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
# infra/ci/audit-ignore.json lists the advisories to wave through, each with a reason.
# A listed id that no longer matches anything is reported as stale so the file cannot
# silently accumulate. Nothing here needs credentials or touches anything but the
# lockfiles and the public advisory databases.
set -euo pipefail
cd "$(dirname "$0")/../.."                 # -> repo root

IGNORE_FILE="infra/ci/audit-ignore.json"
PIP_AUDIT="${PIP_AUDIT:-pip-audit}"       # CI passes the venv's binary
WHICH="${1:-both}"
FAILED=0

ignored() {                                # ignored npm|pip -> ids, one per line
  python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
for k in d.get(sys.argv[2], {}): print(k)
' "$IGNORE_FILE" "$1"
}

# ---- npm ---------------------------------------------------------------------------
if [ "$WHICH" = "both" ] || [ "$WHICH" = "npm" ]; then
  echo "==> npm audit (whole tree; fails on high/critical)"
  # `npm audit` exits non-zero when it finds anything at all; the JSON is the answer.
  # A per-run file, not a fixed name under $TMPDIR: the runners on this host are one
  # user, so $TMPDIR is one directory, and two advisory jobs at once would read each
  # other's report — a clean PR's file under a vulnerable PR's gate, or a truncated
  # file mid-write. $RUNNER_TEMP is per job on the runner; mktemp covers a local run.
  REPORT="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/npm-audit.XXXXXX")"
  trap 'rm -f "$REPORT"' EXIT
  npm audit --json > "$REPORT" 2>/dev/null || true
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
    IGNORE_FLAGS=()
    while IFS= read -r id; do [ -n "$id" ] && IGNORE_FLAGS+=(--ignore-vuln "$id"); done < <(ignored pip)
    # --no-deps: the lock is already the complete resolution; resolving again here
    # would be a second, possibly different, answer. --strict: a package pip-audit
    # cannot find in the databases is an error, not a pass.
    if "$PIP_AUDIT" -r apps/server/requirements.lock.txt --no-deps --strict --progress-spinner off \
         --desc on ${IGNORE_FLAGS[@]+"${IGNORE_FLAGS[@]}"}; then
      echo "    pip: no known advisories in the lock"
    else
      echo "::error::pip-audit found advisories in apps/server/requirements.lock.txt — bump the package"
      echo "    in requirements.txt and regenerate the lock (scripts/lock_requirements.sh); or, with a"
      echo "    reason and a date, add the id to infra/ci/audit-ignore.json."
      FAILED=1
    fi
  fi
fi

exit $FAILED
