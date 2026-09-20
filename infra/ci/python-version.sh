#!/usr/bin/env bash
# Prints the Python the server runs — "3.12" — read from the one place that decides it:
# the Dockerfile's `FROM python:<X.Y>-slim`.
#
#     infra/ci/python-version.sh        # -> 3.12
#
# The interpreter used to be spelled in six files (the Dockerfile, the lock script, the
# CI workflow three times over, the venv helper, the runner provisioner), and the move
# off 3.11 is exactly the edit that finds the one nobody remembered: a CI venv still
# built by the old interpreter tests pins the image cannot install, and the split shows
# up as a prod-only failure after the roll. Everything that needs the version now asks
# this script, and apps/server/tests holds the provisioner and the lock's header to the
# same answer.
set -euo pipefail
DOCKERFILE="$(dirname "$0")/../../apps/server/Dockerfile"
VERSION="$(sed -n 's/^FROM python:\([0-9][0-9]*\.[0-9][0-9]*\)-slim.*/\1/p' "$DOCKERFILE" | head -1)"
[ -n "$VERSION" ] || { echo "error: $DOCKERFILE has no 'FROM python:<X.Y>-slim' line to read the interpreter from" >&2; exit 1; }
echo "$VERSION"
