# Deploying the Tentacle API (AWS)

The tuner / live pitch / practice run **on-device**; this server handles the
post-take report (`/analyze`), the pro-recording **compare**, the **library**
(search + note timelines), and **community / classroom / lessons**. All durable
state lives in **Postgres (Aurora)** — the container is stateless, so it can be
rolled or replaced freely.

## What actually runs

```
GitHub (main)                Cloudflare edge            AWS (us-east-1)
─────────────                ───────────────            ───────────────
your merged code  ── deploy.sh ─▶   ECR   ──▶   ECS Fargate SPOT task
                                                  ├─ api container (this app, HTTP :8000)
 api.jointentacle.com ◀── Cloudflare Tunnel ◀─────┤
   (TLS terminates here)                           └─ cloudflared sidecar (outbound only)
                                                         │
                                                         ▼
                                               Aurora Serverless v2 (Postgres)
```

- **No certificate lives on this app.** TLS is terminated at **Cloudflare's edge**;
  the `cloudflared` sidecar dials *out* to Cloudflare and forwards plain HTTP to
  `localhost:8000`, so the task exposes **no inbound ports** to the internet.
  uvicorn runs with `--proxy-headers` (see `Dockerfile`) so it trusts
  `X-Forwarded-Proto: https`.
- All infrastructure is **CloudFormation in `infra/aws/`**: `storage` (S3 + CloudFront
  `cdn.jointentacle.com`), `cert` (wildcard ACM), `db` (Aurora), `ecr` (registry),
  `ecs` (Fargate Spot task + tunnel). Change infra by editing those and running
  `aws cloudformation deploy`.

## Deploy a code change

After your server change is merged to `main` and pulled locally:

```bash
cd apps/server && ./deploy.sh
```

Builds the arm64 image → pushes to ECR → rolls the Fargate service (zero-downtime).
It auto-starts Docker and runs `aws sso login` if the session has expired.

## Environment (set on the ECS task in `infra/aws/ecs.yaml`)

| Var | Purpose | Where set |
|-----|---------|-----------|
| `DATABASE_URL` | Postgres connection; the fallback for all three stores | SSM `/tentacle/database-url` |
| `TENTACLE_COMMUNITY_DB` / `_ANALYTICS_DB` / `_STUDENT_DB` | optional per-store overrides | — |
| `TENTACLE_CORS_ORIGINS` | allowed app origins (`capacitor://localhost`, `https://localhost`) | ecs.yaml param |
| `TENTACLE_FIREBASE_PROJECT_ID` | Firebase token audience (empty ⇒ classic auth) | ecs.yaml param |
| `TENTACLE_ANALYZE_MAX_PER_HOUR` | per-IP budget for CPU-heavy `/analyze` + `/compare` (default 60) | ecs.yaml |
| `TUNNEL_TOKEN` | Cloudflare tunnel credential (cloudflared sidecar) | SSM `/tentacle/cloudflared-token` |

Secrets live in **SSM Parameter Store** (SecureString), never in git.

## Database

Aurora Serverless v2 Postgres (auto-pauses to 0 ACU when idle). The **community,
analytics, and student** stores share it via `app/db_pg.py`; schema auto-creates
on first connect (`CREATE TABLE IF NOT EXISTS`), so there's no manual DDL step.
The library FTS5 catalog stays **SQLite** (a derived, read-only index).

## Point the app at the server

`apps/app/.env`:
```
VITE_API_BASE_URL=https://api.jointentacle.com
```
Then rebuild + sync: `npm run build && (cd apps/app && npx cap sync ios)`. A
production build refuses to send the auth token over cleartext (localhost / LAN
stay exempt so local dev keeps working).

## Local development

`./run.sh` — creates the venv, installs deps, sources a gitignored `.env`
(e.g. `DATABASE_URL`), and runs `uvicorn --reload` on `:8000`. Local-only; prod
uses the `Dockerfile` CMD and ships via `deploy.sh`.
