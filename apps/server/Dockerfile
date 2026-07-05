# Tentacle API — production container.
#
# TLS is terminated UPSTREAM (AWS ALB / App Runner / a reverse proxy), so this
# serves plain HTTP and trusts the forwarded scheme via --proxy-headers. See
# DEPLOY.md for the full AWS + HTTPS walkthrough.
FROM python:3.11-slim

# Runtime libs the audio / OMR stack needs (opencv-headless, soundfile, numba).
RUN apt-get update && apt-get install -y --no-install-recommends \
      libglib2.0-0 libgomp1 libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python deps first so the (slow, heavy) layer is cached across rebuilds.
COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir -r requirements.txt

# App source (heavy/local dirs excluded via .dockerignore).
COPY . .

# The community + analytics data live in external Postgres (see DEPLOY.md). Set the
# connection URLs at deploy time — DATABASE_URL, or the per-section overrides
# TENTACLE_COMMUNITY_DB / TENTACLE_ANALYTICS_DB. No DB is baked into the image.

EXPOSE 8000
# --proxy-headers: honour X-Forwarded-Proto/For from the upstream TLS terminator
#   (so the app knows requests arrived over https).
# --forwarded-allow-ips='*': safe when only the load balancer can reach this port;
#   tighten to the LB subnet for defence in depth.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
