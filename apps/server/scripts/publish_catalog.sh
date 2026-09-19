#!/usr/bin/env bash
# Publish the curated library catalog so the next deploy, from any machine, can
# fetch it instead of needing the corpus or a hand-delivered file.
#
#   cd apps/server && ./scripts/publish_catalog.sh            # publishes _library/library_curated.db
#   TENTACLE_SEED_CATALOG=/path/to/it ./scripts/publish_catalog.sh
#
# Destination is the scores bucket from infra/aws/storage.yaml (the corpus the
# catalog is built from already lives there), under catalog/. deploy.sh fetches
# from the same key when it has no local file. Each publish is also kept by
# content under catalog/versions/ so a bad catalog can be put back without
# rebuilding anything — for thirty days: the bucket's lifecycle rule expires that
# prefix (and ONLY that prefix; the live key is outside it), so a rollback older
# than that is a rebuild from the corpus, the same as an expired image in ECR.
#
# The bucket is fronted whole by the CDN, so both keys are world-readable. That is
# accepted: the catalog is public-domain metadata (see the ScoresBucket comment in
# storage.yaml). Do not point this script at anything that is not.
set -euo pipefail
cd "$(dirname "$0")/.."                    # -> apps/server

export AWS_PROFILE="${AWS_PROFILE:-tentacle}"
CATALOG="${TENTACLE_SEED_CATALOG:-_library/library_curated.db}"
DEST="${TENTACLE_CATALOG_S3:-s3://jointentacle-scores/catalog/library_curated.db}"

[ -f "$CATALOG" ] || { echo "FATAL: no catalog at $CATALOG — build one: ./.venv/bin/python -m app.library.curate"; exit 1; }

# It has to be a catalog with scores in it, not just a file at that path.
PY="./.venv/bin/python"; [ -x "$PY" ] || PY="python3"
ROWS="$("$PY" - "$CATALOG" <<'PYEOF'
import sqlite3, sys
try:
    print(sqlite3.connect(sys.argv[1]).execute("select count(*) from scores").fetchone()[0])
except Exception as e:  # noqa: BLE001
    print(f"ERR {e}")
PYEOF
)"
case "$ROWS" in
  ''|ERR*|0) echo "FATAL: $CATALOG is not a usable catalog ($ROWS scores) — refusing to publish it"; exit 1 ;;
esac

if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "==> AWS session expired — opening browser to log in (click Allow)…"
  aws sso login --profile "$AWS_PROFILE"
fi

SHA="$(shasum -a 256 "$CATALOG" | cut -c1-12)"
echo "==> publishing $CATALOG ($ROWS scores, $(du -h "$CATALOG" | cut -f1), $SHA)"
aws s3 cp "$CATALOG" "${DEST%/*}/versions/library_curated.$SHA.db"   # kept by content, 30 days
aws s3 cp "$CATALOG" "$DEST"                                          # what deploy.sh fetches
echo "    published — the next ./deploy.sh on any machine will carry it"
