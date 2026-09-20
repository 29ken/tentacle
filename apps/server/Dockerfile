# Tentacle API — production container.
#
# TLS is terminated UPSTREAM (Cloudflare Tunnel edge in prod; any reverse proxy
# locally), so this serves plain HTTP and trusts the forwarded scheme via
# --proxy-headers. See DEPLOY.md for the full deploy walkthrough.
FROM python:3.12-slim

# Runtime libs the audio stack needs. libsndfile covers WAV/FLAC/OGG; ffmpeg is
# REQUIRED to decode the AAC/M4A the app records on iOS (and WebM/Opus elsewhere)
# — without it, /analyze fails with "couldn't read that recording" and no graded
# take can be scored or fed to the Student Model.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libgomp1 libsndfile1 ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python deps first so the (slow, heavy) layer is cached across rebuilds.
# --only-binary=:all: makes requirements.txt's promise enforceable. Its header says the
# set "cannot fall back to a source build"; that was a property of one afternoon's
# resolution, not of the install, because transitive versions still float inside their
# parents' ranges. A release that publishes an sdist hours before its wheel (llvmlite is
# the classic) would otherwise be COMPILED here — in an image with no toolchain
# (python:3.12-slim plus three runtime libs) — and the failure arrives as a confusing
# build error at the moment someone is trying to ship. With the flag, pip names the
# package that has no wheel and stops.
# The LOCK, not requirements.txt: every transitive version pinned, the same set CI
# tested (see scripts/lock_requirements.sh). requirements.txt is copied only so the
# lock's provenance line can be checked against it (tests/test_deploy_artifacts.py
# recomputes the sha the header names).
#
# --no-deps, then `pip check`: the lock IS the dependency closure, so pip has nothing
# to resolve. Without the flag a lock resolved on a Mac that lacks some Linux-only
# transitive would be quietly completed here by an unpinned resolve — a version
# nobody tested, in the image, with no message. With it, the missing package is a
# `pip check` failure that names itself and the build stops.
COPY requirements.txt requirements.lock.txt ./
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir --no-deps --only-binary=:all: -r requirements.lock.txt \
    && pip check

# Run as a non-root uid. ffmpeg decodes anonymous /analyze uploads in this container and
# is a recurring source of memory-corruption bugs; as uid 0 on a writable image, code
# that got out of the decoder could rewrite /app's own source and survive every later
# request for the life of the task. As `app`, /app is not writable, so a compromise ends
# with the request. It does not hide the environment — DATABASE_URL and the provider keys
# are readable by any uid in the container — so this bounds persistence, not disclosure.
# uid 10001 with a home of its own: music21, matplotlib and numba all want somewhere to
# write on first use, and a read-only HOME turns that into a boot failure.
RUN useradd --create-home --uid 10001 app
ENV HOME=/home/app \
    MPLCONFIGDIR=/tmp/matplotlib \
    NUMBA_CACHE_DIR=/tmp/numba

# App source (heavy/local dirs excluded via .dockerignore).
COPY . .

# Curated library catalog. deploy.sh copies _library/library_curated.db (built by
# `python -m app.library.curate`) to ./seed_catalog.db before the build; TENTACLE_LIBRARY_DB
# points the app at it. Baked in so /library search works without the 4.2 GB corpus on
# the server (the full 66 MB catalog is git/docker-ignored; un-ignored via !seed_catalog.db).
#
# It lives OUTSIDE /app, in the one directory the app user owns, because the two things
# that write at runtime both write here: SQLite opens the catalog in WAL mode and needs
# to create its -wal/-shm sidecars beside it, and the First Songs seed materialises its
# MusicXML into the source root on boot (app/library/first_songs.py). Both honour these
# env vars, so /app itself stays read-only to the process serving requests.
#
# Ownership is set by the COPY, not by a `chown -R` after it: a chown rewrites every file
# it touches into a new layer, so the 66 MB catalog would be stored TWICE in an image the
# registry now keeps five copies of.
RUN install -d -o app -g app /srv/tentacle /srv/tentacle/firstsongs
COPY --chown=app:app seed_catalog.db /srv/tentacle/seed_catalog.db
ENV TENTACLE_LIBRARY_DB=/srv/tentacle/seed_catalog.db \
    TENTACLE_LIB_FIRSTSONGS_ROOT=/srv/tentacle/firstsongs

# Pin the math libraries to ONE thread each. The task has 0.5 vCPU, but numpy/librosa's
# BLAS/OpenMP backends size their pools from the HOST's core count — so a single /analyze
# could fan out to dozens of threads and thrash a half-core, making every request slower.
ENV OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    NUMBA_NUM_THREADS=1

# All durable data lives in external Postgres (see DEPLOY.md). Set the connection
# URLs at deploy time — DATABASE_URL, or the per-store overrides TENTACLE_COMMUNITY_DB /
# TENTACLE_ANALYTICS_DB / TENTACLE_STUDENT_DB / TENTACLE_LESSONS_DB /
# TENTACLE_LIBRARY_USER_DB. No DB is baked into the image.

# The commit this image was built from (deploy.sh passes it). /health reports it
# so anyone can diff the live server against main — see PENDING_DEPLOYS.md. Last
# instruction before CMD so changing it never busts the heavy layers above.
ARG GIT_SHA=unknown
ENV TENTACLE_GIT_SHA=$GIT_SHA

USER app
EXPOSE 8000
# --proxy-headers: honour X-Forwarded-Proto/For from the upstream TLS terminator
#   (so the app knows requests arrived over https).
# --forwarded-allow-ips: the ONE peer allowed to set them. The cloudflared sidecar
#   shares this task's network namespace and forwards to localhost:8000 (DEPLOY.md),
#   so loopback is the whole trusted set; '*' meant anything that ever reached the
#   port could name its own client IP via X-Forwarded-For. Local dev is loopback too.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='127.0.0.1,::1'"]
