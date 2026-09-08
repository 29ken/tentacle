# Deploying the Tentacle API (AWS)

> **Before any redeploy, open [`PENDING_DEPLOYS.md`](PENDING_DEPLOYS.md)** — the
> queue of everything merged to `main` but not yet live (stack updates, DB
> migrations, image rolls), with a verify probe per item. Tick off what you ship.

The tuner / live pitch / practice run **on-device**; this server handles the
post-take report (`/analyze`), the **library** (search + note timelines), and
**community / classroom / lessons**. All durable state lives in **Postgres
(Aurora)** — the container is stateless, so it can be rolled or replaced freely.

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

### The one input that is not in git: the library catalog

The image bakes `seed_catalog.db`, the curated sheet-music index `/library` search
reads. It is built from the local PDMX corpus (gigabytes of scores plus a 200 MB metadata CSV), so it is **not** in the repo and a
fresh clone does not have one — including, today, the machine the corpus lives on,
where it has to be rebuilt after each corpus refresh. `deploy.sh` takes it three ways:

| You have | Do this |
|---|---|
| the PDMX corpus (`_library/pdmx/PDMX.csv` + `_library/library.db`) | `./.venv/bin/python -m app.library.curate` — writes `_library/library_curated.db` (~5 MB), which `deploy.sh` finds on its own |
| the built file, sent to you by someone who has the corpus | `TENTACLE_SEED_CATALOG=/path/to/library_curated.db ./deploy.sh` |
| neither, and something has to ship now | `TENTACLE_DEPLOY_WITHOUT_LIBRARY=1 ./deploy.sh` — builds with an EMPTY catalog: `/library` search returns nothing until the next build carries a real one, and nothing else is affected |

The third row exists because the queue in `PENDING_DEPLOYS.md` regularly holds security
and privacy fixes, and a missing dataset must never be the reason one of those waits. It
covers a **broken** file as well as a missing one: `deploy.sh` checks that the catalog it
found actually holds scores — an empty or truncated file used to pass and produce a server
whose library search silently returned nothing — and if the file it was given cannot be
read at all, `TENTACLE_DEPLOY_WITHOUT_LIBRARY=1` still gets the deploy out.

Both checks run on `./.venv/bin/python` when the checkout has one. The catalog's only
table is an fts5 virtual table, so reading it needs an sqlite3 built with FTS5; if a
system `python3` without it did the reading, a perfectly good catalog would be reported as
corrupt. `no such module: fts5` in that error means the interpreter, not the file.

## Environment (set on the ECS task in `infra/aws/ecs.yaml`)

| Var | Purpose | Where set |
|-----|---------|-----------|
| `DATABASE_URL` | Postgres connection; the fallback for all three stores | SSM `/tentacle/database-url` |
| `TENTACLE_COMMUNITY_DB` / `_ANALYTICS_DB` / `_STUDENT_DB` | optional per-store overrides | — |
| `TENTACLE_CORS_ORIGINS` | allowed app origins (`capacitor://localhost`, `https://localhost`) | ecs.yaml param |
| `TENTACLE_FIREBASE_PROJECT_ID` | Firebase token audience (empty ⇒ classic auth) | ecs.yaml param |
| `TENTACLE_ANALYZE_MAX_PER_HOUR` | per-IP budget for the CPU-heavy `/analyze` (default 60) | ecs.yaml |
| `TENTACLE_MODERATION_TOKEN` | opens the abuse-report queue (`GET/PATCH /community/reports`); empty ⇒ 404 | SSM `/tentacle/moderation-token` |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT` | service-account key JSON; lets account deletion erase the Firebase identity | SSM `/tentacle/firebase-service-account` |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE` | …or a path to read that JSON from | — |
| `TENTACLE_DISABLE_DOCS` | set ⇒ no `/docs`, `/redoc`, `/openapi.json` (they publish the whole route map). Unset in local dev | ecs.yaml |
| `TUNNEL_TOKEN` | Cloudflare tunnel credential (cloudflared sidecar) | SSM `/tentacle/cloudflared-token` |

Secrets live in **SSM Parameter Store** (SecureString), never in git.

### Everything else the server reads

The table above is what a deployment *must* decide. The server reads 73 environment
variables in total, and the rest are limits and tuning knobs that ship with working
defaults — none of them need setting to run. They are listed here because an operator
tuning a limit, or debugging why a request was refused, otherwise has to grep the source
to discover the knob exists. Defaults are the values in code today.

| Var | Purpose | Default |
|-----|---------|---------|
| `TENTACLE_GIT_SHA` | commit the image was built from; surfaces as `sha` in `GET /health`. Set by `deploy.sh` — an `unknown` here means the running image predates the stamp | `unknown` |
| `TENTACLE_MAX_BODY_MB` | global request-body ceiling (`BodyLimitMiddleware`) | `100` |
| `TENTACLE_MAX_AUDIO_MB` | per-recording ceiling for `/analyze` uploads | `30` |
| `TENTACLE_MAX_SCORE_MB` | ceiling for an uploaded MusicXML/`.mxl` score | `5` |
| `TENTACLE_ANALYZE_TIMEOUT_S` | wall-clock cap on one `/analyze` run | `90` |
| `TENTACLE_MAX_DECODE_SECONDS` | longest audio the decoder will accept, in seconds | `600` |
| `TENTACLE_FFMPEG_DECODE_TIMEOUT_S` | wall-clock cap on one ffmpeg decode | `60` |
| `TENTACLE_PITCH_ENGINE` | force a pitch detector (`swiftf0`, `crepe`); unset ⇒ pYIN | — |
| `TENTACLE_ANALYTICS_MAX_PER_HOUR` | per-IP budget for `/analytics/events` | `600` |
| `TENTACLE_ANALYTICS_BODY_BYTES` | ingress ceiling for the unauthenticated `/analytics/events` body. Its batch cap and per-IP budget both run *after* the body is parsed, so this is what actually bounds the work | 1 MB |
| `TENTACLE_IDEMPOTENCY_MAX_BYTES` | ceiling on the total response bytes the idempotency cache holds. The entry-count cap is not a memory bound: 10,000 × 1 MiB is a 10 GiB ceiling on a 2 GB task | 64 MB |
| `TENTACLE_ANALYTICS_ADMIN_TOKEN` | opens the analytics read endpoints; empty ⇒ they stay shut | — |
| `TENTACLE_RL_MAX_KEYS` | size at which the in-memory rate-limit table sweeps expired keys | `10000` |
| `TENTACLE_LOGIN_MAX_FAILS` | failed sign-ins tolerated per account within the window | `10` |
| `TENTACLE_LOGIN_MAX_FAILS_IP` | failed sign-ins tolerated per source IP within the window | `40` |
| `TENTACLE_LOGIN_WINDOW_S` | the window those two counts apply over, in seconds | `900` |
| `TENTACLE_REGISTER_MAX` / `_WINDOW_S` | sign-ups tolerated per IP, and the window | `10` / `3600` |
| `TENTACLE_EMAIL_CODE_TTL_MIN` | how long a verification code stays valid, in minutes | `15` |
| `TENTACLE_EMAIL_CODE_MAX_ATTEMPTS` | wrong-code guesses before the code is burned | `5` |
| `TENTACLE_PASSWORD_MIN_LENGTH` | NIST 800-63B memorized-secret minimum | `10` |
| `TENTACLE_PASSWORD_BLOCKLIST` | path to an extra breached/common-password list | — |
| `TENTACLE_SESSION_TTL_DAYS` | bearer-token lifetime; `0` ⇒ never expires | `90` |
| `TENTACLE_PG_POOL_MAX` | max Postgres connections in the pool | `6` |
| `TENTACLE_PG_POOL_TIMEOUT` | seconds a caller waits for a pooled connection | `90` |
| `TENTACLE_MAX_USER_SCORES` | scores one account may store | `200` |
| `TENTACLE_MAX_USER_SCORE_BYTES` | bytes one account's scores may occupy | 50 MB |
| `TENTACLE_MAX_SHELF_BYTES` | ceiling on one account's shelf document | 4 MB |
| `TENTACLE_MAX_MARK_BYTES` | ceiling on one annotation document | 2 MB |
| `TENTACLE_MAX_MARK_TOTAL_BYTES` | ceiling on one account's annotations in total | 100 MB |
| `TENTACLE_MAX_SCAN_BYTES` | ceiling on one uploaded scan | 100 MB |
| `TENTACLE_MAX_SCAN_TOTAL_BYTES` | ceiling on one account's scans in total | 2 GB |
| `TENTACLE_SCAN_PREFIX` | key prefix for scans in `TENTACLE_SCAN_BUCKET` | `user-scans` |
| `AWS_REGION` | region for the S3 scan store | `us-east-1` |
| `TENTACLE_LIBRARY_DB` | path to the local library catalog database (the image sets it to `/srv/tentacle/seed_catalog.db` — outside `/app`, because the api container runs as a non-root user that owns nothing in the source tree and SQLite writes the catalog's WAL sidecars beside it) | Dockerfile |
| `TENTACLE_PDMX_ROOT` / `TENTACLE_THESESSION_ROOT` | local corpus roots for those two providers | — |
| `TENTACLE_SCORES_CDN` | CDN origin to serve score files from | — |
| `TENTACLE_LIBRARY_MAX_PER_HOUR` / `_BURST_PER_MIN` | budget for unauthenticated library reads | see `app/ratelimit.py` |
| `TENTACLE_LIBRARY_MAX_NOTES` | cap on notes returned by a timeline request | see `app/library` |
| `TENTACLE_LESSON_POLL_TIMEOUT_S` | how long a transcription job is polled before giving up | `600` |
| `TENTACLE_LESSON_STALE_MIN` | minutes after which an unfinished lesson job is considered dead | `60` |
| `TENTACLE_MAX_LESSON_MB` / `_CONCURRENT` | per-lesson upload ceiling / concurrent lesson slots | see `app/lessons` |
| `TENTACLE_LESSON_DAILY_MAX` / `_MONTHLY_MINUTES` | per-account lesson cost gates | see `app/lessons` |
| `GOOGLE_API_KEY` | accepted as an alias for `GEMINI_API_KEY` by the summarizer | — |
| `TENTACLE_STUDENT_ENGINES` | which student-model engines to run, comma-separated | `baseline` |
| `TENTACLE_GOOGLE_CLIENT_IDS` | accepted audiences for Google Sign-In tokens | — |
| `TENTACLE_EMAIL_DEV_ECHO` | dev only — returns the verification code in the API response. **Never set in production** | off |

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
matters). Put the JSON in SSM as a SecureString — and nowhere else. That role can
list and delete **every** user of the Firebase project, so the downloaded
`*-adminsdk-*.json` is the single most dangerous file in this system; the same
"keep it outside the checkout" rule as the APNs key applies, and for the same
reason (`TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE` exists, but a path is an invitation
to park it in the tree).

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

The key is a secret → SSM SecureString, like the others. Prefer `TENTACLE_APNS_KEY`
(the PEM text) over `TENTACLE_APNS_KEY_FILE`: a path means the `.p8` is sitting in a
filesystem somewhere, and the tempting place to put it while testing is the working
tree. **Never leave a credential inside the repo**, even briefly. The root
`.gitignore` and `apps/server/.dockerignore` both refuse the obvious shapes
(`*.p8`, `*.pem`, `*.key`, `AuthKey_*`, `*-adminsdk-*.json`, `.env.<anything>`) so a
routine `git add -A` cannot sweep one in and `COPY . .` cannot bake one into the
image — but those are a net, not a guarantee, and this key in particular cannot be
un-leaked: it can push to **every** install of `com.tentacle.app`, and revoking it
means registering a new one at Apple. Keep it outside the checkout (`~/…`) and put
the real copy in SSM.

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
VITE_API_BASE_URL=https://api.jointentacle.com/v1
```
**The `/v1` is mandatory** — the client uses this value verbatim and appends only the
route, so a value without it points the whole app at the un-versioned mount that
`app/main.py` keeps for one deprecation cycle. That build would answer today with a
`Deprecation` header on every call and stop working entirely — every screen that
touches the server — the day the bare mount is removed, and a shipped binary cannot be
re-pointed without a store update.

Then rebuild + sync: `npm run build && (cd apps/app && npx cap sync ios)`. A
production build refuses to send the auth token over cleartext (localhost / LAN
stay exempt so local dev keeps working).

## Local development

`./run.sh` — creates the venv, installs deps, sources a gitignored `.env`
(e.g. `DATABASE_URL`), and runs `uvicorn --reload` on `:8000`. Local-only; prod
uses the `Dockerfile` CMD and ships via `deploy.sh`.
