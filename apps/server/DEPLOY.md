# Deploying the Tentacle API (AWS)

> **Before any redeploy, open [`PENDING_DEPLOYS.md`](PENDING_DEPLOYS.md)** — the
> queue of everything merged to `main` but not yet live (stack updates, DB
> migrations, image rolls), with a verify probe per item. Tick off what you ship.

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
- **Two Cloudflare toggles are still off — turn them on** (dashboard only, no image
  roll, no stack update). Today `http://api.jointentacle.com/...` is *proxied through
  and answered 200* rather than redirected, and no `Strict-Transport-Security` header
  is ever set. The primary deployment context is shared school iPads on shared Wi-Fi,
  and the only thing keeping a child's session bearer token off the wire is the
  client's own cleartext guard (`src/api/client.ts`). Fix both at the edge:
  1. **SSL/TLS → Edge Certificates → Always Use HTTPS: On** — port 80 answers 308.
  2. **…→ HSTS: Enable** (`max-age=31536000`, includeSubDomains) — *after* confirming
     every client is on HTTPS; a browser or WebView that once reached the host over
     HTTP is otherwise never pinned to HTTPS for later requests.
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
| `TENTACLE_MODERATION_TOKEN` | opens the abuse-report queue (`GET/PATCH /community/reports`); empty ⇒ 404 | SSM `/tentacle/moderation-token` |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT` | service-account key JSON; lets account deletion erase the Firebase identity | SSM `/tentacle/firebase-service-account` |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE` | …or a path to read that JSON from | — |
| `TENTACLE_DISABLE_DOCS` | set ⇒ no `/docs`, `/redoc`, `/openapi.json` (they publish the whole route map). Unset in local dev | ecs.yaml |
| `TUNNEL_TOKEN` | Cloudflare tunnel credential (cloudflared sidecar) | SSM `/tentacle/cloudflared-token` |

Secrets live in **SSM Parameter Store** (SecureString), never in git.

### Erasing the Firebase identity on account deletion

`DELETE /community/me` erases every store the app owns, but the account's **email
address, password credential and linked Google identity are Firebase's records** —
only an admin call removes them. That call is signed with a service-account key, so
**until `TENTACLE_FIREBASE_SERVICE_ACCOUNT` is set the identity survives an erasure
the app reports as complete** (the server logs a warning naming the uid it left
behind). No extra dependency is involved: `google-auth` mints the token and `httpx`
makes the call, and both are already in `requirements.txt`.

Firebase console → Project settings → **Service accounts** → Generate new private
key, then give that service account the **Firebase Authentication Admin** role in
the Google Cloud IAM console (`firebaseauth.users.delete` is the permission that
matters). Put the JSON in SSM as a SecureString.

## Push notifications (APNs)

The notification **inbox** (`/community/notifications`) works with none of this —
rows are written whenever something happens to you, and the app reads them. What
the variables below add is **delivery to a closed app**: an OS banner on the lock
screen. With any of them missing, `app/community/push.py` reports
`is_configured() == False` and every send is a silent no-op.

| Var | Purpose |
|-----|---------|
| `TENTACLE_APNS_KEY` | the .p8 private key's PEM text (`\n` escapes accepted) |
| `TENTACLE_APNS_KEY_FILE` | …or a path to read it from instead |
| `TENTACLE_APNS_KEY_ID` | the key's 10-character Key ID |
| `TENTACLE_APNS_TEAM_ID` | your 10-character Apple Team ID |
| `TENTACLE_APNS_TOPIC` | the app's bundle id (APNs calls this the "topic") |
| `TENTACLE_APNS_ENV` | `production` (default) or `sandbox` |

The key is a secret → SSM SecureString, like the others.

**Getting the key** (once, in the Apple Developer portal — a *paid* membership;
free provisioning can't do push):

1. Certificates, Identifiers & Profiles → **Keys** → ➕ → tick **Apple Push
   Notifications service (APNs)** → Continue → Register.
2. **Download the .p8** — Apple lets you download it exactly once. Note the Key ID
   shown next to it, and the Team ID in the top-right of the portal.
3. Identifiers → your App ID → tick **Push Notifications** → Save.

**Which host to point at.** A locally-signed build carries
`aps-environment: development` (see `App.entitlements`) and so registers against
the APNs **sandbox** — set `TENTACLE_APNS_ENV=sandbox` to reach a device you
deployed from Xcode. TestFlight/App Store builds are `production`, the default.
The same .p8 works for both; only the host differs. Get this pair wrong and APNs
answers `BadDeviceToken`, which the sender treats as a dead token and prunes — so
if pushes silently stop after a build-type change, this is the first thing to check.

**The two optional wheels** (`cryptography`, `h2`) are in `requirements.txt`; the
Docker image installs them. Push stays off if they are ever absent rather than
failing to boot.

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
