# Deploying the Tentacle API with HTTPS (AWS)

The app runs the tuner / practice / live-scoring fully **on-device**; this server is
only needed for the **deep post-take report** (`/analyze`), the **pro-recording
compare**, the **library** (score search + note timelines), and the **community /
classroom** features. Until you have real users you can keep running it locally (or
over Tailscale). When you open it to real users, host it behind HTTPS — this is that path.

## How TLS works here

You do **not** put a certificate on this app. TLS is terminated by the platform in
front of it (an AWS load balancer, App Runner, or a reverse proxy); the app then
receives plain HTTP plus `X-Forwarded-Proto: https`, which it trusts because the
container runs uvicorn with `--proxy-headers` (already baked into the `Dockerfile`).

The **client is already ready**: it reads the server URL from `VITE_API_BASE_URL` and a
production build refuses to send the auth token over public cleartext (localhost / LAN /
Tailscale `100.x` stay exempt, so dev keeps working). You just point it at the https URL.

## 1. Build + run the container

```bash
cd apps/server
docker build -t tentacle-api .
docker run -p 8000:8000 \
  -e DATABASE_URL="postgresql://user:pass@host:5432/tentacle" \
  -e TENTACLE_CORS_ORIGINS="capacitor://localhost,https://localhost" \
  tentacle-api
```
> The heavyweight dependency is the audio stack (librosa/numba/scipy). Test-build once
> and add any missing system lib to the `apt-get` line if an import fails.

## 2. Pick an AWS front door (gives you the HTTPS)

- **AWS App Runner** — simplest: point it at the image/repo, it gives you a managed
  `https://…awsapprunner.com` URL with automatic TLS + autoscaling. Best first move.
- **ECS/Fargate behind an ALB** — create an HTTPS (443) listener on the ALB with an
  **ACM** certificate for your domain; target group → the container's port 8000.
- **EC2 + Caddy/nginx** — a reverse proxy that auto-provisions a Let's Encrypt cert and
  proxies to `127.0.0.1:8000`.

All three terminate TLS in front and forward to the app over HTTP — no app change needed.

## 3. Set the environment in production

| Var | Why |
|-----|-----|
| `TENTACLE_CORS_ORIGINS` | **Required.** The app's origins. For the Capacitor app: `capacitor://localhost` (iOS) and `https://localhost` (Android); add your web origin if you ship the site. Defaults to `*` (dev only). |
| `DATABASE_URL` / `TENTACLE_COMMUNITY_DB` / `TENTACLE_ANALYTICS_DB` | **Required.** Postgres connection URLs. `DATABASE_URL` is the fallback for both stores; the per-section vars override it. Use separate databases in prod (analytics ingest is write-heavy). See §5. |
| `TENTACLE_ANALYZE_MAX_PER_HOUR` | Per-IP hourly budget for the CPU-heavy `/analyze` + `/compare` endpoints (default 60; 0 disables). They are unauthenticated until real auth lands — keep a finite budget on any public deployment. |
| `TENTACLE_GOOGLE_CLIENT_IDS` | Comma-separated client IDs if you enable Google Sign-In. See `apps/app/GOOGLE_SIGNIN.md`. |
| `TENTACLE_SMTP_HOST` / `_PORT` / `_USER` / `_PASSWORD` / `_FROM` | **Required for email sign-up in prod.** SMTP server that delivers the sign-up verification code. If `TENTACLE_SMTP_HOST` is unset, codes are only *logged*, not sent — fine for dev, but real users can never verify. `_STARTTLS` (default on) / `_SSL` pick the transport. |

> **Never set `TENTACLE_EMAIL_DEV_ECHO` in production.** It echoes the verification
> code back in the API response (for local testing without a mail server) — a bypass
> of the whole email check if left on.

### Email verification

New password sign-ups must confirm an emailed 6-digit code (`POST /community/register`
→ code emailed → `POST /community/verify-email`) before they can post/comment/follow.
Google accounts are created already-verified. Configure the `TENTACLE_SMTP_*` vars
above so the code can actually be delivered.

## 4. Point the app at it + rebuild

```bash
# apps/app/.env
VITE_API_BASE_URL=https://api.yourdomain.com
```
Then rebuild + redeploy the app (`npm run build` → `cap sync` → device/store). The prod
build now talks to your TLS endpoint and will refuse any cleartext fallback.

## 5. Database (Postgres)

The community + analytics stores run on **Postgres** (`app/db_pg.py` is the shared
driver layer; `app/community/db.py` and `app/analytics/db.py` own the schemas). Point
the app at your databases with `DATABASE_URL` (or the per-section `TENTACLE_COMMUNITY_DB`
/ `TENTACLE_ANALYTICS_DB`). Provision e.g. an RDS Postgres instance and create two
databases (`tentacle_community`, `tentacle_analytics`) — the schema is created
automatically on first connect (`CREATE TABLE IF NOT EXISTS`), so no manual DDL step.

A fresh connection is opened per request; that's fine to start. Under real load, add
connection pooling (`psycopg_pool`) in `app/db_pg.py`.

**Migrating from the old SQLite files:** if you have existing `_community/community.db`
/ `_analytics/analytics.db`, copy their rows into an empty Postgres with:

```bash
export TENTACLE_COMMUNITY_DB=postgresql://user:pass@host/tentacle_community
export TENTACLE_ANALYTICS_DB=postgresql://user:pass@host/tentacle_analytics
python -m scripts.sqlite_to_pg --community _community/community.db --analytics _analytics/analytics.db
```
