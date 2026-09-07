#!/usr/bin/env bash
# One-command deploy of the live server. Run this AFTER your server changes are
# merged to main and pulled locally:  cd apps/server && ./deploy.sh
#
# It builds the image on this Mac, pushes it to ECR, and rolls the running
# Fargate service to it (zero-downtime rolling update, ~2-3 min).
#
# ponytail: uses the ':latest' tag + force-new-deployment — simplest thing that
# works for one environment. If you ever want instant rollback or a real
# staging/prod split, tag images per-commit (git SHA) instead and point the
# task at that tag.
set -euo pipefail
cd "$(dirname "$0")"                       # -> apps/server

export AWS_PROFILE="${AWS_PROFILE:-tentacle}"
REGION=us-east-1
ACCOUNT=354354997235
REGISTRY="$ACCOUNT.dkr.ecr.$REGION.amazonaws.com"
REPO="$REGISTRY/tentacle-api"

# --- preflight: make sure Docker is up (auto-launch Docker Desktop, wait for it) ---
if ! docker info >/dev/null 2>&1; then
  echo "==> Docker not running — launching Docker Desktop in the background…"
  open -a Docker
  for _ in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
  docker info >/dev/null 2>&1 || { echo "FATAL: Docker didn't come up in ~3 min. Open it manually and retry."; exit 1; }
  echo "    Docker is up."
fi

# --- preflight: make sure the AWS SSO session is valid (auto re-login if expired) ---
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "==> AWS session expired — opening browser to log in (click Allow)…"
  aws sso login --profile "$AWS_PROFILE"
fi

# --- bake the curated library catalog into the build context ---
# app.library.curate builds _library/library_curated.db (kept local, like the corpus);
# copy it into the context (dereferences the _library symlink, which points outside it)
# so the image can COPY it. It powers /library search on the server — without it, empty.
if [ ! -f _library/library_curated.db ]; then
  echo "FATAL: _library/library_curated.db missing — build it first with:"
  echo "       ./.venv/bin/python -m app.library.curate"
  exit 1
fi
cp -f _library/library_curated.db seed_catalog.db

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
  DIRTY="-dirty"
else
  DIRTY=""
fi
GIT_SHA="$(git rev-parse HEAD)$DIRTY"

# And the commit has to be ON origin/main, or the pending list computed from it omits
# whatever this build carries. Override for a deliberate off-main build.
git fetch -q origin main 2>/dev/null || echo "==> (couldn't reach origin — ancestry unchecked)"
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
fi

echo "==> building image (linux/arm64, matches the Fargate task)…"
# --pull matters more than it looks. BuildKit resolves `FROM python:3.11-slim`
# from the LOCAL image store when a copy is already there, so without it the
# parent image is frozen at whenever this machine first pulled it — and the
# apt-get layer that installs ffmpeg and libsndfile is cached on top of that.
# Production's C libraries then stay at the patch level of a months-old base
# while the tag itself has moved on, and nothing in the build says so.
docker build --pull --platform linux/arm64 --build-arg GIT_SHA="$GIT_SHA" -t tentacle-api .

echo "==> logging in to ECR…"
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"

echo "==> pushing image…"
docker tag tentacle-api:latest "${REPO}:latest"
docker push "${REPO}:latest"

echo "==> rolling the live service to the new image…"
aws ecs update-service --cluster tentacle --service tentacle-api \
  --force-new-deployment --region "$REGION" >/dev/null

echo "==> waiting for the new task to become healthy (old one drains after)…"
aws ecs wait services-stable --cluster tentacle --services tentacle-api --region "$REGION"

echo "==> live:"
curl -s -o /dev/null -w "    https://api.jointentacle.com/health -> HTTP %{http_code}\n" https://api.jointentacle.com/health
curl -s -m 8 https://api.jointentacle.com/v1/health | grep -o "$GIT_SHA" >/dev/null \
  && echo "    running sha $GIT_SHA — matches this deploy" \
  || echo "    WARNING: /v1/health does not report sha $GIT_SHA yet (old task still draining, or an older image)"
echo "==> done. Now tick off what this shipped in PENDING_DEPLOYS.md (and run any pending migrations listed there)."
