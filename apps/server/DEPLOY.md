# Deploying the Tentacle API with HTTPS (AWS)

The app runs the tuner / practice / live-scoring fully **on-device**; this server is
only needed for **OMR** (sheet-photo → MusicXML), the **pro-recording compare**, and
the **community / classroom** features. Until you have real users you can keep running
it locally (or over Tailscale). When you open it to real users, host it behind HTTPS —
this is that path.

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
docker run -p 8000:8000 -v tentacle-data:/data \
  -e TENTACLE_CORS_ORIGINS="capacitor://localhost,https://localhost" \
  tentacle-api
```
> First build is large + slow (oemer/onnxruntime/opencv/librosa). If you won't expose
> OMR publicly, you can trim those from `requirements.txt` for a much smaller image.
> Test-build once and add any missing system lib to the `apt-get` line if an import fails.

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
| `TENTACLE_COMMUNITY_DB` | Path to the accounts DB on a **persistent volume** (the Dockerfile defaults it to `/data/community.db`). |
| `ANTHROPIC_API_KEY` | Vision OMR + measure repair (only if you expose OMR). |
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

## 5. Database note (real users)

SQLite on a single instance + a persistent volume is fine to start. For multiple
instances / real scale, move the community DB to **Postgres (RDS)** — the data layer is
small and isolated (`app/community/db.py`). Never bake a real DB into the image
(`.dockerignore` already excludes `*.db` / `_community/`).
