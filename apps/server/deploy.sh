#!/usr/bin/env bash
# One-command deploy of the live server. Run this AFTER your server changes are
# merged to main and pulled locally:  cd apps/server && ./deploy.sh
#
# It builds the image on this Mac, pushes it to ECR, and rolls the running
# Fargate service to it (zero-downtime rolling update, ~2-3 min).
#
# The task definition pins ':latest' and the roll is a force-new-deployment —
# the simplest thing that works for one environment. Every build is ALSO pushed
# under its commit sha (see the push step) and infra/aws/ecr.yaml keeps the last
# few, so rolling back is re-pointing ':latest' at one of those in the registry
# and rolling again — `./deploy.sh --rollback <sha>`, below — rather than
# rebuilding. Nothing in the stack changes: the task definition keeps saying
# ':latest', which is the only revision CloudFormation registers. A real
# staging/prod split would still be a second stack.
set -euo pipefail
cd "$(dirname "$0")"                       # -> apps/server

export AWS_PROFILE="${AWS_PROFILE:-tentacle}"
REGION=us-east-1
ACCOUNT=354354997235
REGISTRY="$ACCOUNT.dkr.ecr.$REGION.amazonaws.com"
REPO="$REGISTRY/tentacle-api"
REPO_NAME=tentacle-api
API=https://api.jointentacle.com

ROLLBACK_TO=""
case "${1:-}" in
  --rollback)
    ROLLBACK_TO="${2:-}"
    if [ -z "$ROLLBACK_TO" ]; then
      echo "usage: ./deploy.sh --rollback <sha>   (a sha a previous deploy pushed to ECR)" >&2
      exit 2
    fi
    ;;
  "") ;;
  *) echo "usage: ./deploy.sh [--rollback <sha>]" >&2; exit 2 ;;
esac

live_sha() {   # what /v1/health says is running; empty when it cannot be reached
  # The `|| true` is load-bearing. This runs under `set -euo pipefail`, and a curl that
  # times out, cannot resolve the host or is refused fails the pipeline and, with it,
  # the assignment it is captured into — which exits the whole script with curl's
  # status and not one line of output. That happened at the two worst moments: after
  # `docker push :latest` and before the roll, leaving a new image that the next Spot
  # reclaim pulls unannounced; and in `--rollback`, after ':latest' was re-pointed and
  # before the roll, on precisely the wedged task a rollback exists to replace — a task
  # that holds /v1/health past the timeout is the norm there, not the exception.
  curl -s -m 8 "$API/v1/health" | sed -n 's/.*"sha":"\([^"]*\)".*/\1/p' || true
}

# Roll the service to whatever ':latest' now points at and refuse to report
# success until /v1/health says it is running $1. Shared by a deploy and a
# rollback: both end the same way and both used to be able to lie about it.
roll_and_confirm() {
  local want="$1"
  # What is live right now, captured before the roll replaces it. If the roll does
  # not take, this is the sha to point the service back at — and it is only knowable
  # now, because after `update-service` the old task drains and /v1/health answers for
  # whichever task the load balancer reaches.
  PREVIOUS_SHA="$(live_sha)"
  echo "==> live before this roll: sha ${PREVIOUS_SHA:-unknown}"

  echo "==> rolling the live service to the new image…"
  aws ecs update-service --cluster tentacle --service tentacle-api \
    --force-new-deployment --region "$REGION" >/dev/null

  echo "==> waiting for the new task to become healthy (old one drains after)…"
  aws ecs wait services-stable --cluster tentacle --services tentacle-api --region "$REGION"

  echo "==> live:"
  # Informational only — the confirmation loop below is the check — so a transport
  # failure here must not be the `set -e` exit that skips that loop.
  curl -s -o /dev/null -w "    $API/health -> HTTP %{http_code}\n" "$API/health" || true

  # Poll until the live sha is the one we rolled to, and FAIL if it never becomes so.
  # This proves the roll TOOK — the new task is the one answering — and nothing more;
  # what the task can do is the probe after the loop.
  #
  # This used to be one curl joined with `||`, which `set -e` cannot trip: a deploy
  # that never went live printed a warning and then "done", and exited 0. That is the
  # worst possible outcome for the one check that tells you whether the roll took —
  # and the failure it is meant to catch is quiet by nature.
  echo "==> confirming the live sha is this roll…"
  local deadline live
  deadline=$(( $(date +%s) + 120 ))
  while :; do
    # Capture whatever is between the quotes, not just hex: a build off a dirty tree
    # stamps "<sha>-dirty", and a hex-only pattern would truncate that and then never
    # match its own GIT_SHA — a deploy that worked, failing its own check.
    live="$(live_sha)"
    if [ "$live" = "$want" ]; then
      echo "    running sha $want — matches this roll"
      break
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "    FAILED: /v1/health reports sha '${live:-unknown}', not $want." >&2
      echo "    The roll did not take. Before it, the service ran ${PREVIOUS_SHA:-unknown}," >&2
      echo "    and that image is still tagged ${REPO}:${PREVIOUS_SHA:-<its sha>} — put it" >&2
      echo "    back with  ./deploy.sh --rollback ${PREVIOUS_SHA:-<its sha>}  (DEPLOY.md" >&2
      echo "    § Rolling back) rather than debugging live." >&2
      exit 1
    fi
    sleep 5
  done

  # The sha proves the roll took. It does not prove the build works: /v1/health is
  # DB-free by design (ecs.yaml's container health check must not wake a paused
  # Aurora every 30 s), so a task whose DSN is stale or wrong starts happily, reports
  # the new sha, ECS calls it stable, the old good task drains — and every request
  # that touches Postgres 500s while this script says done. One request that has to
  # reach the database, then. A login for an account that does not exist opens a
  # pooled connection before the handler runs and then answers 401/403/429; only a
  # task that cannot reach Postgres turns that into a 5xx. One Aurora wake per deploy.
  echo "==> confirming the new task can reach the database…"
  local probe
  probe="$(curl -s -o /dev/null -m 100 -w '%{http_code}' -X POST "$API/v1/community/login" \
    -H 'Content-Type: application/json' -d '{"username":"deploy-probe","password":"deploy-probe"}' || true)"
  case "$probe" in
    2??|3??|4??) echo "    HTTP $probe from a database-backed route — the task reaches Postgres" ;;
    *)
      echo "    FAILED: POST /v1/community/login answered HTTP '${probe:-none}' — the new task is" >&2
      echo "    serving $want but cannot reach the database (a stale or wrong DSN, or the" >&2
      echo "    security-group path). It is live and every database route is failing. Put the" >&2
      echo "    previous image back:  ./deploy.sh --rollback ${PREVIOUS_SHA:-<its sha>}" >&2
      exit 1
      ;;
  esac
}

# --- preflight: make sure the AWS SSO session is valid (auto re-login if expired) ---
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "==> AWS session expired — opening browser to log in (click Allow)…"
  aws sso login --profile "$AWS_PROFILE"
fi

# --- rollback: re-point ':latest' at an image the registry already holds, and roll ---
# No build, no Docker, no git: the image was built and pushed by the deploy that is
# being undone, and it is still in ECR under its sha (ecr.yaml keeps the last few).
# The ONLY name the task definition knows is ':latest', so a rollback is moving that
# name — `put-image` with the sha tag's manifest — and rolling the service, exactly
# the way a deploy rolls it. The circuit breaker cannot do this: it only re-launches
# the previous deployment's task definition, which says ':latest' too and therefore
# pulls the same bad image again.
if [ -n "$ROLLBACK_TO" ]; then
  echo "==> rolling back to ${REPO}:${ROLLBACK_TO}…"
  MANIFEST="$(aws ecr batch-get-image --repository-name "$REPO_NAME" --region "$REGION" \
    --image-ids imageTag="$ROLLBACK_TO" --query 'images[0].imageManifest' --output text 2>/dev/null || true)"
  if [ -z "$MANIFEST" ] || [ "$MANIFEST" = "None" ]; then
    echo "FATAL: no image tagged $ROLLBACK_TO in $REPO." >&2
    echo "       The tags still there:  aws ecr list-images --repository-name $REPO_NAME --region $REGION" >&2
    echo "       (ecr.yaml keeps the last few sha tags; older ones are gone and need a rebuild:" >&2
    echo "        git checkout <sha> && ./deploy.sh, with TENTACLE_DEPLOY_ANY_COMMIT=1 if it is off main)" >&2
    exit 1
  fi
  # put-image refuses a tag that already carries this exact manifest, which is not a
  # failure here — it means ':latest' never moved off the target, and the roll below
  # is still worth doing (a Spot reclaim may have restarted a task on something else).
  if ! PUT_OUT="$(aws ecr put-image --repository-name "$REPO_NAME" --region "$REGION" \
      --image-tag latest --image-manifest "$MANIFEST" 2>&1)"; then
    case "$PUT_OUT" in
      *ImageAlreadyExistsException*) echo "    :latest already points at $ROLLBACK_TO" ;;
      *) echo "$PUT_OUT" >&2; exit 1 ;;
    esac
  else
    echo "    :latest now points at $ROLLBACK_TO"
  fi
  roll_and_confirm "$ROLLBACK_TO"
  echo "==> done. Note in PENDING_DEPLOYS.md that ${PREVIOUS_SHA:-the previous image} was rolled back to $ROLLBACK_TO."
  exit 0
fi

# --- preflight: make sure Docker is up (auto-launch Docker Desktop, wait for it) ---
if ! docker info >/dev/null 2>&1; then
  echo "==> Docker not running — launching Docker Desktop in the background…"
  open -a Docker
  for _ in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
  docker info >/dev/null 2>&1 || { echo "FATAL: Docker didn't come up in ~3 min. Open it manually and retry."; exit 1; }
  echo "    Docker is up."
fi

# --- bake the curated library catalog into the build context ---
# app.library.curate builds _library/library_curated.db (kept local, like the corpus);
# copy it into the context (dereferences the _library symlink, which points outside it)
# so the image can COPY it. It powers /library search on the server — without it, empty.
#
# This file is the one deploy input that is not in git: it is derived from the local PDMX
# corpus (gigabytes of scores plus a 200 MB metadata CSV), so only a machine that has the
# corpus can build it, and the person who deploys is not necessarily that machine. Hence
# three ways in, in order: an explicit path, the local build, and — because a library
# catalog must never be what stands between a security fix and production — a deliberate,
# loud, empty one.

# The interpreter for the checks below. Everything else Python in these runbooks is
# spelled ./.venv/bin/python for a reason: a bare `python3` on a deployer's PATH may be an
# sqlite3 built without the FTS5 module, and the catalog's only table is an fts5 virtual
# table — so reading it with the wrong interpreter fails a perfectly good file and blames
# the file. Fall back to python3 only when there is no venv yet.
PY="./.venv/bin/python"
[ -x "$PY" ] || PY="python3"

WITHOUT_LIBRARY="${TENTACLE_DEPLOY_WITHOUT_LIBRARY:-0}"
CATALOG="${TENTACLE_SEED_CATALOG:-_library/library_curated.db}"

# The catalog's canonical home. It is derived from a multi-gigabyte corpus only one
# machine has, so it used to be passed hand to hand — which is how a deploy could
# dead-end on it. The corpus itself already lives in this bucket (infra/aws/storage.yaml);
# the ~5 MB catalog built from it sits alongside, and a machine without a local copy
# fetches it here. scripts/publish_catalog.sh is the other direction.
CATALOG_S3="${TENTACLE_CATALOG_S3:-s3://jointentacle-scores/catalog/library_curated.db}"

if [ ! -f "$CATALOG" ] && [ "$WITHOUT_LIBRARY" != "1" ] && [ -z "${TENTACLE_SEED_CATALOG:-}" ]; then
  echo "==> no local catalog at $CATALOG — fetching the published one from $CATALOG_S3"
  mkdir -p "$(dirname "$CATALOG")"
  # The exit code is not the test — a stubbed or misconfigured aws can exit 0 and
  # write nothing. The file is.
  aws s3 cp "$CATALOG_S3" "$CATALOG" >/dev/null 2>&1 || true
  if [ -f "$CATALOG" ]; then
    echo "    fetched $(du -h "$CATALOG" | cut -f1) — this is the catalog the build will carry"
  else
    echo "    nothing published there (or no access) — falling through to the local options"
  fi
fi

empty_catalog() {   # a real but empty catalog, so the Dockerfile's COPY has a file to take
  rm -f seed_catalog.db seed_catalog.db-wal seed_catalog.db-shm
  "$PY" -c "import sys; sys.path.insert(0, '.'); from app.library import catalog; catalog.connect('seed_catalog.db').close()"
  rm -f seed_catalog.db-wal seed_catalog.db-shm
}

if [ -f "$CATALOG" ]; then
  cp -f "$CATALOG" seed_catalog.db
elif [ "$WITHOUT_LIBRARY" = "1" ]; then
  echo "==> WARNING: no curated catalog at $CATALOG — building with an EMPTY one."
  echo "    /library search will return nothing on the deployed server until a build"
  echo "    carries a real catalog. Everything else is unaffected."
  empty_catalog
else
  echo "FATAL: no library catalog at $CATALOG."
  echo "       It is built from the local PDMX corpus and is not in git, so a clone"
  echo "       does not have one. Pick one:"
  echo "         * you have the corpus:  ./.venv/bin/python -m app.library.curate"
  echo "           then publish it so the next machine does not need the corpus:"
  echo "               ./scripts/publish_catalog.sh"
  echo "         * someone sent you the file:  TENTACLE_SEED_CATALOG=/path/to/it ./deploy.sh"
  echo "         * you need to ship NOW and can live without /library search:"
  echo "               TENTACLE_DEPLOY_WITHOUT_LIBRARY=1 ./deploy.sh"
  exit 1
fi

# And it has to be a catalog, not just a file at that path. The check used to be
# existence only, so an empty or truncated file passed and produced an image whose
# /library search silently returns nothing — a failure with no error anywhere.
ROWS="$("$PY" -c "
import sqlite3, sys
try:
    print(sqlite3.connect('seed_catalog.db').execute('select count(*) from scores').fetchone()[0])
except Exception as e:
    print('unreadable:', e, file=sys.stderr); print(-1)
")"
if [ "$ROWS" -lt 0 ]; then
  # A file that exists and cannot be read is the likeliest way to be holding a bad
  # catalog — it is passed hand to hand between machines now — so the way out has to
  # cover this too, not only the missing file. Same rule as above: a dataset never
  # blocks a security deploy, but only ever because someone said so.
  if [ "$WITHOUT_LIBRARY" = "1" ]; then
    echo "==> WARNING: $CATALOG is not readable (error above) — building with an EMPTY one."
    echo "    /library search will return nothing on the deployed server until a build"
    echo "    carries a real catalog. Everything else is unaffected."
    empty_catalog
    ROWS=0
  else
    echo "FATAL: $CATALOG is not a readable library catalog (the error is just above)."
    echo "       Usually that is a truncated or half-copied file: ask for another copy and"
    echo "       point at it with TENTACLE_SEED_CATALOG=/path/to/it, or rebuild it with"
    echo "       ./.venv/bin/python -m app.library.curate if you have the corpus."
    echo "       If the error reads 'no such module: fts5' the file is fine and $PY is"
    echo "       not — run deploy.sh from a checkout that has ./.venv (./run.sh makes one)."
    echo "       Ship now without library search: TENTACLE_DEPLOY_WITHOUT_LIBRARY=1 ./deploy.sh"
    exit 1
  fi
fi
if [ "$ROWS" -eq 0 ] && [ "$WITHOUT_LIBRARY" != "1" ]; then
  echo "FATAL: $CATALOG holds 0 scores — /library search would be empty on the server."
  echo "       Rebuild it (./.venv/bin/python -m app.library.curate), or deploy without"
  echo "       a library deliberately: TENTACLE_DEPLOY_WITHOUT_LIBRARY=1 ./deploy.sh"
  exit 1
fi
echo "==> library catalog: $ROWS scores"

# --- provenance: the stamp has to describe what is actually in the image ---
# /health reports this sha and PENDING_DEPLOYS.md derives "what's not live yet" from
# `git log <sha>..origin/main`, so a stamp that reads clean-and-on-main when it isn't
# is wrong exactly when someone is relying on it.

# `git status --porcelain`, not `git diff`: `git diff` only sees TRACKED changes, but
# `COPY . .` bakes untracked files (a scratch module, a half-finished fix) into the
# image just the same. Ignored paths (_library, seed_catalog.db, .env, .venv) don't
# show up here, so a normal build is still clean.
if [ -n "$(git status --porcelain -- .)" ]; then
  echo "==> WARNING: apps/server is not clean — these go into the image:"
  git status --porcelain -- . | sed 's/^/      /'
  echo "    The stamp becomes <sha>-dirty. That is not a valid git rev, so the pending"
  echo "    list is computed from \${sha%-dirty} and is only a LOWER bound — copy the"
  echo "    list above into the PENDING_DEPLOYS.md entry you tick off, because nothing"
  echo "    else records what this image carried on top of the commit."
  DIRTY="-dirty"
else
  DIRTY=""
fi
GIT_SHA="$(git rev-parse HEAD)$DIRTY"

# And the commit has to be ON origin/main — the main of github.com/29ken/tentacle, not
# whatever a clone happens to call origin — or the pending list computed from it omits
# whatever this build carries. Override for a deliberate off-main build.
#
# This block used to skip itself: a fetch that failed only echoed, and when origin/main
# then did not resolve the whole ancestry check was quietly bypassed. Production ended
# up running a sha that exists on no branch anywhere, and every recipe in
# PENDING_DEPLOYS.md — all of which start from `git log <live sha>..origin/main` —
# died with "bad revision". A deploy pushes to ECR and rolls ECS, so it has the
# network; the one reason the fetch fails is that origin is not the repository the
# queue is written against, and that is a stop, not a note.
CANONICAL_REPO="29ken/tentacle"
ORIGIN_URL="$(git remote get-url origin 2>/dev/null || true)"
case "$ORIGIN_URL" in
  *github.com[:/]"$CANONICAL_REPO" | *github.com[:/]"$CANONICAL_REPO".git) ;;
  *)
    if [ "${TENTACLE_DEPLOY_ANY_COMMIT:-0}" = "1" ]; then
      echo "==> WARNING: origin is '${ORIGIN_URL:-unset}', not github.com/$CANONICAL_REPO —"
      echo "    'on origin/main' proves nothing about the main the queue is written against."
    else
      echo "FATAL: origin is '${ORIGIN_URL:-unset}', not github.com/$CANONICAL_REPO."
      echo "       PENDING_DEPLOYS.md works out what is live from \`git log <sha>..origin/main\`"
      echo "       on THAT repository. A fork or a local mirror named origin passes the"
      echo "       ancestry check below with commits GitHub has never seen."
      echo "       Deploy from a clone of github.com/$CANONICAL_REPO, or for a deliberate"
      echo "       off-repo build re-run with TENTACLE_DEPLOY_ANY_COMMIT=1."
      exit 1
    fi
    ;;
esac
if ! git fetch -q origin main 2>/dev/null; then
  if [ "${TENTACLE_DEPLOY_ANY_COMMIT:-0}" = "1" ]; then
    echo "==> WARNING: couldn't fetch origin main — ancestry is checked against a stale ref, if any."
  else
    echo "FATAL: couldn't fetch origin main, so there is nothing to check this commit against."
    echo "       The deploy needs the network anyway (ECR, ECS); a fetch that fails means"
    echo "       origin is not reachable or not a repository. Fix that, or for a deliberate"
    echo "       unchecked build re-run with TENTACLE_DEPLOY_ANY_COMMIT=1."
    exit 1
  fi
fi
if git rev-parse -q --verify origin/main >/dev/null; then
  AHEAD="$(git rev-list --count origin/main..HEAD)"
  BEHIND="$(git rev-list --count HEAD..origin/main)"
  echo "==> building $(git rev-parse --abbrev-ref HEAD) @ $GIT_SHA ($AHEAD ahead / $BEHIND behind origin/main)"
  if ! git merge-base --is-ancestor HEAD origin/main; then
    if [ "${TENTACLE_DEPLOY_ANY_COMMIT:-0}" = "1" ]; then
      echo "==> WARNING: HEAD is not on origin/main — PENDING_DEPLOYS.md's list will be wrong."
    else
      echo "FATAL: HEAD is not on origin/main ($AHEAD commit(s) main does not have)."
      echo "       PENDING_DEPLOYS.md works out what is live from this sha, so deploying"
      echo "       a commit that never reached main makes that list silently wrong."
      echo "       Merge the PR first, then:  git switch main && git pull --ff-only"
      echo "       (deliberate off-main build: re-run with TENTACLE_DEPLOY_ANY_COMMIT=1)"
      exit 1
    fi
  fi
elif [ "${TENTACLE_DEPLOY_ANY_COMMIT:-0}" != "1" ]; then
  echo "FATAL: origin/main does not resolve here, so this commit's ancestry cannot be checked."
  echo "       (deliberate unchecked build: re-run with TENTACLE_DEPLOY_ANY_COMMIT=1)"
  exit 1
fi

echo "==> building image (linux/arm64, matches the Fargate task)…"
# --pull matters more than it looks. BuildKit resolves `FROM python:3.12-slim`
# from the LOCAL image store when a copy is already there, so without it the
# parent image is frozen at whenever this machine first pulled it — and the
# apt-get layer that installs ffmpeg and libsndfile is cached on top of that.
# Production's C libraries then stay at the patch level of a months-old base
# while the tag itself has moved on, and nothing in the build says so.
docker build --pull --platform linux/arm64 --build-arg GIT_SHA="$GIT_SHA" -t tentacle-api .

echo "==> logging in to ECR…"
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"

echo "==> pushing image…"
# TWO tags, and the sha one is the point. `:latest` was the only tag ever pushed,
# and the task definition pins `:latest` too — so the task definition body is
# byte-identical from one deploy to the next and there is nothing to roll BACK to.
# When a roll goes wrong the previous image has already been overwritten at the only
# name that ever referred to it. A sha tag costs nothing and is what
# `./deploy.sh --rollback <sha>` re-points `:latest` at.
docker tag tentacle-api:latest "${REPO}:${GIT_SHA}"
docker tag tentacle-api:latest "${REPO}:latest"
docker push "${REPO}:${GIT_SHA}"
docker push "${REPO}:latest"

roll_and_confirm "$GIT_SHA"
echo "==> done. Now tick off what this shipped in PENDING_DEPLOYS.md (and run any pending migrations listed there)."
