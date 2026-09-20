#!/usr/bin/env bash
# Put the pinned Python on this job's PATH — the one the server image runs, whatever
# the runner's own PATH says.
#
#     - run: infra/ci/python.sh          # first Python-using step of every such job
#
# Afterwards `python<X.Y>` resolves for the rest of the job, and $PYTHON names it.
#
# The runner's PATH comes from its `.path` file, written by infra/runner/setup.sh and
# read once, when the listener starts. That makes it the wrong place to depend on for
# the interpreter: the day the image moves to a new Python, every runner on the host is
# still listening with the OLD keg first on its PATH until someone re-runs setup.sh and
# restarts them — and `command -v python3.12` on such a runner is simply false, so a
# check alone can only redden every server PR until that happens. Prepending the keg
# here (via $GITHUB_PATH, which the runner applies to every later step of this job)
# makes the job independent of the listener's stale PATH, so the move and the runner
# refresh need not be the same afternoon. setup.sh still writes the keg into .path, and
# should still be re-run after a move; this is what keeps CI green in between.
#
# No actions/setup-python, for the reason ci.yml's server job explains: it installs into
# /Users/runner/hostedtoolcache, a path that only exists on GitHub's own macOS images.
set -euo pipefail
cd "$(dirname "$0")/../.."                 # -> repo root

VERSION="$(infra/ci/python-version.sh)"
FORMULA="python@$VERSION"

# `brew --prefix <formula>` answers for a formula that is NOT installed too — it is
# "where it is or would be" — so the interpreter's presence is what is tested, not the
# path. A missing brew is the same failure: the runner host is provisioned by Homebrew.
prefix="$(brew --prefix "$FORMULA" 2>/dev/null || true)"
if [ -z "$prefix" ] || [ ! -x "$prefix/bin/python$VERSION" ]; then
  echo "::error::python$VERSION is not installed on this runner host (expected the $FORMULA keg at ${prefix:-<brew --prefix $FORMULA>}/bin)."
  echo "::error::Install it on the host: brew install $FORMULA, then re-run infra/runner/setup.sh so the runner's .path carries it too."
  exit 1
fi

echo "$prefix/bin" >> "$GITHUB_PATH"
echo "PYTHON=python$VERSION" >> "$GITHUB_ENV"
"$prefix/bin/python$VERSION" --version
