# Tentacle API — production container.
#
# TLS is terminated UPSTREAM (Cloudflare Tunnel edge in prod; any reverse proxy
# locally), so this serves plain HTTP and trusts the forwarded scheme via
# --proxy-headers. See DEPLOY.md for the full deploy walkthrough.
FROM python:3.11-slim

# Runtime libs the audio stack needs. libsndfile covers WAV/FLAC/OGG; ffmpeg is
# REQUIRED to decode the AAC/M4A the app records on iOS (and WebM/Opus elsewhere)
# — without it, /analyze fails with "couldn't read that recording" and no graded
# take can be scored or fed to the Student Model.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libgomp1 libsndfile1 ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python deps first so the (slow, heavy) layer is cached across rebuilds.
COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir -r requirements.txt

# App source (heavy/local dirs excluded via .dockerignore).
COPY . .

# Curated library catalog. deploy.sh copies _library/library_curated.db (built by
# `python -m app.library.curate`) to ./seed_catalog.db before the build; TENTACLE_LIBRARY_DB
# points the app at it. Baked in so /library search works without the 4.2 GB corpus on
# the server (the full 66 MB catalog is git/docker-ignored; un-ignored via !seed_catalog.db).
COPY seed_catalog.db /app/seed_catalog.db
ENV TENTACLE_LIBRARY_DB=/app/seed_catalog.db

# Pin the math libraries to ONE thread each. The task has 0.5 vCPU, but numpy/librosa's
# BLAS/OpenMP backends size their pools from the HOST's core count — so a single /analyze
# could fan out to dozens of threads and thrash a half-core, making every request slower.
ENV OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    NUMBA_NUM_THREADS=1

# All durable data lives in external Postgres (see DEPLOY.md). Set the connection
# URLs at deploy time — DATABASE_URL, or the per-section overrides
# TENTACLE_COMMUNITY_DB / TENTACLE_ANALYTICS_DB / TENTACLE_STUDENT_DB. No DB is
# baked into the image.

# The commit this image was built from (deploy.sh passes it). /health reports it
# so anyone can diff the live server against main — see PENDING_DEPLOYS.md. Last
# instruction before CMD so changing it never busts the heavy layers above.
ARG GIT_SHA=unknown
ENV TENTACLE_GIT_SHA=$GIT_SHA

EXPOSE 8000
# --proxy-headers: honour X-Forwarded-Proto/For from the upstream TLS terminator
#   (so the app knows requests arrived over https).
# --forwarded-allow-ips: the ONE peer allowed to set them. The cloudflared sidecar
#   shares this task's network namespace and forwards to localhost:8000 (DEPLOY.md),
#   so loopback is the whole trusted set; '*' meant anything that ever reached the
#   port could name its own client IP via X-Forwarded-For. Local dev is loopback too.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='127.0.0.1,::1'"]
