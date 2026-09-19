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
- **`AllowedCidr` has no default** in `db.yaml` and `db-analytics.yaml` — it is the one
  address allowed to reach Postgres while the instance is public, and a home IP does
  not belong in the repo. An existing stack keeps the value it has (`deploy` sends
  UsePreviousValue for any parameter you do not name), so routine updates need nothing.
  A **fresh** deploy of either stack must pass it — and `VpcId` and `SubnetIds`, which
  have no default either: the account's default VPC and at least two of its subnets in
  different AZs. Every stack in this account sits in that one VPC, so read the ids back
  from a stack that already exists (`tentacle-ecs`, or `tentacle-db` when the fresh
  stack is the analytics one) rather than asking EC2; the second command is for an
  account with no stacks yet. `SubnetIds` is a list — comma-separated, no space.

  ```bash
  aws cloudformation describe-stacks --stack-name tentacle-ecs \
    --query 'Stacks[0].Parameters[?ParameterKey==`VpcId` || ParameterKey==`SubnetIds`]'
  aws ec2 describe-subnets --filters Name=default-for-az,Values=true \
    --query 'Subnets[].[VpcId,SubnetId,AvailabilityZone]' --output text   # empty account
  aws cloudformation deploy --template-file infra/aws/db.yaml --stack-name tentacle-db \
    --parameter-overrides AllowedCidr=203.0.113.7/32 PubliclyAccessible=false \
      VpcId=vpc-0123456789abcdef0 SubnetIds=subnet-0123456789abcdef0,subnet-0fedcba9876543210
  ```

  `AllowedCidr` is your own current IP. `db-analytics.yaml` takes the same three, plus
  the `/tentacle/analytics-db-password` SecureString created beforehand (its header
  says so).

## Deploy a code change

After your server change is merged to `main` and pulled locally:

```bash
cd apps/server && ./deploy.sh
```

Builds the arm64 image → pushes to ECR → rolls the Fargate service (zero-downtime).
It auto-starts Docker and runs `aws sso login` if the session has expired.

### Rolling back

```bash
cd apps/server && ./deploy.sh --rollback <sha>
```

`<sha>` is the commit a previous deploy was built from — `deploy.sh` prints the one
that was live just before each roll (`live before this roll: sha …`), and it is the
`sha` `GET /v1/health` reported until the bad roll. Every deploy pushes the image
under its sha as well as `:latest`, and `infra/aws/ecr.yaml` keeps the last few.

What it does, and why it is the *only* way back: the task definition CloudFormation
registers names `tentacle-api:latest` and nothing else, so "the previous image" is
reachable only by moving that tag. The rollback re-points `:latest` at the sha's
manifest inside ECR (`aws ecr put-image`), rolls the service exactly as a deploy does,
and refuses to report success until `/v1/health` says the sha is running. No Docker,
no git, no rebuild on a machine that has the corpus. Two things it is not:

- **Not the circuit breaker.** That re-launches the previous *deployment* when the
  new tasks never reach a steady state — and the previous deployment's task
  definition also says `:latest`, which `deploy.sh` has already overwritten, so on its
  own it pulls the bad image again. It covers a task that will not start; this covers
  a build that starts, passes the DB-free `/v1/health`, and then misbehaves.
- **Not a hand-registered task-definition revision.** That would drift the stack and
  be reverted by the next `cloudformation deploy`.

A sha the lifecycle rule has already expired needs a rebuild instead:
`git checkout <sha> && ./deploy.sh` (with `TENTACLE_DEPLOY_ANY_COMMIT=1` if that commit
is no longer on `main`). Afterwards, note the rollback in `PENDING_DEPLOYS.md`: the
entries between the two shas are dark again.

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
| `DATABASE_URL` | Postgres connection; the fallback for all five stores (community, analytics, student-model, lessons, library user data) | SSM `/tentacle/database-url` |
| `TENTACLE_COMMUNITY_DB` / `TENTACLE_ANALYTICS_DB` / `TENTACLE_STUDENT_DB` / `TENTACLE_LESSONS_DB` / `TENTACLE_LIBRARY_USER_DB` | optional per-store overrides | — (`TENTACLE_ANALYTICS_DB` is set, to the same parameter) |
| `TENTACLE_CORS_ORIGINS` | allowed app origins (`capacitor://localhost`, `https://localhost`) | ecs.yaml param |
| `TENTACLE_FIREBASE_PROJECT_ID` | Firebase token audience (empty ⇒ classic auth) | ecs.yaml param |
| `TENTACLE_ANALYZE_MAX_PER_HOUR` | per-IP budget for the CPU-heavy `/analyze` (default 60) | ecs.yaml |
| `TENTACLE_ANALYZE_WORKERS` | how many `/analyze` runs may execute at once — the size of the pool those routes run on. `0` (the code default) sizes it from the cgroup CPU quota, which nothing here has confirmed Fargate exposes; the stack sets it explicitly, matched to the task's `Cpu` | ecs.yaml (`2`) |
| `TENTACLE_LESSONS_ENABLED` / `TENTACLE_LESSONS_ALLOWLIST` | the Lessons cost gate (`LESSONS_SETUP.md`): the feature spends paid transcription and summary calls, so it is off for everyone until `TENTACLE_LESSONS_ENABLED` is truthy, or per account for the user ids in the allowlist | ecs.yaml params `LessonsEnabled` / `LessonsAllowlist` |
| `TENTACLE_FEED_ENABLED` / `TENTACLE_FEED_ALLOWLIST` | the same gate for the community feed, which is deferred — off for everyone unless enabled globally or per allowlisted account | — (not set: the feed stays closed) |
| `TENTACLE_SMTP_HOST` + `TENTACLE_SMTP_PORT` / `TENTACLE_SMTP_USER` / `TENTACLE_SMTP_PASSWORD` / `TENTACLE_SMTP_FROM` / `TENTACLE_SMTP_STARTTLS` / `TENTACLE_SMTP_SSL` | the relay that delivers sign-up verification codes. Without `TENTACLE_SMTP_HOST` nothing is ever sent: a classic (email + password) sign-up answers `email_verification_required` and can never finish. Port defaults `587`, STARTTLS on, SSL off; `_FROM` falls back to `_USER` | **not wired** — an open decision in `PENDING_DEPLOYS.md` (which relay, or fail closed) |
| `GLADIA_API_KEY` / `GEMINI_API_KEY` | the lesson transcriber and summariser (see `LESSONS_SETUP.md`) | SSM `/tentacle/gladia-api-key`, `/tentacle/gemini-api-key` |
| `ANTHROPIC_API_KEY` | the alternative summariser; with both keys present Gemini is primary and Claude the fallback (`TENTACLE_LESSON_SUMMARIZER` below forces one) | **not wired** — see below |
| `TENTACLE_MODERATION_TOKEN` | opens the abuse-report queue (`GET/PATCH /community/reports`); empty ⇒ 404 | **not wired** — see below |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT` | service-account key JSON; lets account deletion erase the Firebase identity | **not wired** — see below |
| `TENTACLE_FIREBASE_SERVICE_ACCOUNT_FILE` | …or a path to read that JSON from | — |
| `TENTACLE_APNS_KEY` (or `TENTACLE_APNS_KEY_FILE`) + `TENTACLE_APNS_KEY_ID` / `TENTACLE_APNS_TEAM_ID` / `TENTACLE_APNS_TOPIC` | push delivery to a closed app (§ Push notifications); any missing ⇒ silent no-op. `TENTACLE_APNS_ENV=sandbox` targets Apple's sandbox gateway for a development build | **not wired** — see below |
| `TENTACLE_DISABLE_DOCS` | set ⇒ no `/docs`, `/redoc`, `/openapi.json` (they publish the whole route map). Unset in local dev | ecs.yaml |
| `TUNNEL_TOKEN` | Cloudflare tunnel credential (cloudflared sidecar) | SSM `/tentacle/cloudflared-token` |

Secrets live in **SSM Parameter Store** (SecureString), never in git.

**"Not wired" means the task definition does not read it yet.** A SecureString in SSM
reaches the container only through a `Secrets:` entry on the `api` container in
`infra/aws/ecs.yaml` *and* that parameter's ARN in the ExecutionRole's
`read-tentacle-secrets` policy in the same file — then a stack update and an image
roll. Writing the parameter alone changes nothing: the server keeps seeing the variable
unset, and each row marked that way fails quietly in that state (the report queue
answers 404, deletion logs "identity left behind", push sends nothing, a sign-up's code
is never sent, the summariser never falls back to Claude). The rows that name an
SSM path are the ones ecs.yaml already reads; a test holds the two in agreement, so a
row cannot claim a path the stack does not inject.

### Everything else the server reads

The table above is what a deployment *must* decide. Everything else the server reads is
a limit or a tuning knob that ships with a working default — none of it needs setting to
run. It is listed here because an operator tuning a limit, or debugging why a request was
refused, otherwise has to grep the source to discover the knob exists. Defaults are the
values in code today: `tests/test_docs.py` derives every variable name and literal
default from `app/` and holds the two tables to them, so a knob cannot be added, renamed
or re-defaulted without this page moving with it.

| Var | Purpose | Default |
|-----|---------|---------|
| `TENTACLE_GIT_SHA` | commit the image was built from; surfaces as `sha` in `GET /health`. Set by `deploy.sh` — an `unknown` here means the running image predates the stamp | `unknown` |
| `TENTACLE_MAX_BODY_MB` | global request-body ceiling (`BodyLimitMiddleware`) | `100` |
| `TENTACLE_MAX_AUDIO_MB` | per-recording ceiling for `/analyze` uploads | `30` |
| `TENTACLE_MAX_SCORE_MB` | ceiling for an uploaded MusicXML/`.mxl` score | `5` |
| `TENTACLE_MAX_SCORE_UNZIP_RATIO` | how many times its compressed size an `.mxl` may inflate to before it is refused as a zip bomb | `4` |
| `TENTACLE_MAX_SCORE_NOTES` | notes a parsed score may hold before it is refused | `60000` |
| `TENTACLE_ANALYZE_TIMEOUT_S` | wall-clock cap on one `/analyze` run | `90` |
| `TENTACLE_MAX_DECODE_SECONDS` | longest audio the decoder will accept, in seconds | `600` |
| `TENTACLE_FFMPEG_DECODE_TIMEOUT_S` | wall-clock cap on one ffmpeg decode | `60` |
| `TENTACLE_PITCH_ENGINE` | the pitch detector `/analyze` grades with: `yin` (the default), `swiftf0` (SwiftF0 if its package is installed, else YIN with a warning) or `auto` (the same, silently). Anything else falls back to `yin` — there is no other engine; pYIN and CREPE were dropped and survive only as bench baselines | `yin` |
| `TENTACLE_ANALYTICS_MAX_PER_HOUR` | per-IP budget for `/analytics/events` | `600` |
| `TENTACLE_ANALYTICS_BODY_BYTES` | ingress ceiling for the unauthenticated `/analytics/events` body. Its batch cap and per-IP budget both run *after* the body is parsed, so this is what actually bounds the work | 1 MB |
| `TENTACLE_JSON_BODY_BYTES` | ingress ceiling for every JSON request body — read and parsed in full before any model check, so this, not `TENTACLE_MAX_BODY_MB`, is what bounds a JSON route; the multipart uploads keep the global ceiling | 256 KB (`256 * 1024`) |
| `TENTACLE_IDEMPOTENCY_MAX_BYTES` | ceiling on the total response bytes the idempotency cache holds. The entry-count cap is not a memory bound: 10,000 × 1 MiB is a 10 GiB ceiling on a 2 GB task | 64 MB |
| `TENTACLE_ANALYTICS_ADMIN_TOKEN` | opens the analytics read endpoints; empty ⇒ they stay shut | — |
| `TENTACLE_RL_MAX_KEYS` | size at which the in-memory rate-limit table sweeps expired keys | `10000` |
| `TENTACLE_LOGIN_MAX_FAILS` | failed sign-ins tolerated per (account, source IP) pair within the window | `8` |
| `TENTACLE_LOGIN_MAX_FAILS_IP` | failed sign-ins tolerated per source IP within the window | `40` |
| `TENTACLE_LOGIN_MAX_FAILS_ACCOUNT` | failed sign-ins tolerated per account across all sources within the window | `60` |
| `TENTACLE_LOGIN_WINDOW_S` | the window those two counts apply over, in seconds | `900` |
| `TENTACLE_REGISTER_MAX` / `TENTACLE_REGISTER_WINDOW_S` | sign-ups tolerated per IP, and the window | `20` / `3600` |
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
| `TENTACLE_MAX_SCAN_CONCURRENT` / `TENTACLE_SCAN_QUEUE_WAIT_S` | scan uploads processed at once, and how long an excess upload waits for a slot before it is refused | `3` / `20` |
| `TENTACLE_GZIP_LEVEL` | zlib level for response compression | `6` |
| `TENTACLE_SCAN_PREFIX` | key prefix for scans in `TENTACLE_SCAN_BUCKET` | `user-scans` |
| `AWS_REGION` | region for the S3 scan store | `us-east-1` |
| `TENTACLE_LIBRARY_DB` | path to the local library catalog database (the image sets it to `/srv/tentacle/seed_catalog.db` — outside `/app`, because the api container runs as a non-root user that owns nothing in the source tree and SQLite writes the catalog's WAL sidecars beside it) | Dockerfile |
| `TENTACLE_PDMX_ROOT` / `TENTACLE_THESESSION_ROOT` | local corpus roots for those two providers | — |
| `TENTACLE_LIB_<SOURCE>_ROOT` | root of a folder-backed library source (`TENTACLE_LIB_FIRSTSONGS_ROOT`, …); unset ⇒ `_library/<source>` | — |
| `TENTACLE_SCORES_CDN` | CDN origin to serve score files from | — |
| `TENTACLE_LIBRARY_MAX_PER_HOUR` / `TENTACLE_LIBRARY_BURST_PER_MIN` | budget for unauthenticated library reads | `1800` / `240` |
| `TENTACLE_LIBRARY_MAX_NOTES` | cap on notes the curator and the CDN uploader keep per score | `10000` |
| `TENTACLE_LESSON_POLL_TIMEOUT_S` | how long a transcription job is polled before giving up | `600` |
| `TENTACLE_LESSON_STALE_MIN` | minutes after which an unfinished lesson job is considered dead | `60` |
| `TENTACLE_MAX_LESSON_MB` / `TENTACLE_MAX_LESSON_CONCURRENT` | per-lesson upload ceiling / concurrent lesson slots | `80` / `3` |
| `TENTACLE_LESSON_DAILY_MAX` / `TENTACLE_LESSON_MONTHLY_MINUTES` | per-account lesson cost gates | `12` / `600` |
| `TENTACLE_LESSON_TRANSCRIBER` | the speech-to-text provider; `gladia` is the only one, any other value refuses every lesson | `gladia` |
| `TENTACLE_LESSON_SUMMARIZER` | force `gemini` or `claude`; unset ⇒ whichever has a key, Gemini first | — |
| `TENTACLE_LESSON_MODEL` / `TENTACLE_LESSON_MODEL_GEMINI` / `TENTACLE_LESSON_MODEL_CLAUDE` | the summary model — one id for whichever provider it names, or one per provider; unset ⇒ `gemini-flash-latest` / `claude-sonnet-5` | — |
| `GOOGLE_API_KEY` | accepted as an alias for `GEMINI_API_KEY` by the summarizer | — |
| `TENTACLE_STUDENT_ENGINES` | which student-model engines to run, comma-separated | `baseline` |
| `TENTACLE_STUDENT_BURST_PER_MIN` / `TENTACLE_STUDENT_SESSIONS_PER_HOUR` | per-account brake on practice-session ingest, which recomputes the whole skill model; `0` disables a window | `120` / `600` |
| `TENTACLE_STUDENT_REC_BURST_PER_MIN` / `TENTACLE_STUDENT_RECS_PER_HOUR` | the same brake on recommendation status changes, which run the same recompute | `30` / `300` |
| `TENTACLE_STUDENT_REBUILD_BURST_PER_MIN` / `TENTACLE_STUDENT_REBUILDS_PER_HOUR` | the same brake on `POST /student/rebuild`, the whole-log replay — heavier than either of the two above | `2` / `6` |
| `TENTACLE_RESEND_MAX_ACCOUNT` | per-account hourly backstop on verification-code resends (the per-source brake is separate) | `60` |
| `TENTACLE_USERNAME_CHECK_MAX` | hourly brake on `/username-available`, per source address when anonymous and per account when signed in | `120` |
| `TENTACLE_IMPORT_SCORE_WORKERS` / `TENTACLE_IMPORT_SCORE_WAIT_S` | how many `/library/import` difficulty parses (music21) may run at once, and how long a request waits for a slot before it is refused | `1` / `15` |
| `TENTACLE_IMPORT_BURST_PER_MIN` / `TENTACLE_IMPORT_MAX_PER_HOUR` | per-account brake on `/library/import` | `20` / `200` |
| `TENTACLE_IMPORT_TIMELINE_MEMO` | how many imported scores' parsed timelines `/notes` keeps memoised by content hash | `16` |
| `TENTACLE_SCAN_READ_S` / `TENTACLE_MAX_SCAN_CONCURRENT_PER_ACCOUNT` | the read deadline on a scan upload (`PUT /library/scans`), and how many of the upload slots one account may hold at once | `180` / `2` |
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
matters). Put the JSON in SSM as a SecureString — and nowhere else — then wire it: a
`Secrets:` entry for `TENTACLE_FIREBASE_SERVICE_ACCOUNT` on the `api` container in
`infra/aws/ecs.yaml` plus the parameter's ARN in `read-tentacle-secrets`, a stack
update, an image roll (the parameter must exist before the update, or the new task
fails at start with the old one already draining). Until that is done the deletion
warning keeps appearing however carefully the parameter was written. That role can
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

The key is a secret → SSM SecureString, like the others — and, like the Firebase
service account above, **none of these variables is on the task yet**: each needs a
`Secrets:` (or, for the non-secret id/team/topic, `Environment:`) entry in
`infra/aws/ecs.yaml`, the ARN in `read-tentacle-secrets`, a stack update and a roll.
`is_configured()` stays false until the container can see all of them. Prefer `TENTACLE_APNS_KEY`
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

### Restricted database role (cut the API off the master credential)

The API has run as the cluster's **master** user — full rights on both clusters. The
fix is its own role, `tentacle_app`, which owns the app's tables in the `tentacle`
database and nothing else: no `rds_superuser`, no role management, no other database.
The SQL is `ops/app_role.sql` (idempotent, with the reasoning inside); the stack side
is already wired — `DatabaseUrlParameter` in `infra/aws/ecs.yaml` names which SSM
parameter carries the API's DSN, and both candidates are in the execution role's
policy, so the cut-over and the rollback are each one parameter flip.

The whole thing, in order, **from the repository root** (the paths below are relative
to it). Every step is reversible until step 4, and step 4 is reversed by step 6; every
step can also be re-run, which matters because a failure in step 3 sends you back to
step 2.

```bash
# 1. A password for the role, into SSM. Never in git, never in a shell history file:
#    generate it into the parameter directly.
aws ssm put-parameter --name /tentacle/db-app-password --type SecureString \
  --value "$(openssl rand -base64 30)" --overwrite

# 2. The role, created BY THE MASTER USER (that is what gives master ADMIN on it,
#    which app_role.sql needs to hand the tables over), then the grants. The password
#    never appears in SQL text: Postgres logs the full statement of anything that
#    errors, the cluster's log is exported to CloudWatch (db.yaml), and a bare
#    CREATE ROLE errors on the second run — so the role is created without a password
#    and given a SCRAM verifier computed client-side (libpq, via psycopg). A verifier
#    in a log is not a password; a plaintext one is.
MASTER_DSN="$(aws ssm get-parameter --name /tentacle/database-url --with-decryption --query Parameter.Value --output text)"
APP_PW="$(aws ssm get-parameter --name /tentacle/db-app-password --with-decryption --query Parameter.Value --output text)"
APP_VERIFIER="$(apps/server/.venv/bin/python -c "
import sys, psycopg
with psycopg.connect(sys.argv[1]) as c:
    print(c.pgconn.encrypt_password(sys.argv[2].encode(), b'tentacle_app', b'scram-sha-256').decode())
" "$MASTER_DSN" "$APP_PW")"
psql "$MASTER_DSN" -v ON_ERROR_STOP=1 -v verifier="$APP_VERIFIER" <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tentacle_app') THEN
    CREATE ROLE tentacle_app LOGIN;
  END IF;
END $$;
ALTER ROLE tentacle_app PASSWORD :'verifier';
SQL
psql "$MASTER_DSN" -v ON_ERROR_STOP=1 -f apps/server/ops/app_role.sql

# 3. The app's DSN: the master DSN with the user and password swapped. Check it
#    connects and can see the tables BEFORE anything points at it.
APP_DSN="$(python3 -c "
import sys, urllib.parse as u
m = u.urlsplit(sys.argv[1]); pw = u.quote(sys.argv[2], safe='')
print(u.urlunsplit(m._replace(netloc=f'tentacle_app:{pw}@{m.hostname}:{m.port or 5432}')))
" "$MASTER_DSN" "$APP_PW")"
psql "$APP_DSN" -Atc "select count(*) from users"          # a number, not an error
aws ssm put-parameter --name /tentacle/app-database-url --type SecureString --value "$APP_DSN" --overwrite

# 4. The flip. Same stack update as any other ecs.yaml change, one parameter different;
#    the service rolls to a task reading the new DSN (~3 min). The other two overrides
#    are the values the stack has (or should have) today: `aws cloudformation deploy`
#    sends UsePreviousValue for every parameter it is not given, and a parameter the
#    stack has never carried has no previous value, so the change set is rejected
#    outright if this is the first update since those parameters were added. Naming
#    them is harmless once the stack has them — just keep them at their current
#    values (AnalyticsDbSecurityGroupId stays '' while analytics rides the shared DSN).
aws cloudformation deploy --stack-name tentacle-ecs --template-file infra/aws/ecs.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides DatabaseUrlParameter=/tentacle/app-database-url \
    DbStackName=tentacle-db AnalyticsDbSecurityGroupId=''

# 5. Verify — the API is up AND it is the app role that is connected.
curl -fsS https://api.jointentacle.com/v1/health
psql "$MASTER_DSN" -Atc "select distinct usename from pg_stat_activity where datname='tentacle' and usename like 'tentacle%'"
#    → tentacle_app (the master may still appear for your own psql session)
psql "$MASTER_DSN" -Atc "select rolsuper, rolcreaterole, rolcreatedb from pg_roles where rolname='tentacle_app'"
#    → f|f|f

# 6. Rollback, if the task will not start or health fails: the same deploy with
#    DatabaseUrlParameter=/tentacle/database-url. Nothing in the database needs undoing —
#    the master is a member of tentacle_app and can do everything it could before.
```

Afterwards, migrations keep running as the master (`migrate up` with the master DSN,
as today) — but the runner issues the DDL **as `tentacle_app`** (`SET ROLE`, which the
membership from step 2 is what permits), so whatever a migration creates is *owned* by
the app. That is the property the app needs, not merely read/write: its boot-time
`CREATE INDEX IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` and the analytics
`REFRESH MATERIALIZED VIEW` are owner-checked before Postgres notices there is nothing
to do, and no default privilege can confer ownership. A migration run by hand in
`psql` as the master (not through `app.migrate`) leaves a master-owned table the app
can query but not maintain — the next task start then fails that store's init on every
request until `ops/app_role.sql` is re-run, which is idempotent and is the repair.
`tests/test_migrate.py` runs the cut-over against a scratch database and proves the
post-cut-over migration shape end to end.

Not done here, and worth its own ruling: the app still runs DDL at boot
(`CREATE TABLE IF NOT EXISTS` in every `init_db`), which is why the role has to own
the tables rather than merely read and write them. The stricter shape — the app does
no DDL and migrations are the only schema path — is a server change, not a grant.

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
