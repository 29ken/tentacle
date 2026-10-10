# Pending deploys — what's merged but not live

This file is the queue between "merged to `main`" and "running in production".
Ken doesn't operate AWS; **the collaborator deploys**. If you (or your Claude)
are about to redeploy anything, work through this file top to bottom — and move
what you shipped into "Shipped" afterwards so the queue stays truthful.

How things go live, in the order they usually need to happen:

| Surface | Command | When it's needed |
|---------|---------|------------------|
| CloudFormation stacks | `aws cloudformation deploy --template-file infra/aws/<x>.yaml --stack-name <existing> --parameter-overrides …` | anything under `infra/aws/` changed (buckets, task env, params) |
| DB migrations | `DATABASE_URL=<prod, from SSM /tentacle/database-url> python -m app.migrate status` then `… up` | a new `migrations/NNNN_*.sql` landed |
| API image | `cd apps/server && ./deploy.sh` | anything under `apps/server/` changed |

Notes that save you a bad afternoon:

- **ECS env vars inject at task START.** Changing a stack parameter (e.g.
  `LessonsAllowlist`) does nothing to the running task — after the stack update,
  roll the service (`./deploy.sh`, or `aws ecs update-service --force-new-deployment`).
- **Deploy stacks/migrations before (or with) the image** that needs them — new
  code pointed at a bucket or table that doesn't exist yet degrades or 500s.
- On a DB that predates the migration runner, `migrate status` may list early
  migrations as pending even though the schema exists — see
  `migrations/README.md` ("Adopting on the live DB"): stamp the **baseline by name**
  (`python -m app.migrate stamp 0001_initial.sql`), then `up`. Only `0001` is a dump of
  what the auto-init already built; stamping the rest marks DDL applied without running
  it, and `status` — which is the *Confirm* probe half this queue is ticked off with —
  then reads green for a schema that never got it. The runner refuses a bare `stamp`
  for that reason.

## Seeing what's pending (don't trust this file blindly)

The live server reports the commit it was built from:

```bash
curl -s https://api.jointentacle.com/v1/health   # → {"status":"ok", …, "sha":"<commit>"}
git fetch origin
git log --oneline <sha>..origin/main -- apps/server infra/aws
```

That log **is** the pending list — plus any stack-parameter values (like the
lessons allowlist) that never show up as commits. If `sha` reads `"unknown"`,
the server predates the stamp (added 2026-08-21) and the checklist below is the
best record; the first stamped deploy fixes that permanently.

If `sha` ends in **`-dirty`**, the image was built from a tree with uncommitted or
untracked files in `apps/server` — `deploy.sh` says so loudly at build time and stamps
the suffix so it can never be mistaken for a clean commit. `<sha>-dirty` is not a valid
git rev, so strip it and treat the answer as a **lower bound** on what is pending:

```bash
sha=$(curl -s https://api.jointentacle.com/v1/health | sed -n 's/.*"sha":"\([^"]*\)".*/\1/p')
git log --oneline "${sha%-dirty}"..origin/main -- apps/server infra/aws
```

The live image also holds whatever that build's working tree carried on top, and the
only record of what that was is the list `deploy.sh` printed — so whoever deploys dirty
writes it into the entry they tick off here.

If `git log` answers **`fatal: bad revision`** for a sha that is not `unknown`, the
commit exists on no branch of github.com/29ken/tentacle: the image was built from a
clone whose `origin` was a fork or a local mirror (that is how `ddc7b4d6-dirty` came to
be live on 2026-09-13 — a merge made locally that GitHub never saw). Nothing in this
file can be derived from such a sha; treat **every** unticked entry below as dark, and
rebuild from a clone of the canonical repository:

```bash
git remote get-url origin          # must be github.com/29ken/tentacle
git switch main && git pull --ff-only
cd apps/server && ./deploy.sh      # refuses any other origin, or one it cannot fetch
```

Then re-derive the Queue heading against the new sha and tick what it carries.

## Queue (re-derived 2026-09-05 against live sha `000fa470`)

`GET /v1/health` reports `000fa470`, and every line below was checked against it
with `git merge-base --is-ancestor <commit> 000fa470`. That test only answers one
question — is this commit inside the running image — so the queue is split by what
it can actually decide:

- **Dark** — the commit is not in the live image. Deploy it.
- **Can't tell from git** — the thing that has to happen isn't a commit *in* the
  image (a stack deploy, an applied migration, an SSM value), so ancestry proves
  nothing either way and only the item's *Confirm* line does. Check before you
  skip one, and before you redo one.
- **Shipped** — an ancestor of `000fa470`, kept as a record. Nothing to do.

### Dark — merged, not live

- [ ] **google-auth 2.59.1 → 2.60.0 — IMAGE (Dependabot #1114's good half, lock regenerated in
      the 3.12 image).** Its partner tenacity 9.2 is google-genai's ceiling and is floored in
      `dependabot.yml`. Rides the next image roll. No stack, no migration. **Verify:**
      `docker run --rm --entrypoint pip <image> show google-auth | grep Version` → `2.60.0`.
- [ ] **fastapi 0.142.2 · uvicorn 0.54 · anthropic 1.11 · google-genai 2.28 — IMAGE (Dependabot
      #1111, lock regenerated in the 3.12 image).** The grouped python bump of 2026-10-06
      (psycopg 3.3.6, psycopg-pool 3.3.3, google-auth 2.59.1, boto3 1.43.108, cryptography
      50.0.2 alongside; the fresh resolve also moves numba 0.68 / llvmlite 0.50). Rides the
      next image roll. No stack, no migration. **Verify:** `docker run --rm --entrypoint pip
      <image> show fastapi | grep Version` → `0.142.2`.
- [ ] **cloudflared 2026.9.1 → 2026.9.3 — STACK `tentacle-ecs` (branch `infra`).** Dependabot's
      #1103 moved the pin file; `ecs.yaml`'s `CloudflaredImage` default follows it here.
      The usual stack update; the sidecar restarts on the new tag. **Verify:**
      `aws ecs describe-task-definition --task-definition tentacle-api --query
      'taskDefinition.containerDefinitions[?name==`cloudflared`].image'` shows `2026.9.3`
      and `GET /v1/health` answers through the tunnel.
- [ ] **numpy 2.5.3 · boto3 1.43.96 · google-genai 2.24 — IMAGE (Dependabot #1094, lock
      regenerated in the 3.12 image).** The first library bump the Python 3.12 move
      unblocked; the scoring/compare suites pass on it. Rides the next image roll. No stack,
      no migration. **Verify:** `docker run --rm <image> python -c "import numpy; print(numpy.__version__)"`
      → `2.5.3`.
- [ ] **The image runs Python 3.12 — IMAGE (branch `infra`; new base `python:3.12-slim`, lock re-resolved inside it).** The interpreter moves, the direct pins do not; two transitives the old interpreter held back come along (scipy 1.17.1 → 1.18.1, contourpy 1.3.3 → 1.4.0). `deploy.sh --pull` fetches the new base on its own. No stack, no migration. Then, once, in the OWNER's hands on the runner host: `./infra/runner/setup.sh unused-token` so each runner's `.path` carries `python@3.12` (CI prepends the keg per job in the meantime — `infra/ci/python.sh` — so nothing is red while it waits). **Verify:** `curl -s $API/v1/health | jq -r .sha` → the new sha; `docker run --rm --platform linux/arm64 <image> python --version` → `Python 3.12.x`; `docker run --rm --platform linux/arm64 --entrypoint pip <image> check` → `No broken requirements found.`
- [ ] **uvicorn 0.53 · boto3 1.43.95 · anthropic 1.6 — IMAGE (Dependabot #1079, lock
      regenerated in the image).** Routine minor bumps; rides the next image roll with the
      entries below. No stack, no migration. **Verify:** `docker run --rm <image> pip show
      uvicorn | grep Version` → `0.53.0`.
- [x] **OSMD's optional native `gl` module is an empty stub — NO DEPLOY NEEDED.** Client
      tooling: the root `package.json` overrides `opensheetmusicdisplay`'s `gl` with
      `infra/npm-stubs/gl`, so `npm ci` no longer runs headless-gl's node-gyp install
      script on the runner for a backend the app never loads; `tests/test_ci_workflow.py`
      holds the lock to it. **Verify:** nothing to run.
- [ ] **Old catalog copies expire after 30 days — STACK `tentacle-storage`
      (`infra/aws/storage.yaml`) + the publish script.** `publish_catalog.sh` now keeps its
      by-content copy under `catalog/versions/` and a lifecycle rule on the scores bucket
      expires that prefix after 30 days; the live `catalog/library_curated.db` sits outside
      it and never expires. The bucket being world-readable through the CDN is accepted
      and written into the template: the catalog is public-domain metadata. Copies
      published before this sit at the old `catalog/library_curated.<sha>.db` shape,
      which no rule covers — `aws s3 mv` them under `catalog/versions/` (or delete them)
      by hand once. No image, no migration. **Verify:** `aws s3api
      get-bucket-lifecycle-configuration --bucket jointentacle-scores` shows
      `expire-catalog-versions` on prefix `catalog/versions/`, 30 days, Enabled; and
      `aws s3 ls s3://jointentacle-scores/catalog/` still lists `library_curated.db`.
- [x] **`AllowedCidr` has no default in the two DB templates — NO DEPLOY NEEDED.** No
      stack action for existing stacks: `aws cloudformation deploy` sends UsePreviousValue
      for a parameter it is not given, so `tentacle-db` keeps the /32 it has. A FRESH deploy
      of `db.yaml` or `db-analytics.yaml` must now pass `--parameter-overrides
      AllowedCidr=<your ip>/32` (DEPLOY.md shows it). **Verify:** `aws cloudformation
      describe-stacks --stack-name tentacle-db --query 'Stacks[0].Parameters'` still
      lists the AllowedCidr value after the next update of that stack.
- [x] **The iOS privacy manifest is held to the code — NO DEPLOY NEEDED.** Native
      source + a test: `PrivacyInfo.xcprivacy` drops Performance Data (Sentry tracing is
      off) and declares the username as a linked User ID; `tests/test_privacy_manifest.py`
      parses the three manifests and fails if either fact drifts. Nothing server-side.
      **Verify:** nothing to run.
- [x] **The licence gate is an allow-list — NO DEPLOY NEEDED.** CI only:
      `tests/test_licenses.py` used to refuse copyleft families by regex and pass
      everything else, so `UNLICENSED`, `SEE LICENSE IN …` and any id it had not heard
      of went through; every shipped package must now carry an SPDX id from `ALLOWED`
      (any `OR` arm; every `AND` arm). **Verify:** nothing to run.
- [ ] **A lesson upload that lands off `api.gladia.io` fails before transcription — IMAGE
      (branch `studio`).** The Gladia client now requires the `/upload` reply's `audio_url`
      host to be in `transcribe.PROVIDER_HOSTS` before the (billed) transcription request;
      a CDN or tampered address is a `failed` job (take stays pending), a warning naming
      the host, and the ledger row is kept for the sweep. No stack, no migration.
      **Verify:** a real lesson still transcribes; if EVERY lesson fails with "stored the
      upload somewhere unexpected", the provider moved uploads — add its host to
      `PROVIDER_HOSTS`. Logs: `grep "landed off the provider"` should be empty.
- [ ] **Sessions carry the device's zone; the stats say which clock the streak is on — IMAGE (branch `student-model`).** `POST /student/sessions` takes an optional IANA `tz` beside `local_day` (session `schema_version` 1 → 2; the reader takes both shapes, old rows keep folding on UTC days), the fold records the newest zone on the stats row, and `GET /student/model` `stats` gains `streak_tz`. No migration. **Verify:** `curl -s -X POST $API/v1/student/sessions -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"tz":"not a zone","duration_minutes":1}'` → 422 naming `tz` (was 201, the field ignored; nothing is written), and after the app has posted one session from a device, `curl -s $API/v1/student/model -H "Authorization: Bearer $TOKEN" | jq .stats.streak_tz` → that device's zone, e.g. `"Asia/Seoul"` (was absent).
- [ ] **A re-created provider identity on a bound email RE-BINDS the account — IMAGE
      (branch `community`; replaces a plain 409 refusal that was merged for this
      collision and taken out again before it shipped — its entry is gone from here).**
      `/oauth/firebase` and `/oauth/google` used to INSERT a second verified row for an
      email already bound to an OLD firebase_uid / google_sub and trip
      `idx_users_verified_email` on every attempt; the row is now re-bound to the new
      provider id, its sessions are deleted, and one `auth.rebind user_id=… provider=…`
      line is logged. No stack, no migration. **Verify:** sign in with a fresh Firebase
      uid for an email that already has a Firebase account → `200` with the ORIGINAL
      username, and the previous device's token answers `401` on `GET /community/me`.
- [ ] **Under-13 sign-up takes a PARENT's email — MIGRATION `0019_parent_consent.sql` +
      IMAGE (branch `community`).** `users.parent_email` / `users.parent_consented_at` and
      a `parent_consents` code table. `/register` with an under-13 birth date and
      `parent_email` creates a `pending` row with NO child email, always `role='student'`
      (a `role` in the body is ignored), and a session, and emails the parent a code
      through the existing SMTP relay (no new env var);
      `POST /community/consent/parent {code}` grants, `POST /community/consent/parent/request
      {parent_email?}` (re)sends. This is the one password sign-up/sign-in that stays open
      with Firebase configured; `/login` now answers `401` (not `403`) to a wrong password
      for any username, and a legacy account's correct password still gets the `403`
      without spending a brake slot. Run `migrate up` before the image. **Verify:**
      `python -m app.migrate status` lists `0019_parent_consent` as `[x]`; a `/register`
      with `"birth_year": <this year − 9>, "parent_email": "…"` answers `200` with
      `parent_consent_required: true` and `user.email: null`.
- [ ] **An under-13 cannot sign up through a provider — IMAGE (branch `community`;
      rides on the parent-path entry above).** `/oauth/google` and `/oauth/firebase`
      used to provision a `pending` row carrying the child's own provider email; a NEW
      account whose age gate answers under-13 is now refused with
      `400 "under-13s sign up with a username, a password and a parent's email — go back
      and choose that"` and `X-Consent-Required: parent_signup_required`, and nothing is
      inserted. A returning under-13 (row found by provider id or verified email) signs
      in as before. No stack, no migration. **Verify:** a fresh Google/Firebase token with
      `"birth_year": <this year − 9>, "accepted_terms": true` answers `400` with that
      header, and `SELECT 1 FROM users WHERE email = <that address>` finds nothing.
- [ ] **Pushes in the device's language — MIGRATION `0020_device_tokens_locale.sql` +
      IMAGE (branch `community`).** `device_tokens.locale TEXT NULL`; `POST /push/register`
      takes an optional `locale` (BCP-47, reduced to one of the nine the app ships, else
      `en`) and every lock-screen push is rendered per device from
      `app/community/push_i18n.py`. Rows without a locale — every device until it
      re-registers — read English as before. Run `migrate up` before the image.
      **Verify:** `python -m app.migrate status` lists `0020_device_tokens_locale` as
      `[x]`; register with `{"token": …, "locale": "ko-KR"}` and
      `SELECT locale FROM device_tokens WHERE token = …` reads `ko`.
- [ ] **Birth month on the age gate — MIGRATION `0018_users_birth_month.sql` + IMAGE
      (branch `community`).** `users.birth_month SMALLINT NULL`; `/register`, both
      `/oauth/*` bodies and `/me/age-gate` accept `birth_month` (1–12) and the 13 and 18
      checks subtract a year until the birth month has passed (the birth month itself
      counts as not reached). A client that sends no month keeps the year-only rule.
      Run `migrate up` before the image. **Verify:** `python -m app.migrate status` lists
      `0018_users_birth_month` as `[x]`; a `/register` with `"birth_month": 13` answers
      `422`.
- [ ] **Class ownership transfer — IMAGE (branch `community`).** New
      `POST /community/classrooms/{id}/owner {username}`: the owner hands the class to
      an active co-teacher whose account is a consented teacher's and stays in it as a
      teacher; the account-deletion 409 now names the control (People tab → Transfer
      ownership). No stack, no migration. **Verify:** as an owner with a promoted
      co-teacher, the POST answers `200` with `owner.username` = the co-teacher; then
      `DELETE /community/me` as the old owner answers `200` (was `409`).
- [ ] **Co-teacher promotion needs a consented teacher account — IMAGE (branch
      `community`).** `POST /classrooms/{id}/members/{u}/role` with `teacher` now answers
      `409 "only a teacher account with consent can be made a co-teacher"` unless the
      target's ACCOUNT is `role='teacher'` with `consent_status='granted'`; demotion is
      untouched. No stack, no migration. **Verify:** as an owner, promote an approved
      student-account member → `409`; promote an approved teacher-account member → `200`.
- [ ] **Practice backup takes the school-consent gate — IMAGE (branch `community`).**
      `PUT /community/me/state` sat behind the parent-only gate while practice-minutes,
      the student model and the library had moved to the school gate, so every
      school-consented under-13's sign-out flush failed silently. No stack, no migration.
      **Verify:** as a `pending` student a teacher has approved into a class,
      `PUT /community/me/state` with `{"data":{}}` answers `200` (was `403`).
- [ ] **Legacy marks pushes (no `base_rev`) close on 2026-12-01 — IMAGE (branch
      `library`).** `PUT /library/marks/doc` without `base_rev` is accepted until
      `LEGACY_MARKS_CUTOFF` (UTC midnight, 1 Dec 2026) and answers `426` with
      "update Tentacle to keep your markings in sync" from then on; a body with
      `base_rev` is unaffected. No stack, no migration. **Verify:** before the date, a
      legacy PUT is `200`; on/after it, `426` with that `detail`.
- [ ] **A re-created provider identity on a bound email is a 409, not a 500 — IMAGE
      (branch `community`).** `/oauth/firebase` and `/oauth/google` used to INSERT a
      second verified row for an email already bound to an OLD firebase_uid / google_sub
      and trip `idx_users_verified_email` on every attempt; they now refuse with
      "an account already uses this email with a different sign-in". No stack, no
      migration. **Verify:** sign in with a fresh Firebase uid for an email that already
      has a Firebase account → `409` with that `detail` (not "something went wrong on
      our end").
- [ ] **Upload 400s keep their reason, drop the server's temp path — IMAGE (branch
      `karaoke`, + the `library` search-502 call site).** music21/soundfile/ffmpeg name the
      file they were handed, and that was the API's own `/tmp/tmp….musicxml` path echoed to
      an anonymous caller; the message is redacted and the raw one logged, and the IMSLP
      search 502 is scrubbed the same way. No stack, no migration. **Verify:** `curl -s -F
      'score=@truncated.musicxml' https://api.jointentacle.com/v1/score/notes` answers a
      `400` whose `detail` contains no `/tmp` or `/var` path.
- [ ] **Double stops: a masked voice needs energy at the shared partial — IMAGE (branch
      `karaoke`).** The benefit-of-the-doubt mask for an in-tune octave/twelfth fired even
      when the coincident harmonic sat under the presence floor, grading an unplayed upper
      voice "in tune"; it now abstains there. No stack, no migration. **Verify:** the
      double-stop bench (`tests/test_pitch_accuracy.py -k "double_stops or unplayed"`) is
      green on the built image.
- [ ] **Media guard: XML manifests refused by signature, no audioread retry when ffmpeg
      refused — IMAGE (branch `karaoke`).** A DASH `.mpd` reached ffprobe (which opens the
      segments it names), and a failed decode fell through to audioread's un-pinned ffmpeg.
      No stack, no migration. **Verify:** `curl -s -o /dev/null -w '%{http_code}' -F
      'audio=@x.mpd' -F score_id=twinkle https://api.jointentacle.com/v1/analyze` with a
      one-line `<MPD/>` file answers `400` at once.
- [ ] **Upload parse memo evicted per path — IMAGE (branch `karaoke`, + the `library`
      call-site swap).** Serving an uploaded score dropped EVERY parsed-score memo, so one
      pupil's upload sent the class's warm Bach back through music21 under the global lock;
      now only the temp path's entries go. No stack, no migration. **Verify:** two quick
      `GET /v1/scores/twinkle/notes`, a `POST /v1/score/notes` upload between them — the
      second GET is as fast as the first (no `converter.parse` in the log for twinkle).
- [ ] **Analysis budget counts in-flight uploads — IMAGE (branch `karaoke`).** The check ran
      before the body and the record after it, so N simultaneous POSTs from one address
      all passed; the middleware now adds its own admitted-and-unfinished count. No stack,
      no migration. **Verify:** 61 concurrent `curl -F audio=@take.m4a -F score_id=twinkle
      https://api.jointentacle.com/v1/analyze` from one address: at least one `429` lands
      before any of them has finished uploading.
- [ ] **Boot no longer waits on the job reconcile — IMAGE (branch `karaoke`, with the
      `studio` + `student-model` create() barriers).** The two orphan-job reclaims ran inline
      before the socket bound, so a DB unreachable at boot cost ~180 s and the ECS health
      check killed the task: a total outage over a bad DSN. They run on a thread each now
      (one per store, so the lessons provider sweep never leaves rebuilds unguarded). No
      stack, no migration. **Verify:** after a deploy, `GET /v1/health` answers within
      seconds of the task starting; the log still shows any `reclaimed N … job(s)` line.
- [ ] **CORS exposes `X-Consent-Required`, `Retry-After`, `Deprecation` — IMAGE (branch
      `karaoke`).** A cross-origin fetch hides every non-safelisted response header unless
      the server names it, so the app read null for the consent signal on a device while
      every TestClient test passed. No stack, no migration. **Verify:** `curl -s -D - -o
      /dev/null -H 'Origin: capacitor://localhost' https://api.jointentacle.com/v1/health |
      grep -i access-control-expose-headers` lists all three.
- [ ] **Score uploads: parser pinned to MusicXML, .mxl bounded by real inflated size, no
      music21 pickle — IMAGE (branch `karaoke`).** An upload named `x.mid` went to the MIDI
      parser past every guard, a member lying about its `file_size` inflated in full, and
      every parse left an orphan `.p.gz` in `/tmp/music21`. No stack, no migration.
      **Verify:** `curl -s -o /dev/null -w '%{http_code}' -F 'score=@any.mid'
      https://api.jointentacle.com/v1/score/notes` answers `400` at once, not a 30 s parse.
- [ ] **JSON bodies default to a 256 KB ingress ceiling — IMAGE (branch `karaoke`).** Every
      JSON route without a cap of its own rode the 100 MB ceiling and was json.loads'd
      in full before its model ran; now only the named upload routes get a large one.
      Tunable via `TENTACLE_JSON_BODY_BYTES`. **Verify:** `curl -s -o /dev/null -w '%{http_code}'
      -X POST https://api.jointentacle.com/v1/community/login -H 'content-type: application/json'
      -H 'content-length: 1048576'` answers `413` immediately (no body sent).
- [ ] **Push only to consented accounts — IMAGE (branch `community`).** `send_to_user`
      joins users and requires `consent_status = 'granted'`, so a device token stored
      before the register-side gate never rings a pending child's phone. No migration:
      rows stay, they are simply never selected. **Verify:** `SELECT COUNT(*) FROM
      device_tokens d JOIN users u ON u.id = d.user_id WHERE u.consent_status <> 'granted'
      AND d.enabled = 1` — any such row is now inert.
- [ ] **`/username-available` is braked per source (120/h) — IMAGE (branch `community`).**
      Anonymous callers share an address budget; a signed-in caller (the profile
      editor's live check) spends its own account's, so a class renaming handles behind
      one school NAT is not locked out. The live check keeps working; a walk of the
      handle space 429s. **Verify:** 125 anonymous `GET
      /v1/community/username-available?username=x…` from one address → the tail
      answers 429, and the same request with a bearer token from that address → 200.
- [ ] **Account erase ends every session first — IMAGE (branch `community`).** `DELETE
      /community/me` deletes and commits the account's sessions before the side-store
      erase, so an analytics flush landing mid-erase is anonymous rather than
      re-attributed to the deleted id. **Verify:** after a deletion, the same bearer
      token on `GET /v1/community/me` → 401.
- [ ] **Content filter on handles, instrument and piece titles; reports notify once —
      IMAGE (branch `community`).** /register, /oauth/firebase and /username run the
      handle through the blocklist; PATCH /me filters `instrument`; posts filter
      `piece_title` and bound greens/yellows/reds (422, not 500); a replayed report no
      longer re-rings the teacher; the mail-failure log masks the address.
      **Verify:** `PATCH /v1/community/me {"instrument": "shit"}` → 400.
- [ ] **Brakes refund on a 429 and resend is keyed per source — IMAGE (branch `community`).**
      login / verify-email / class-join reserve all their keys or none (a capped pupil no
      longer drains the school NAT's budget); /resend-verification is per (account, IP)
      with a 60/h account backstop; the community limiter's sweep expires each key
      against its own window. **Verify:** 9 wrong class codes from one account, then a
      correct code from another account on the same IP → 200.
- [ ] **Practice days on the viewer's clock — IMAGE (branch `community`).** The boards
      accept a local Monday one day ahead of UTC (east-of-UTC Monday mornings summed
      last week), `/me/practice-minutes` skips keys that are not calendar days or lie
      beyond UTC+1 day, every sum of the table stops at that ceiling (both windows of
      the global board, the class board, profile hours, the sync read-back and the
      roster), and the roster takes `?today=`. **Verify:** `PUT
      /v1/community/me/practice-minutes` with `{"minutes": {"2099-12-31": 60}}` leaves
      `total_minutes` unchanged, and `SELECT COUNT(*) FROM practice_minutes WHERE day >
      to_char(now() + interval '1 day', 'YYYY-MM-DD')` rows no longer show in
      `GET /v1/community/me` `total_minutes`.
- [ ] **Profile visibility follows consent and blocks — IMAGE (branch `community`).**
      `GET /community/users/{u}` (and repertoire, follow lists, unfollow, block) 404s a
      pending under-13 to anyone outside their classes, and a blocker to whom they
      blocked; search, the global board, the comment thread and the studio wall drop
      the other side of a block; the studio doors (`POST /studios/{u}/join|heartbeat|
      comments`) answer the same 404 for a hidden owner, `/leave` is always `{ok:true}`,
      and `/studios/live` lists only consented owners. **Verify:** signed in as a
      stranger, `GET /v1/community/users/<pending child>` → 404 `no user '…'`, and
      `POST /v1/community/studios/<pending child>/join` → the same body.
- [ ] **`users.first_login_at` — MIGRATION `0016_users_first_login_at.sql` + IMAGE (branch `community`).**
      /login stamps the account's first sign-in once; /register refuses to reclaim an
      unverified username while the stamp is set, so Sign out no longer makes a used
      account reclaimable. The migration also backfills the stamp onto every existing
      row that owns or joined a class, posted, mirrored practice, holds a repertoire
      entry, a studio, a push token, a follow, a run or a session — the accounts that
      signed out before the stamp existed. Run `migrate up` (`python -m app.migrate up`) on the
      community DB before or with the roll. **Verify:** `python -m app.migrate status`
      lists 0016 as `[x]`; `SELECT COUNT(*) FROM users u WHERE first_login_at IS NULL
      AND EXISTS (SELECT 1 FROM classrooms c WHERE c.owner_id = u.id)` → 0; and
      `GET /v1/health` reports a `sha` at or after this commit.
      account reclaimable. **Verify:** `python -m app.migrate status` lists 0016 as
      `[x]`, and `GET /v1/health` reports a `sha` at or after this commit.
- [x] **The cap-sync recipes in source comments run the two post-sync patches — NO
      DEPLOY NEEDED.** Docs/tooling: `capacitor.config.ts`'s header and the Google
      sign-in setup steps still said a bare `npx cap sync`, which drops the alternate
      icon and the translated permission prompts and builds anyway; the docs test now
      reads source-comment recipes as well as Markdown, and the recipe files it reads
      (the ios-run skill, GOOGLE_SIGNIN.md, deploy-device.sh) route a PR to the server
      job. **Verify:** nothing to run.
- [x] **The npm advisory gate says when npm wrote no report, and keeps npm's own line —
      NO DEPLOY NEEDED.** CI plumbing, the npm half of the pip change below: `audit.sh`
      sent npm's stderr to /dev/null and `npm_audit_gate.py` opened the report with a
      bare `json.load`, so a registry outage was a traceback with the reason discarded.
      **Verify:** nothing to run.
- [x] **The pip advisory gate names the dependency it could not audit — NO DEPLOY
      NEEDED.** CI plumbing: `--strict` made pip-audit exit before writing its report
      and the script hid its stderr, so a skipped package or an OSV outage reached the
      log as "no readable report" and nothing else. pip-audit now runs without
      `--strict`, its stderr stays in the job log, and `pip_audit_gate.py` fails on the
      skip by name. **Verify:** nothing to run.
- [x] **`deploy.sh` survives a `/v1/health` that cannot be reached — TOOLING, no image,
      stack or migration (branch `infra`).** The live-sha capture ran under `set -eo
      pipefail` with nothing catching a curl timeout, so a task that held `/v1/health`
      past 8 s exited the script silently — after `docker push :latest` on a deploy, and
      after `:latest` was re-pointed on a `--rollback`, the wedged-task case the rollback
      is for. It now logs `live before this roll: sha unknown` and rolls. **Verify:**
      `bash -n apps/server/deploy.sh`; the next `./deploy.sh` output.
- [x] **DEPLOY.md's environment tables name every variable the server reads, with the
      defaults the code has — NO DEPLOY NEEDED.** Prose: the SMTP relay (without which a
      classic sign-up never completes), the Lessons and feed cost gates, `ANTHROPIC_API_KEY`
      and `TENTACLE_ANALYZE_WORKERS` were absent from the must-decide table; the sign-in
      and sign-up brakes and `TENTACLE_PITCH_ENGINE` carried defaults the code does not
      have. `tests/test_docs.py` now derives the names and literal defaults from `app/`.
      **Verify:** nothing to run.
- [x] **Advisory ignores carry an `until` date and pip gets stale detection — NO DEPLOY
      NEEDED.** CI plumbing: `infra/ci/audit-ignore.json` entries are `{reason, until}`
      and the gate fails once the date has passed; pip-audit now runs without
      `--ignore-vuln` and `infra/ci/pip_audit_gate.py` applies the list, so an id left
      behind after a bump is reported the way the npm side already did; an ignored npm
      advisory that grows a fix is warned about. Both maps are empty, so nothing moves
      today. **Verify:** nothing to run.
- [x] **Runner doc inventories all seven CI jobs and records the fork-PR setting — NO
      DEPLOY NEEDED.** Prose: `image` and `advisories` were missing from the job list
      and from the GitHub-hosted revert recipe; the private-repo fork-PR control is
      named correctly and its value recorded as read on 2026-09-14; and the doc now says
      the `ci` check is advisory on the Free plan. `tests/test_docs.py` derives the
      inventory from `ci.yml`. **Verify:** nothing to run.
- [ ] **IMAGE: the Dockerfile installs the lock with `--no-deps` and runs `pip check`;
      regenerate the lock with Docker first (branch `infra`).** The committed
      `requirements.lock.txt` was resolved in a macOS venv (its header says so) and
      has never been installed on Linux — the image job that would prove it is held
      until colima. The install used to let pip quietly fill any Linux-only gap with
      an unpinned resolve; now a gap is a named `pip check` failure that stops the
      build before anything is pushed. On a machine with Docker, before the next
      `./deploy.sh`: `cd apps/server && ./scripts/lock_requirements.sh` (the docker
      branch — the header will read `python:3.11-slim linux/arm64`), commit the lock
      if it moved. The provenance line now hashes the pins only, so a comment edit to
      requirements.txt no longer demands a re-resolve; Dependabot pip PRs must have the
      script run on them before merge. **Verify:** `head -3 apps/server/requirements.lock.txt`
      names linux/arm64; the deploy's `docker build` log shows `No broken requirements found`.
- [ ] **STACK `tentacle-ecs`: the api health check's `StartPeriod` is 240 s, not 30
      (branch `infra`).** Rides on the 2026-09-07 ecs update below — same template,
      one more field. uvicorn opens no port until the lifespan has run two synchronous
      job reconciles, each of which can wait out the 90 s pool timeout on a paused or
      unreachable Aurora, so at 30 s the check killed a task that was about to serve,
      and the circuit breaker would have rolled back every deploy and Spot replacement
      with nothing in the app log saying why. **Verify:** `aws ecs describe-task-definition
      --task-definition tentacle-api --query 'taskDefinition.containerDefinitions[0].healthCheck.startPeriod'`
      → `240`.
- [x] **`db_pg._translate`'s comment states the invariant the code relies on — NO
      DEPLOY NEEDED.** Comment only: it used to claim no literal `%` reaches the
      translator, which invited dropping the `%%` doubling; the student store's
      diagnostic-probe LIKE is exactly that literal. `tests/test_db_pg_translate.py`
      pins it. **Verify:** nothing to run.
- [x] **Queue entry for 0014 says to run it — NO DEPLOY NEEDED.** The provider-ledger
      entry below no longer says "no migration to apply"; `tests/test_docs.py` holds
      every MIGRATION-headed bullet to that. **Verify:** nothing to run.
- [x] **`esbuild` is a declared devDependency of the app — NO DEPLOY NEEDED.** Client
      tooling: the benches bundled with a transitive of Vite; `tests/test_ci_workflow.py`
      now holds every bare import under `eval/` and `scripts/` to a package.json.
      **Verify:** nothing to run.
- [x] **`run.sh`'s Aurora guard checks all five store variables; the docs stop saying
      "three stores" — NO DEPLOY NEEDED.** Dev tooling and prose: the refuse-to-bind
      check only looked at `DATABASE_URL` and the first three overrides, so a `.env`
      that reached production only through `TENTACLE_LESSONS_DB` or
      `TENTACLE_LIBRARY_USER_DB` bound the network unchallenged. DEPLOY.md, the
      Dockerfile and `.env.example` now list all five. **Verify:** nothing to run.
- [x] **README prerequisites name Node 22 and a local PostgreSQL — NO DEPLOY NEEDED.**
      Prose plus its guard test in `tests/test_docs.py`. **Verify:** nothing to run.
- [x] **Node floor `>=22.12` in package.json; the advisories job stops naming the node@20
      keg — NO DEPLOY NEEDED.** Client tooling and CI plumbing only: vitest 5 and the
      Capacitor CLI declare Node 22 floors, so the promised floor now matches, and the
      advisory gate takes npm from the runner's PATH like the client job. The client
      job's Node 20 tolerance is unchanged. **Verify:** nothing to run.
- [x] **CI's image tag and npm-audit report are per run — NO DEPLOY NEEDED.** Plumbing
      for the shared runner host: the image job tags `tentacle-api:ci-<run>` (removed
      afterwards) instead of one mutable name on the shared daemon, and `audit.sh`
      writes its report with `mktemp` under `$RUNNER_TEMP` instead of a fixed name in
      the one `$TMPDIR` every runner shares. **Verify:** nothing to run.
- [x] **One script builds every CI venv (`infra/ci/venv.sh`) — NO DEPLOY NEEDED.** CI
      plumbing: the server venv's lock, readiness marker and weekly key now also cover
      the cfn-lint and pip-audit venvs, and a build lock is stale when its builder
      stops heartbeating rather than at 40 minutes of age (inside the 60 a slow
      rebuild is allowed). The old un-keyed `cfn-lint-*`/`pip-audit-*` directories are
      swept once they are 8 days old. **Verify:** nothing to run.
- [x] **The pitch bench runs unconditionally in the client job — NO DEPLOY NEEDED.** CI
      plumbing: the `-f` guard that skipped the bench on branches cut before it landed
      had nothing left to guard and would have turned a deleted or moved bench into a
      green job. **Verify:** nothing to run.
- [x] **`deploy.sh` ends with one database-backed request — TOOLING, no image, stack or
      migration (branch `infra`).** The sha match proved the roll took, not that the
      build works: `/v1/health` is DB-free, so a task with a stale DSN reported the new
      sha and the deploy said done while every database route 500'd. After the sha
      match the script now POSTs a bogus login (`/v1/community/login`) and fails the
      deploy on anything but a 2xx/3xx/4xx, naming the rollback command. Costs one
      Aurora wake per deploy. **Verify:** the next `./deploy.sh` logs `the task
      reaches Postgres`.
- [x] **`./deploy.sh --rollback <sha>` — TOOLING, no image, stack or migration (branch
      `infra`).** The sha tag every deploy pushes finally has a consumer: the rollback
      re-points `:latest` at that sha's manifest in ECR and rolls the service, and the
      failure text of a roll that did not take now prints that exact command with the
      sha that was live. `ecs.yaml` only gains a comment. **Verify:** `bash -n
      apps/server/deploy.sh`; the section is DEPLOY.md → "Rolling back".
- [x] **Cut-over runbook: the app password no longer goes into SQL text, step 2 is
      re-runnable, and step 4 names the parameters the stack has never had — NO DEPLOY
      NEEDED, but read it before doing the cut-over.** `CREATE ROLE … PASSWORD '$APP_PW'`
      errored on a second run and Postgres logs an erroring statement in full into the
      CloudWatch export; the role is now created guarded and given a SCRAM verifier.
      The block is run from the repo root, and step 4 passes `DbStackName` and
      `AnalyticsDbSecurityGroupId` as the 2026-09-07 ecs entry below already requires.
      **Verify:** nothing to run.
- [x] **`app.migrate` runs its DDL as `tentacle_app` once that role exists — NO DEPLOY
      NEEDED, but it changes the cut-over's ordering rule.** A migration run as the
      master after the restricted-role cut-over used to leave a master-owned table the
      app could query but not index (its boot `CREATE INDEX IF NOT EXISTS` is
      owner-checked), and 0015's recreated `event_firsts` a view it could not REFRESH.
      The runner now `SET ROLE`s to the app role when it exists, so 0014/0015 and the
      cut-over may land in either order — provided `migrate up` is run from a checkout
      at or past this commit, not by pasting the SQL into psql. **Verify:** after any
      post-cut-over `migrate up`, `psql "$MASTER_DSN" -Atc "select relname,
      pg_get_userbyid(relowner) from pg_class where relname in ('event_firsts',
      'provider_objects')"` shows `tentacle_app` for both.
- [x] **DEPLOY.md no longer says the moderation token, the Firebase service account or
      the APNs key are wired from SSM — NO DEPLOY NEEDED, but it changes what you do
      when you set one.** None of the three has a `Secrets:` entry in `ecs.yaml`; the
      runbook now says so and spells out the wiring (Secrets entry + ARN in
      `read-tentacle-secrets` + stack update + roll). Writing the parameter alone still
      changes nothing. **Verify:** `grep -c 'Name: TENTACLE_MODERATION_TOKEN'
      infra/aws/ecs.yaml` is 0 until someone wires it.
- [x] **Credential ignore rules cover `.env.production`, the GCP-console key name,
      `credentials.json` and `.envrc` — NO DEPLOY NEEDED, but `.dockerignore` moves.**
      The root `.gitignore`'s `!.env.production` was unanchored and re-admitted
      `apps/server/.env.production`; it is now `!/apps/app/.env.production` only, and
      the same new shapes are in `apps/server/.dockerignore` so the next image cannot
      bake one either. Nothing in the running code. **Verify:** `git check-ignore -v
      apps/server/.env.production` names `.gitignore:30`.
- [x] **Change filter routes the files the server suite reads to the server job — NO
      DEPLOY NEEDED.** CI plumbing only: `.github/workflows/ci.yml` now consults
      `infra/ci/server-suite-reads` (runbooks, `.gitignore`, `dependabot.yml`, the npm
      lockfile the licence gate reads, `infra/ci/`) so a PR that changes only one of
      them runs the tests that assert on it instead of merging green and failing the
      next server PR. Tests in `apps/server/tests/test_ci_workflow.py`; nothing in the
      API image. **Verify:** nothing to run.
- [ ] **deploy.sh refuses a non-canonical or unreachable origin, and names the sha it
      replaces — TOOLING, no image, stack or migration (branch `infra`).** The ancestry
      check used to skip itself when `origin/main` did not resolve, which is how an
      off-GitHub commit reached production; a failed fetch, a fork named origin, or an
      unresolvable `origin/main` is now FATAL (`TENTACLE_DEPLOY_ANY_COMMIT=1` downgrades
      it), and the sha live before the roll is printed before `update-service` and in the
      failure text. **Verify:** `cd apps/server && git remote get-url origin` prints the
      canonical repo, and the next `./deploy.sh` logs `live before this roll: sha …`.
- [ ] **Summariser legs bounded and fallback-safe — IMAGE (branch `studio`).** The Gemini
      client now carries a 600 s HTTP timeout (google-genai's default is none, so a
      stalled request pinned a worker thread and a concurrency slot until restart); the
      Claude leg streams its reply (the pinned SDK refuses a non-streaming create() past
      ~21k max_tokens, i.e. any lesson over ~40 min, so that leg was dead as primary or
      fallback); a JSON answer that is not an object now fails the attempt so the other
      provider is tried. Rides the next image roll. **Verify:** one lesson over 40 min
      with `ANTHROPIC_API_KEY` set as the only summariser reaches `done`; the task log
      never carries `Streaming is required`.
- [ ] **Provider sweep takes only orphans, off the request thread — MIGRATION
      `0017_provider_objects_backoff.sql` + IMAGE (branch `studio`).** The ledger sweep
      that runs on every `POST /lessons/process` used to DELETE every `provider_objects`
      row, a lesson still mid-poll included, and ran inline on the request thread; it now
      takes only rows older than a live transcription can be (~14 min), at most 25 a
      sweep, on a daemon thread, and a refused DELETE backs off (10 min doubling to a
      day) via two new columns. `lessons/db.init_db` adds the columns on boot too, so run
      `0017` on the lessons DB (today: the shared `tentacle` DB) before or with the roll
      so `migrate status` stays truthful. **Verify:** `migrate status` lists `0017`;
      `SELECT attempts, next_try_at FROM provider_objects LIMIT 1` on the lessons DB
      answers (no "column does not exist"); two lessons submitted within a minute of each
      other both reach `done`.
- [x] **Bow-harness README states the Node >= 22.18 floor — NO DEPLOY NEEDED (branch `tuner`).**
      `recording_protocol/bow/README.md` is `.dockerignore`d and never in the image; it now says
      both bow harnesses import the app's TypeScript and so need Node 22.18. **Verify:** nothing to run.
- [ ] **Library hardening — IMAGE (branch `library`).** One difficulty parse at a time on
      `/library/import` plus a per-account import budget and the missing quota lock; scans
      streamed on GET, a 180 s read deadline and a per-account share of the PUT slots;
      the three library DELETEs back on `current_user`; `/search` page ceiling; budget on
      `GET /library/{source}/{id}` and `/work-movements`; `/notes` on an import memoised
      by content hash. Env knobs (all optional): `TENTACLE_IMPORT_SCORE_WORKERS`,
      `TENTACLE_IMPORT_SCORE_WAIT_S`, `TENTACLE_IMPORT_BURST_PER_MIN`,
      `TENTACLE_IMPORT_MAX_PER_HOUR`, `TENTACLE_SCAN_READ_S`,
      `TENTACLE_MAX_SCAN_CONCURRENT_PER_ACCOUNT`, `TENTACLE_IMPORT_TIMELINE_MEMO`. Also
      `PUT /library/marks/doc` now stores `GREATEST(stored + 1, sent)` as the revision and
      the client guards on the revision the response carries (no migration: same column).
      `/library/scans/{id}` now also admits a duplicate's `<hash>-copyN` id.
      **Verify:** `curl -sI -H 'Accept-Encoding: gzip' -H "Authorization: Bearer $T"
      $API/v1/library/scans/<id>` shows `content-length` and NO `content-encoding`;
      `curl -s "$API/v1/library/search?q=bach&page=100000000000000000000"` is a 422, not a 500.
- [ ] **Funnel survives a view it does not own — IMAGE (branch `analytics`).** `REFRESH
      MATERIALIZED VIEW` refused for want of ownership (42501) now logs the repair (re-run
      `ops/app_role.sql`) and answers from the snapshot instead of 500ing;
      `analytics_db.erase_user` is the erase path, and its recompute of `event_firsts`
      is committed on the index-less (pre-0012) fallback too, not rolled back with the
      connection. **Verify:** after the roll, `GET /v1/analytics/funnels/onboarding`
      (owner token) is 200 and the task log has no `must be owner of materialized view`
      line; while 0012 is still unapplied, delete a test account and `psql "$MASTER_DSN"
      -Atc "select count(*) from event_firsts where actor='u:<id>'"` → 0.
- [ ] **Student-model hardening (branch `student-model`) — IMAGE.** Goal/event/note bodies capped (16 KB, 1000 rows per account, ingress ceilings), session `source` bounded, rebuild braked and serialised with ingest (and the recommendation status refresh with both), a rebuild keeps session fields this build does not declare, rebuild errors no longer echo the exception, and the streak, the behaviour hypotheses and the one-a-day progress snapshot all count the device's `local_day` (new optional session field; the app sends it, stats gain `last_session_day`, snapshots gain `day`). No migration. **Verify:** `curl -s -X POST $API/v1/student/goals -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"title":"t","target":{"p":"'$(head -c 20000 /dev/zero | tr '\0' x)'"}}'` answers 422 "too large" (was 201).
- [ ] **Account erasure clears the funnel snapshot — IMAGE (branch `community`).** `DELETE
      /community/me` now refreshes `event_firsts` after deleting the account's events, so
      its `u:<id>` first-seen rows go with them. **Verify:** delete a test account, then
      `psql "$MASTER_DSN" -Atc "select count(*) from event_firsts where actor='u:<id>'"` →
      0.
- [x] **Feed-gate note — NO DEPLOY NEEDED, but it does touch a shipped file (branch
      `community`).** A comment on `FEED_ENABLED` in `app/community/posts.py` recording
      that the client sends no Idempotency-Key and must before the feed turns on (audit
      b1#10, parked). No code changes. **Verify:** nothing to run.
- [ ] **cloudflared 2026.8.3 → 2026.9.1 — STACK `tentacle-ecs` (branch `infra`).** Dependabot's
      #1026 moved the pin file; `ecs.yaml`'s `CloudflaredImage` default follows it here.
      The usual stack update; the sidecar restarts on the new tag. **Verify:**
      `aws ecs describe-task-definition --task-definition tentacle-api --query
      'taskDefinition.containerDefinitions[?name==`cloudflared`].image'` shows `2026.9.1`
      and `GET /v1/health` answers through the tunnel.
- [ ] **fastapi 0.115.14 → 0.141.1, uvicorn 0.34.3 → 0.52.4 (Dependabot #988) — IMAGE.**
      The grouped python bump of 2026-09-08 (`6d2af84c`; pydantic, psycopg and pytest
      moved a patch each alongside). Pinned in `apps/server/requirements.txt`, so it
      reaches production on the next `./deploy.sh` only — no stack, no migration. Both
      are 0.x "minors" that behave like majors: FastAPI 0.141 makes `include_router`
      lazy (which is why `#993`'s consent-gate walk had to be rewritten — the image
      carries both, so nothing to sequence) and uvicorn crossed 18 minor releases. CI ran
      the full server suite against them green. **Verify:** after the roll,
      `curl -s https://api.jointentacle.com/v1/health` returns 200 with a `sha` at or past
      `6d2af84c`; then one authenticated call (`GET /v1/community/me` with a real token)
      and one `/v1/lessons/*` call, because those are the routes that live behind the
      lazily included routers.
- [ ] **google-auth 2.57.1 → 2.58.0, boto3 1.43.89 → 1.43.91 (Dependabot #1040) — IMAGE.**
      The python group of 2026-09-13 (`9f902a7a`), re-formed after scipy and
      pydantic-core were floored in `dependabot.yml` (#1036, #1039). Two pinned bumps in
      `apps/server/requirements.txt` with the lock moved alongside, so it rides the next
      `./deploy.sh` — no stack, no migration. google-auth verifies Google Sign-In ID
      tokens (`/community/oauth/google`; lazily imported, only when Google sign-in is
      configured — `google-genai` merely sets its floor); boto3 is the S3 client for
      imported PDF scans, lazily imported and only exercised when `TENTACLE_SCAN_BUCKET`
      is set. CI ran the full server suite green. **Verify:** after the roll, `curl -s
      https://api.jointentacle.com/v1/health` returns 200 with a `sha` at or past
      `9f902a7a`; then one Google sign-in, and — if `TENTACLE_SCAN_BUCKET` is set — one
      scanned-PDF import landing in the bucket.
- [ ] **boto3 1.43.91 → 1.43.93, google-genai 2.22.0 → 2.23.0, anthropic 1.4.0 → 1.5.0
      (Dependabot #1044, carried on `infra`) — IMAGE.** The python group of 2026-09-15
      went red on contourpy 1.4.0 (Requires-Python >=3.12 — a lock-only transitive via
      music21 → matplotlib), so contourpy is floored in `dependabot.yml` and the three
      good members land in `e42b8957` instead. Three pinned bumps in
      `apps/server/requirements.txt` with the lock regenerated alongside — this time by
      the **docker** branch of `scripts/lock_requirements.sh`, so the lock header now
      reads `python:3.11-slim linux/arm64` (the "regenerate the lock with Docker" entry
      above is satisfied on the lock side; its `pip check` half is still yours to see in
      the build log). Eight transitives moved a patch/minor with it (botocore, httpx2,
      httpcore2, idna, jiter, platformdirs, threadpoolctl, urllib3). google-genai and
      anthropic are the two `/lessons/process` summarisers, each self-disabling without
      its key; boto3 is the lazily imported S3 client for scans. Rides the next
      `./deploy.sh` — no stack, no migration. CI ran the full server suite green.
      **Verify:** after the roll, `curl -s https://api.jointentacle.com/v1/health`
      returns 200 with a `sha` at or past `e42b8957`; the `docker build` log shows
      `No broken requirements found`; then — if `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`
      is set — one `/v1/lessons/process` run returning a summary.
- [ ] **Catalog count cache keyed on the file — IMAGE, no behaviour change in prod
      (branch `library`).** `catalog._cached_count` keyed on `id(conn)`, which CPython
      recycles; with one catalog file production could not be bitten, tests were. Rides the
      next image roll. **Verify:** nothing to run — `GET /v1/library/search?q=` totals are
      unchanged.
- [ ] **Student-model recompute is timed and logged — IMAGE (branch `student-model`).**
      Every ingest's whole-log behaviour recompute logs `student behavior recompute:
      user=… sessions=N history=M …ms` at INFO, and at WARNING with "time to make this
      incremental" past 2 s. No behaviour change; it is the tripwire Ken chose over
      bounding the recompute (b3#59). **Verify:** after a POST /v1/student/sessions the
      task log carries that line; a WARNING on any real account is the signal to act.
- [ ] **Onboarding funnel measures activation — MIGRATION `0015_event_firsts_activation.sql`
      + IMAGE (branch `analytics`).** `event_firsts` no longer stitches anonymous sessions
      to the account that later signed in (the client re-mints the session id on every
      account switch, so the stitch matched nothing and the funnel never left stage 1);
      the view is signed-in events only and the funnel is signup → onboarding_completed →
      practice_completed. `0015` drops and recreates the view (derived data, nothing
      lost) and puts the unique index back; run it on the database TENTACLE_ANALYTICS_DB
      points at (today: the shared `tentacle` DB). **Verify:** `migrate status` lists
      `0015`; `GET /v1/analytics/funnels/onboarding` (owner token) returns three stages
      starting with `signup`.
- [ ] **Audit rulings 2026-09-12, infra half (branch `infra`).** Four things, in the order
      that costs least if one goes wrong:
      - **IMAGE:** the Dockerfile now installs `requirements.lock.txt` — the full
        transitive set, resolved under Python 3.11 — instead of the direct pins, so the
        image and CI's venv install the same 89 packages. Same direct versions as today;
        the only behavioural change is that sub-dependencies stop floating. **Verify:**
        `GET /v1/health` after the roll; `docker run --rm --entrypoint pip <image> freeze
        | diff - apps/server/requirements.lock.txt` is empty apart from pip/setuptools.
      - **STACK `tentacle-ecs`, no-op update:** `TENTACLE_ANALYZE_WORKERS=2` is now set
        explicitly (it was left to the cgroup read, untested on Fargate), and a new
        `DatabaseUrlParameter` names which SSM parameter carries the API's DSN —
        defaulting to today's `/tentacle/database-url`, so this update changes nothing
        yet. `/tentacle/app-database-url` is pre-authorised in the execution role.
        **Verify:** `aws ecs describe-task-definition --task-definition tentacle-api
        --query 'taskDefinition.containerDefinitions[0].environment'` lists
        `TENTACLE_ANALYZE_WORKERS`.
      - **CUT-OVER to the restricted DB role — a runbook, your hands:** DEPLOY.md →
        "Restricted database role". Creates `tentacle_app` (owns the app's tables in
        `tentacle`, nothing else — `ops/app_role.sql`, dry-run against a local Postgres),
        stores its DSN at `/tentacle/app-database-url`, flips `DatabaseUrlParameter`.
        Rollback is the same flip back. **Verify:** in the runbook, step 5.
      - **CATALOG to S3 — once, your hands:** `cd apps/server && ./scripts/publish_catalog.sh`
        from the machine that has `_library/library_curated.db`. From then on
        `deploy.sh` fetches it (`s3://jointentacle-scores/catalog/library_curated.db`)
        when there is no local copy, so a deploy from any machine no longer dead-ends.
        **Verify:** `aws s3 ls s3://jointentacle-scores/catalog/` shows the file, and a
        deploy from a clone without `_library/` prints "fetching the published one".
      Also on this branch, no deploy: cloudflared's pin is now watched by Dependabot
      through `infra/aws/pins/cloudflared.Dockerfile` (a bump PR goes red until
      `ecs.yaml` follows); CI gained an advisories job (npm high/critical, pip any) —
      `npm audit fix` moved 79 transitive lines in `package-lock.json` to clear three
      highs; and the fork-PR setting is a click for Ken (docs/self-hosted-runner.md).
- [ ] **Octave / unison double stops graded as one event — IMAGE (branch `karaoke`).**
      A chord voice with no partials of its own (an octave, unison or twelfth sitting
      under the lower stop's partial) used to abstain and grade "missing" with a phantom
      neighbour named; it now takes the coincident partial as its reading, flagged
      `assumed: true` in `chord_notes`, so an in-tune lower voice makes the pair green.
      Client (same PR) prints "with the lower note" for it. Deep reports on takes with
      octave double stops will grade higher than before, on purpose. **Verify:** POST a
      take with an in-tune octave double stop to `/v1/analyze` — the upper voice's
      `chord_notes[1].grade` is `green` and `assumed` is `true`; a 40-cent-sharp one is
      still `yellow`/`red` with `assumed` false.
- [ ] **Library writes gated on consent — IMAGE (branch `library`).** `POST /library/import`,
      `PUT`/`DELETE /library/marks/doc`, `PUT /library/shelf`, `PUT`/`DELETE
      /library/scans/{id}` and `DELETE /library/imports/{id}` now depend on
      `classroom_user`: an under-13 with neither a parent's nor a school's consent gets
      the same `403` + `X-Consent-Required` the community writes send. Reads unchanged.
      Client side (same PR) records the refusal and shows one line in the Library instead
      of retrying silently. **Verify:** with a pending under-13's token,
      `curl -X PUT $API/v1/library/shelf -H "Authorization: Bearer …" -d '{"doc":"{}","rev":1}'`
      → `403` with `X-Consent-Required: parental_consent_required`; the same call with a
      class-admitted student's token → `200`.
- [ ] **Lesson audio: the provider ledger — MIGRATION `0014_provider_objects.sql` + IMAGE (branch `studio`).** Every URL Gladia
      hands back (the upload, the transcription) is written to a new `provider_objects`
      table in the lessons DB before it is used and struck only when its DELETE is
      confirmed; `reclaim_orphans()` at boot and every `jobs.create()` sweep whatever is
      left. Closes the one gap in "deleted after processing": a Spot reclaim mid-poll
      used to leave a copy nothing could ever name. Run `migrate up`: 0014 is IF NOT
      EXISTS and matches what `lessons/db.init_db` builds on first connect, so boot
      alone would produce the table — but boot swallows a failure into a per-request
      retry, and a skipped 0014 leaves `migrate status` listing it pending forever, the
      exact "stamp reads green for DDL that never ran" trap the runner refuses to paper
      over. **Verify:** after
      the roll, `SELECT count(*) FROM provider_objects` on the lessons DB exists and is
      0 (or drains to 0 on the next lesson); a `retracted N recording/transcript
      object(s)` warning in the task log on first boot is the sweep finding leftovers
      from before this shipped.
- [x] **CI pool timeout bounded for tests — NO DEPLOY NEEDED, but it does touch a shipped
      file.** `db_pg.POOL_TIMEOUT` now reads its 90s default from a named
      `POOL_TIMEOUT_DEFAULT` instead of the `"90"` literal. Production behaviour is
      byte-for-byte identical (`float("90") == float(90.0)`, and the env var still wins);
      the constant exists only so the Aurora-resume guard can assert what production
      ships rather than what the suite overrides. The actual change is in
      `tests/conftest.py`. **Verify:** nothing to run — but if you are rolling the image
      anyway, `GET /v1/health` is unaffected.

- [x] **CI venv cache made concurrency-safe (#983) — NO DEPLOY NEEDED.** Listed only
      because it lands under `apps/server/`, so it appears in the
      `git log … -- apps/server` check above and would otherwise read as an
      un-triaged pending item. The change is `.github/workflows/ci.yml`,
      `infra/runner/setup.sh` and `apps/server/tests/test_ci_workflow.py` — build
      plumbing for the host's three self-hosted runners, nothing in the API image.
      **Verify:** nothing to run.

- [ ] **cryptography 49.0.0 → 50.0.1 (Dependabot #978).** A one-line pinned bump in
      `apps/server/requirements.txt`, so it reaches production only when the image is
      rebuilt — it rides the next `./deploy.sh` with no stack or migration work of its
      own. Worth a glance rather than a blind roll: this is the library that signs the
      **ES256 APNs provider token** from the .p8 key (see the requirements header), so
      if a major bump were going to bite anywhere it is push delivery, not the API
      surface. The sibling Dependabot PRs in the same batch need nothing here — #980
      is client-only and #976 is CI-only. **Verify:** after the roll,
      `curl -s https://api.jointentacle.com/v1/health` returns 200 and reports a `sha`
      at or past the merge commit; then send one push (or watch the first real one) to
      confirm the token still signs — a broken signer fails closed, and
      `is_configured()` staying True would hide it.

- [ ] **anthropic 0.109.2 → 1.4.0 (Dependabot #990).** Another pinned bump in
      `apps/server/requirements.txt`, so it too only reaches production on the next
      `./deploy.sh` — no stack or migration work. It is a **major** (0.x → 1.x), but CI
      ran the full server suite against it green, and the only consumer is
      `app/lessons/summarize.py`, which is the optional Claude path for lesson
      summaries and self-disables without `ANTHROPIC_API_KEY`. So the blast radius is
      lesson summarisation, not the API. **Verify:** after the roll, run one lesson
      through transcribe → summarize and confirm a summary comes back; if the key is
      unset in this environment there is nothing to check, because the path is off.

- [ ] **Consent, ffmpeg and grading floors: CI coverage only** (branch `infra`,
      2026-09-07) — **nothing to deploy.** No stack, no migration, no image: the
      change is four test files, `.github/workflows/ci.yml`, `infra/runner/setup.sh`
      and the eval harness `apps/server/scripts/eval_real_takes.py` (`scripts/` is in
      `.dockerignore`, so it is not in the image at all). Nothing under
      `apps/server/app/` moved, so no request the API serves behaves differently.
      **One action, and it is on the CI runner Mac, not in AWS:** the server job now
      *fails* when `ffmpeg`/`ffprobe` are missing (the decoder-guard tests used to skip
      themselves silently without them). `infra/runner/setup.sh` installs the formula,
      so **a runner provisioned before this needs `brew install ffmpeg`, or a re-run of
      that script, or every server PR is red** — and the fix is a person at that host,
      since CLAUDE.md rules out `--admin` merges. That Mac has ffmpeg 8.0 today; this
      bites at the next rebuild or the move to a dedicated account.
      *Verify:* nothing on the live API changes; `GET /v1/health` sha may stay where it
      is. On the runner: `ffmpeg -version | head -1` prints a version.
- [ ] **Audit 2026-09-07: the deploy path itself (branch `infra`).** One migration,
      one image roll, three stack updates. The stack updates are independent of the
      image and none of them changes what the running task does today.
      - **MIGRATION `0013_user_fk_indexes.sql`** — indexes for the fourteen foreign
        keys that point at `users(id)`. `DELETE /me` ends in one `DELETE FROM users`
        and Postgres then enforces every referencing constraint; with no index leading
        with the referencing column that is a sequential scan per table, while the
        request holds one of six pooled connections. It also drops the partial
        `idx_device_tokens_user` (`WHERE enabled = 1`), which a constraint check cannot
        use at all, and builds a plain `idx_device_tokens_user_id` in its place — a new
        NAME on purpose, because `CREATE INDEX IF NOT EXISTS` matches on the name and
        reusing it would leave this database, the one that HAS the partial index, with
        the defect. No table rewrite, but not a metadata-only change either: each
        `CREATE INDEX` holds a SHARE lock — readers fine, **writes to that table blocked**
        — and `app/migrate.py` runs the whole file in one transaction, so all fourteen
        locks are held together until it commits. Seconds at pilot row counts; the day
        one of these tables is large, split it out and build that one `CONCURRENTLY`
        (which cannot run inside a transaction, so it cannot live in a migration file).
        The auto-init builds the same indexes and drops the same old one, so the image
        roll alone would leave the schema in the same place — running the migration is
        how `migrate status` stays truthful. **Verify:** `migrate status` lists `0013`
        as applied, and `\d+ likes` shows `idx_likes_user`.
      - **IMAGE:** the api container now runs as a non-root uid (10001) and the library
        catalog moves out of `/app` to `/srv/tentacle`, which is the only directory that
        user owns — SQLite writes the catalog's WAL sidecars beside it and the First
        Songs seed materialises MusicXML into it, and those were the only reasons the
        source tree had to be writable. `TENTACLE_LIBRARY_DB` and
        `TENTACLE_LIB_FIRSTSONGS_ROOT` are set in the image, so nothing outside it
        changes. **Verify:** after the roll, `GET /v1/library/search?q=bach` returns
        results (the catalog is readable and writable from the new uid), and the log has
        no "first songs seed failed".
      - **IMAGE:** the per-IP limiter expires each key against the window it was
        recorded with rather than the caller's, so a 60 s library burst can no longer
        sweep away a live 3600 s `/analyze` counter. **Verify:** nothing visible; it
        only matters above 10,000 concurrent limiter keys.
      - The migration runner's `stamp` subcommand now REQUIRES the files to stamp and
        refuses a bare invocation, and `migrations/README.md` + the note near the top of
        this file give the baseline-by-name recipe. Bare, it recorded every pending file
        as applied without running it, and `status` — which several *Confirm*
        lines here rely on — then read green for DDL that never ran. **Verify:** nothing
        on the server; the runner exits with usage when given no files to stamp.
      - `deploy.sh` no longer hard-fails when `_library/library_curated.db` is absent.
        That file is built from the local PDMX corpus — gigabytes of scores — and is in
        no repo, so a deployer
        without the corpus had no documented way forward at all. Now: `TENTACLE_SEED_CATALOG=/path`
        for a file you were sent, or `TENTACLE_DEPLOY_WITHOUT_LIBRARY=1` to ship with an
        empty catalog (`/library` search returns nothing until the next build carries a
        real one — nothing else is affected). It also checks the catalog holds scores;
        the old check was existence only, so an empty file produced a server whose
        library search silently returned nothing — and if the file it finds is truncated
        or otherwise unreadable, `TENTACLE_DEPLOY_WITHOUT_LIBRARY=1` gets you past that
        too, not only past a missing one. Both checks run on `./.venv/bin/python` when
        there is one: the catalog's only table is an fts5 virtual table, so a `python3`
        whose sqlite3 lacks FTS5 would fail a perfectly good file. DEPLOY.md has the
        table.
      - **STACK `tentacle-ecs`:** gains `DbStackName` and `AnalyticsDbSecurityGroupId`,
        and, when the second is set, an ingress rule opening the analytics Aurora to this
        task. **Name both new parameters on this first update even though both have
        defaults** — `aws cloudformation deploy` sends `UsePreviousValue` for every
        parameter it is not given, and a parameter the stack has never had has no
        previous value, so the change set is rejected outright:

        ```bash
        aws cloudformation deploy --template-file infra/aws/ecs.yaml \
          --stack-name tentacle-ecs --capabilities CAPABILITY_IAM \
          --parameter-overrides DbStackName=tentacle-db AnalyticsDbSecurityGroupId=''
        ```

        Analytics still rides the shared DSN, so the empty value is the right one today —
        the ingress rule is the step the repoint checklist was missing, and doing that
        repoint without it would point a SYNC dependency at an unreachable host, parking
        a thread of the shared pool per request until the 90 s pool timeout.
        `DbSecurityGroupId` also gains an `AllowedPattern` and may now be left EMPTY to
        import the id from the database stack instead (see below); passing it as you do
        today keeps working unchanged. The analytics DSN's ARN is pre-listed in the
        execution role so the repoint is one template edit. The cloudflared sidecar is
        also pinned (`cloudflare/cloudflared:2026.8.3`) instead of tracking `:latest`;
        that is the image `:latest` resolved to on 2026-08-31, so this is a new task
        definition carrying the two images the running task already has. **Verify:** `aws
        cloudformation describe-stacks --stack-name tentacle-ecs` shows both new
        parameters, and `GET /v1/health` still 200 once the service takes the revision.
      - **STACK `tentacle-db`:** exports its security-group id as
        `tentacle-db-DbSecurityGroupId`. Deploy this BEFORE any ecs deploy that leaves
        `DbSecurityGroupId` empty. The export itself is output-only — but the same
        template file also carries the `PubliclyAccessible` parameter (the
        "needs a decision first" item below), whose default is **false**, and a
        deploy with no override applies a new parameter's default. So this update is
        NOT inert: run as written it flips the instance private and takes away the desk
        `psql` that the migrations, the role cut-over and every verify probe in this
        file rely on. Decide that item first, then deploy the two together, naming the
        value either way:

        ```bash
        aws cloudformation deploy --template-file infra/aws/db.yaml --stack-name tentacle-db \
          --parameter-overrides PubliclyAccessible=true    # or false, once a bastion/SSM path exists
        ```

        If desk access is going away, run the migrations (0009–0015) and the role
        cut-over before this deploy, not after. **Verify:** `aws cloudformation
        list-exports` includes that name, and `aws rds describe-db-instances` shows the
        `PubliclyAccessible` you chose.
      - **STACK `tentacle-ecr`:** the lifecycle rule kept the last 2 images, which
        expired the commit-sha tag `deploy.sh` pushes after two further deploys —
        leaving the rollback it exists for good for about a day. Two rules now: untagged
        layers expire after a day, then `tagStatus: any` keeps the last five images
        (~14¢/month each), i.e. five deploys of rollback window. CloudFormation passes
        the policy through as an opaque string and cfn-lint does not parse it, so ECR's
        own `PutLifecyclePolicy` during this update is the first thing that validates it
        — it fails loudly and rolls back if it objects, which is why this one is worth
        watching rather than firing and forgetting. **Verify:** `aws ecr
        get-lifecycle-policy --repository-name tentacle-api` returns the two rules right
        after the update, and `describe-images` still lists the current image after the
        next two deploys.
      - **NOT deployable yet — `infra/aws/db-analytics.yaml`** (still staged, see its
        entry below) now resolves its master password from
        `/tentacle/analytics-db-password` rather than sharing `/tentacle/db-password`
        with the main cluster. `/v1/analytics/events` is the only unauthenticated write
        endpoint, so its DSN is the likelier of the two to end up somewhere it should
        not be, and one shared credential made that a master credential on the database
        of accounts, emails and rosters as well. **Create that SecureString before ever
        deploying this stack**, or it fails at resolve time. **Verify:** n/a until then.

- [ ] **Audit 2026-09-07: four server fixes + one stack change.** All ride one API
      image roll except the last, which is a stack update and changes who can reach
      the database — read that one before running it.
      - `scorefile.check_score_payload` now bounds the NOTE COUNT (60,000, env
        `TENTACLE_MAX_SCORE_NOTES`) and tightens the .mxl decompression ratio to 4x.
        Closes an unauthenticated OOM: a 139 KB upload of 410,000 `<note>` elements
        passed every byte guard and asked music21 for ~3 GB on a 2 GB task, killing
        the only API container. **Verify:** POST a .mxl of >60k notes to
        `/v1/score/notes` → `413 … too many notes`; a real score still parses.
      - `/analyze` materialises a provider whose scores are not files, so user
        imports can be graded at all (they 404'd "library score not found").
        **Verify:** import a MusicXML, then "Get full report" on a take of it → 200.
      - `/analytics/events` gets its own 1 MB ingress ceiling (env
        `TENTACLE_ANALYTICS_BODY_BYTES`). It is unauthenticated and both its own
        guards run after the body is parsed, so it rode the 100 MB global ceiling.
        **Verify:** POST >1 MB of JSON to `/v1/analytics/events` → 413; a normal
        batch still succeeds.
      - `community/db.py` + `library/userdb.py` gain the missing
        `ADD COLUMN IF NOT EXISTS` companions for `posts.bpm`, `posts.progress`,
        `posts.idempotency_key` and `user_scores.content_sha256`. On a database
        restored from before migrations 0002/0004/0008, `init_db`'s unique index
        referenced a column that was never added, and because init_db runs from
        `db_pg.connect()` that is a 500 on EVERY request. **Verify:** `migrate
        status` clean, and `GET /v1/health` 200 after the roll.
      - `GET /student/diagnostic` answers completion from the probe-tagged sessions
        in the whole log instead of the newest 50, so ordinary practice stops
        un-completing the placement probes and re-raising the onboarding banner.
        **Verify:** for an account with >50 sessions since its probes,
        `GET /v1/student/diagnostic` still reports `is_complete: true`.
      - `llm.call_llm` logs `describe_cause(e)` rather than the raw provider error,
        and the lesson error strings are redacted at the raise site — a failing
        Gemini call echoes the request URL with the key in it, and that string is
        both logged to CloudWatch and returned to the client by `Job.public()`.
        **Verify:** nothing; it is a log/response hygiene change with no API shape
        change. Rotate `GEMINI_API_KEY` if the old logs are still in retention.
      - **STACK:** `infra/aws/ecs.yaml` gains a container health check on the api
        (python hitting `/v1/health`, which is DB-free so it cannot wake Aurora), a
        deployment circuit breaker with `Rollback: true`, and a `CloudflaredImage`
        parameter. Together the first two are the only rollback this stack has: the
        task definition points at `:latest`, so a bad roll had nothing to revert to
        and nothing watching. The sidecar still defaults to `cloudflare/cloudflared:latest`
        — pin it when you have a moment to check what Cloudflare publishes; it is
        Essential, and every FARGATE_SPOT reclaim re-pulls the tag.
        **Verify:** after the stack update, `aws ecs describe-services` shows
        `deploymentCircuitBreaker.enable: true`, and the task's api container reports
        `healthStatus: HEALTHY`.
      - `deploy.sh` now pushes **two** tags — the commit sha as well as `:latest` — so
        a bad roll has something to go back to. `:latest` was the only tag ever pushed
        and the task definition pins it too, so each deploy overwrote the previous
        image at the only name that referred to it. It also polls `/v1/health` until
        the live sha is this deploy's and **exits 1** if it never becomes so: the old
        check was one curl joined with `||`, which `set -e` cannot trip, so a deploy
        that never went live printed a warning and then "done" and exited 0.
        **Verify:** after a deploy, `aws ecr list-images` shows a sha-tagged image
        beside `latest`.
      - `deploy.sh` builds with `--pull`, so a rebuild actually re-fetches the base
        image instead of freezing production's ffmpeg/libsndfile at whenever this
        machine first pulled `python:3.11-slim`. **Verify:** the build log shows the
        base image being pulled rather than resolved from cache.
      - **STACK, needs a decision first:** `infra/aws/db.yaml` and `db-analytics.yaml`
        turn `PubliclyAccessible` into a parameter that now defaults to **false**,
        and add `EnableCloudwatchLogsExports: [postgresql]`. The ECS task reaches
        both clusters through its security group, so the API is unaffected — but
        deploying this **removes direct `psql` from Ken's laptop**, which is what the
        public endpoint was for. Today the only ingress is a single residential /32
        committed in the repo, so an ISP lease renewal hands a stranger a path to the
        production database. Deploy with `PubliclyAccessible=true` if desk access
        must continue for now; otherwise reach it via a bastion or SSM port-forward.
        This is the same template as the `tentacle-db` export item above — one deploy
        does both, so the choice has to be made before that one is run.
        The log export creates its own group with **no retention** — RDS names it after
        a generated cluster id, so the template cannot declare it (the comment on
        `EnableCloudwatchLogsExports` says why). Once each stack update has run, set
        the retention by hand, per cluster:

        ```bash
        aws rds describe-db-clusters --query 'DBClusters[].DBClusterIdentifier'   # the <id>s
        aws logs put-retention-policy --log-group-name /aws/rds/cluster/<id>/postgresql --retention-in-days 90
        ```

        **Verify:** `aws rds describe-db-instances` shows `PubliclyAccessible: false`,
        the API still answers `/v1/health`, and `aws logs describe-log-groups
        --log-group-name-prefix /aws/rds/cluster/` shows `retentionInDays: 90` on both
        groups.

`git log --oneline 000fa470..origin/main -- apps/server infra/aws` is the source
of truth. Discount the commits that ship nothing which *runs* — `37579e8d` (rhythm
matrix: scripts and tests) and every edit to this file (`4ae13e65` onward) — and
**everything still unticked below is what a deploy would change.** Deliberately no
count: this list is appended to at PR time, between re-derivations, so any number
written here is stale the next time someone merges — and a reader who trusts it
ships the top of the list and leaves the rest dark. The checkboxes are the count.

- [ ] **Community: class practice board + social reads locked down** (`f7ea6ab3` +
      `5d6835fd`) — **do this one first: it is a live privacy hole, not a feature.**
      Until it rolls, production serves `GET /community/users` (search),
      `/users/{u}`, `/users/{u}/followers|following` and `/leaderboard` to anonymous
      callers, an empty query lists the newest members, and accounts still on
      `consent_status='pending'` — the under-13s — are in those listings. A
      browsable roll of children on the open web.
      **Migration `0009_classroom_leaderboard.sql`** (`classrooms.show_leaderboard`,
      default on; the auto-init adds it too), then an API image roll. New
      `GET /community/classrooms/{id}/leaderboard` ranks a class's students by this
      week's minutes (members only; the teacher's switch is `PATCH /classrooms/{id}`
      `{"show_leaderboard": false}`). The four reads above now need a bearer token;
      an empty search lists nobody; accounts not past the age gate are left off
      search and the public boards; `/me` gains a private `consent_status`.
      The client is forward-compatible — against the old image the class board just
      reads "not available yet" and everything else keeps working.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' https://api.jointentacle.com/v1/community/leaderboard`
      → **401** (today: 200, anonymous), and `migrate status` lists `0009` as applied.
- [ ] **Community: a block now holds on the write path** (`e1aa0e48`, branch
      `community`, audit 2026-09-07) — API image only; no migration, no stack.
      Blocking was enforced on reads alone, so the person you blocked could still
      comment on and like your posts and you were the only one who could neither
      see nor delete them. The comment list is also keyset-paged (it was the one
      unbounded collection read in the module), `page` gains a ceiling so a huge
      value answers 422 instead of 500, `unmark_assignment_done` checks the
      assignment belongs to the class in the path, filing a report charges the
      rate budget *before* the lookup (a 404 for a missing id was a free unlimited
      existence oracle), a refused follow no longer announces a block to the person
      it was placed against, and verification-email logs mask the address.
      *Verify:* as A, block B; as B, `POST /v1/community/posts/<A's post>/comments`
      -> **404** (today: 201). And `GET /v1/community/posts/<id>/comments?page=99999999`
      -> **422** (today: 500).
- [ ] **Student model: bound the profile, the history read and the ingest rate**
      (branch `student-model`, audit 2026-09-07) — API image only; no migration, no
      stack. PUT `/student/learning-profile` had no cap of any kind, and the row it
      writes is re-read and re-parsed by `store.get_meta` on the model-load path —
      so `/student/model`, `/skills`, `/diagnosis`, `/plan` and `/progress` all
      re-pay an oversized one for as long as it stands. (A second, small PUT does
      clear it — `put_meta` replaces the column wholesale — but nothing tells the
      student their model pages have gone slow or why.) It now has per-field limits,
      a 64 KB whole-body cap and its own ingress ceiling.
      `GET /student/skills/{id}/history` was the one unbounded read on the router;
      it takes `limit` (default 500, max 2000) and `since` now and returns the
      newest points. **Two** routes provoke the whole-log
      `_refresh_hypotheses` recompute, so both get a per-ACCOUNT budget: POST
      `/student/sessions` at 120/min and 600/hour (env
      `TENTACLE_STUDENT_BURST_PER_MIN`, `TENTACLE_STUDENT_SESSIONS_PER_HOUR`) and
      PATCH `/student/recommendations/{id}` at 30/min and 300/hour (env
      `TENTACLE_STUDENT_REC_BURST_PER_MIN`, `TENTACLE_STUDENT_RECS_PER_HOUR`); any
      of the four set to 0 disables that window. Re-sending the status a
      recommendation already has is now a no-op instead of a full replay. The
      recompute itself is still synchronous and still O(log) — the budgets bound how
      fast it can be provoked, not what it costs. A rebuild job can no longer strand
      itself: the first status write is inside the try, the replay's connection is
      released before the terminal write so no thread wants two, and
      `jobs.active_for` ignores a row nothing has touched for 30 minutes instead of
      blocking that account's rebuilds until a restart — the replay heartbeats its
      row once a minute while it works, so that window can never expire under a
      live rebuild. Two robustness fixes with no API shape change: a non-string
      `metadata.diagnostic_probe` no longer discards the session's whole engine
      fold, and all three reads of a stored timestamp (`model`, `behavior`,
      `baseline`) take one with no UTC offset as UTC rather than raising a TypeError
      past a ValueError guard.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' -X PUT
      https://api.jointentacle.com/v1/student/learning-profile
      -H 'Content-Type: application/json' --data-binary @<a 4 MB file>` -> **413**
      (today: 401, after the whole body was read). And, signed in,
      `GET /v1/student/skills/intonation/history?limit=1` returns one point (today:
      the whole series) while `?limit=99999` -> **422**.
- [ ] **Lessons: retract the provider copy, and no job that never ends**
      (branch `studio`, audit 2026-09-07) — API image only; no migration, no stack,
      no env change. Four things, all inside `apps/server/app/lessons/`.
      The transcriber now DELETEs the uploaded audio and the transcription result
      from Gladia in a `finally`, whichever way the transcription **returns** — a
      good lesson, a rejected language, a provider error, a timeout. That copy was
      the one no erasure path here could reach: `DELETE /me` clears five databases
      and S3 and answers `{"deleted": true}` while both sat in the Gladia project
      for ever, and a lesson is two people talking with one of them usually a child.
      **Scope it honestly, because the privacy copy will be written from this:** it
      does *not* cover a lesson this task does not live to finish. The worker is a
      daemon thread and there is no shutdown drain, so a **task replacement mid-
      lesson leaves that one at Gladia**, and no Gladia id is persisted anywhere, so
      nothing here can name it later either — those age out on Gladia's own
      retention window (`reclaim_orphans` counts them at the next boot). Closing
      that needs a column + a sweep, and is not in this roll. It also does not reach
      what is **already** in the account from before the roll: clear that in
      Gladia's console, and it is worth doing.
      A lesson can no longer strand at "queued". The pipeline's first status write
      sat outside its try, so a database blip there — Aurora scaling up from zero —
      killed the worker with nothing stamped, and only the next process restart's
      `reclaim_orphans` reconciled the row, which on a container that runs for weeks
      is not an answer. That write is inside the try now, so is the terminal `done`
      write (the one that lands after both providers have been paid), the failure
      stamp is best-effort, and a row that has not moved in `_STALE_RUNNING_MIN`
      (60m) is stamped `interrupted` when it is next read instead of answering
      "queued" for ever. **That last one makes `GET /lessons/process/{id}` write**
      — one guarded UPDATE, only for an already-dead row. Note the app gives up at 8
      minutes, so this heals the table, not the user's wait; the quota is unchanged
      either way (`usage_since` counts rows by `created_at` whatever their status,
      deliberately — the provider bills for work that failed halfway).
      A summarizer that returns no text is a failure, not a success: Gemini blocking
      a candidate (finish_reason SAFETY/RECITATION) or Claude refusing with no text
      block used to reach `call_llm` as an empty-string SUCCESS, so the lesson died
      with "summarizer returned no parseable JSON" — the parser blamed for a filter,
      after Gladia had billed and the minutes were charged. `_extract_json` moved
      inside the attempt too, so unreadable output falls through as well.
      And `TENTACLE_LESSON_MODEL` now applies only to the provider whose id it
      names, with `TENTACLE_LESSON_MODEL_GEMINI` / `_CLAUDE` for one outright. The
      flat override went to every attempt, so a deployment following
      `LESSONS_SETUP.md` with both keys and a pinned Gemini model sent that id to
      Anthropic the moment Gemini 429'd — both providers "failed", in exactly the
      situation the fallback exists for. Nothing to change here: neither var is set,
      and a dropped override now logs rather than vanishing.
      **Verify:** process one short lesson end to end while watching the Gladia
      dashboard — it completes as before, and neither the file nor the transcription
      is left in the project afterwards. Then check the API log for
      `lesson cleanup` — **no line means both DELETEs were accepted**; a line names
      what is still sitting there (a refused host, or the HTTP status Gladia gave),
      which is the only signal this ever produces. Worth one look, because Gladia's
      `/upload` may hand back a signed CDN url rather than an `api.gladia.io` one,
      and the audio half would then be skipped and logged rather than deleted. The
      last two changes are invisible on this deployment (only `GEMINI_API_KEY` is
      injected, so the provider list has one entry); the only visible change is a
      blocked lesson's `error` text.
- [ ] **Analysis + ingress: the guards run before the work does** (branch `karaoke`,
      audit 2026-09-07) — API image only; no migration, no stack.
      PUT `/community/me/state`, `/library/marks/doc` and `/library/shelf` measured
      the body only after FastAPI had parsed it, so all three rode the 100 MB global
      ceiling and one request could materialise 100 MB of Python objects (the state
      route twice over — it re-serialises the parsed dict before its 6 MB check) on a
      2 GB task. They now get ingress ceilings derived from their own caps (the cap
      plus a quarter, because the handler measures the decoded document and the wire
      form carries the JSON escaping), and the scan PUT gets one too rather than
      sitting exactly on the global number. The per-IP `/analyze` + `/score/notes`
      budget is CHECKED in a pure-ASGI middleware, so an over-budget upload is refused
      before the multipart is read and spooled instead of after; the slot is still
      SPENT in the handler, so a request that never analyses anything (422, or a 413
      from the ceiling) costs a caller nothing. Its 429 carries `Retry-After`.
      Responses compress at gzip level 6, not Starlette's default 9.
      The analysis pool sizes itself from the container's cgroup CPU quota instead of
      the host's core count, which is what `os.cpu_count()` reports inside a task —
      **but only if the runtime exposes a quota at `/sys/fs/cgroup/cpu.max`, which is
      not established for this Fargate task.** If it does not, the pool is exactly what
      it was and `TENTACLE_ANALYZE_WORKERS=2` has to be set on the task definition (an
      `infra`/ecs.yaml change) to get the intended width. The probe below is how you
      tell, and the boot log prints the same number beside its inputs.
      Two allocation ceilings in the grader — the chord activation STFT and the
      pitch-warp DTW (also computed once per take now, not three times) — each of
      which was sized by the uploaded score and could ask for ~1 GB on its own. The
      tempo search is bounded by taking its nearest-onset distances with a binary
      search instead of a 600 x n matrix, so a dense ten-minute take costs ~0.1 s
      rather than minutes and the fitted tempo is unchanged to the bit.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' -X PUT
      https://api.jointentacle.com/v1/community/me/state -H 'Content-Type: application/json'
      --data-binary @<a 12 MB file>` -> **413** (today: 401/422, after the whole body
      was read). `curl -s https://api.jointentacle.com/v1/health` reports
      `analysis_workers` — **2** on the 0.5 vCPU task; anything larger means the task
      exposes no CPU quota and needs the env var above. And
      `curl -sI https://api.jointentacle.com/v1/scores -H 'Accept-Encoding: gzip'`
      still reports `content-encoding: gzip`.
- [ ] **Image hygiene: .dockerignore stops shipping credentials and nested trees**
      (branch `infra`, audit 2026-09-07) — **no stack update and no migration; this
      rides whatever the next API image roll happens to be**, so there is nothing to
      do for it on its own. The ignore patterns were root-anchored, so nested matches
      were copied in by `COPY . .`, and `*.env` never matched `.env.prod`. Credential
      shapes an operator might leave in the directory while following DEPLOY.md — an
      APNs `.p8`, a Firebase admin JSON — are now excluded explicitly, since a key
      baked into an image is a key pushed to ECR.
      *Verify:* after any later roll, `docker run --rm --entrypoint sh <image> -c 'ls
      -a /app'` shows no `.p8`, `.pem` or `*-adminsdk-*.json`. Everything else in this
      PR is CI, docs and client-side native config, none of which the server runs.
- [ ] **Migration 0012 + API image: the analytics funnel refresh stops locking readers
      out of the view** (branch `analytics`, audit 2026-09-07) — **run the migration
      before or with the image**; no stack change. `GET /analytics/funnels/{name}`
      (owner-only) ran a plain `REFRESH MATERIALIZED VIEW event_firsts` inside the
      request transaction, which takes ACCESS EXCLUSIVE on the view and holds it until
      the handler returns — a full GROUP BY over every event ever ingested, during which
      nothing else could read the view at all.
      `0012_event_firsts_unique_index.sql` adds the unique `(actor, name)` index that
      Postgres requires before it will accept `REFRESH ... CONCURRENTLY` (the view's own
      GROUP BY already guarantees uniqueness, so the index cannot fail to build), and the
      image switches to that form on a commit hop, since CONCURRENTLY is illegal inside a
      transaction block.
      **What this does and does not buy, so nobody chases the wrong thing later:** a
      plain `SELECT` on the view now goes straight through (measured on a 400k-event
      copy: 0.00s during a concurrent refresh, 2.12s during a plain one), and the lock is
      held for the refresh statement instead of the whole handler. Two *overlapping*
      funnel polls still serialise — EXCLUSIVE conflicts with itself, so poll #2's
      refresh waits on poll #1's, for a shorter window than before but it waits. And the
      concurrent form is the **slower** one: same data, plain 2.68s vs CONCURRENTLY
      3.10s, so an owner poll costs ~15% more and holds its pooled connection that much
      longer. Every poll is still a full recompute; whether to throttle or schedule it is
      an open question for Ken, not something this ships.
      The auto-init creates the index too, but **best-effort** — it is deliberately
      allowed to fail (it needs ownership of the view, and it queues behind an in-flight
      refresh), because init_db raising would take `POST /analytics/events` down with it.
      So this migration is the path that actually reports trouble: run it. If the index
      is somehow absent the funnel still answers — it falls back to the blocking refresh
      and logs `event_firsts has no unique index`.
      *Verify:* `migrate status` lists `0012` as applied, and
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'event_firsts'` returns the
      unique `(actor, name)` index. Then `GET /v1/analytics/funnels/onboarding` with
      `X-Analytics-Admin` still answers 200 with the same stage counts, and the API log
      has no `event_firsts has no unique index` line.
- [ ] **Migration 0011 + API image: a departing teacher no longer deletes the class's
      records** (branch `community`, audit 2026-09-07) — **run the migration before or
      with the image.** `assignments.author_id` was `NOT NULL ... ON DELETE CASCADE`, so
      a teacher closing their own account deleted every assignment they had written and,
      down the cascades hanging off assignments, every student's runs, override grades,
      teacher feedback and turned-in recordings. A promoted co-teacher authors work in a
      class somebody else owns, so one person's erasure request silently gutted another
      teacher's gradebook. `0011_assignment_author_set_null.sql` makes the column
      nullable and re-creates the FK as `ON DELETE SET NULL`; it looks the constraint up
      by catalog rather than by its default name. The API image goes with it: the class
      listing had to become a LEFT JOIN, or an authorless assignment would vanish from
      the class instead — the very outcome this prevents.
      *Verify:* `migrate status` lists `0011` as applied, and
      `SELECT confdeltype FROM pg_constraint WHERE conrelid = 'public.assignments'::regclass
      AND contype = 'f'` includes `n` (SET NULL) rather than only `c`. Then open any class
      in the app and confirm its assignments still list.
- [ ] **Profile-edit column allowlist** (`e56d8509`, branch `community`, 2026-08-28
      audit pass 2 rank 31) — API image only; defence-in-depth, no behaviour change.
      The UPDATE's SET list is now intersected with an explicit set of four columns
      instead of relying on the model ignoring unknown keys.
      *Verify:* a signed-in `PATCH /v1/community/me` with `{"bio":"x","xp":999999}`
      → **200** with `bio` set and `xp` unchanged.
- [ ] **Ornaments follow the bar's accidentals** (`57e5e516`, branch `karaoke`) —
      API image only, no stack or migration. Affects the LISTEN preview's note stream
      (`?ornaments=1`) only; grading still sees one note per written ornament, so no
      report changes. A trill/mordent/turn used to take its auxiliary from the key
      signature alone, so a bar that had already sounded an E-flat still trilled D
      against E natural.
      *Verify:* `GET /v1/scores/<a piece with a trill after a bar accidental>/notes?ornaments=1`
      → the ornament's auxiliary carries the bar's accidental (e.g. `E-4`, ~311.1 Hz,
      not `E4`/329.6); the same call without `ornaments=1` is unchanged.
- [ ] **Listen preview: trills paced by the clock, grace notes sound** (`688fc760`,
      branch `karaoke`, 2026-08-29) — API image only. `?ornaments=true` used to spell
      a trill out as fixed 32nds (at a slow tempo, a 3-notes-a-second wobble); it now
      runs at ~0.08 s a note whatever the tempo. Grace notes (zero-length from
      music21, so they never sounded — and in the GRADED stream they sat on their main
      note's beat and stole its onset) now take their time from the note they lean on
      when listening, and are left out of the graded stream.
      *Verify:* `GET /v1/library/<source>/<id>/notes?ornaments=true` on a slow piece
      with a trill (e.g. the BWV 1001 Adagio) → the trill's notes each have
      `duration_beats * 60 / tempo_bpm ≈ 0.08`; without `ornaments=true` the response
      has **no** `duration_beats: 0` notes (was: one per grace note).
- [ ] **Deep report: a rushed passage reads rushed** (`7910ef42`, branch `karaoke`,
      2026-09-05) — API image only. Per-note `timing_ms_off` (the annotated sheet's
      stem colours) and the rhythm score were taken from the onset NEAREST each note's
      grid position. Once a player drifts, that grid stops describing the audio, and
      the detector's spurious mid-note onsets (bow changes, string crossings) sit
      closer to it than the real attacks — so a deliberately rushed scale came back
      with blue, purple and uncoloured stems mixed together and rhythm 94.6 where the
      quick score was right. Timing is now anchored on the pitch-warped entry the
      pipeline already computes (all 11 rushed notes read early; rhythm 69.7), and
      `fit_tempo_from_onsets` refuses a tempo the played entries contradict (it read
      an accelerating take 8% fast, and halved one real take's tempo outright).
      *Verify:* `POST /v1/analyze` with a take that holds tempo and then rushes
      (`auto_tempo=true`) → every note in the rushed passage has a NEGATIVE
      `timing_ms_off` and the values grow through the passage; `rhythm_score` sits
      well below 90. On a steady take, `notes[].timing_ms_off` stays within ±50 and
      `rhythm_score` is unchanged from today's.
- [ ] **Student-model: bound the hypothesis recompute + cap the session log**
      (branch `student-model`) — API image only, no stack or migration. Every
      `POST /student/sessions`, `POST /student/rebuild` and
      `PATCH /student/recommendations/{id}` re-read the account's ENTIRE session
      log in full to recompute the behavioural hypotheses; sessions are capped at
      6 MB each but their NUMBER was not, so one account could grow a log that
      OOMs the 2 GB task on every later write — for everyone, not just that
      account, and with no way back through the API. The log is now walked a page
      at a time and each session is kept only as the trimmed view the analyzer
      actually reads, and `POST /student/sessions` refuses past
      `MAX_SESSIONS_PER_USER` (20,000) with **409**. Hypotheses themselves are
      unchanged — the full history is still analysed.
      *Verify:* `/v1/health` sha matches this commit or later; a signed-in
      `GET /v1/student/model` still returns a populated `hypotheses` array, and
      `GET /v1/student/sessions?limit=1` still shows the full stored
      `analyses[].payload` (the trim is read-side only — the log is untouched).

- [ ] **`/score/notes` guards run in the right order** (branch `karaoke`, commit
      "karaoke: rate-limit /score/notes before it reads", 2026-09-05 audit) — API
      image only, no stack or migration. The handler read the upload and scanned it
      for XML entities BEFORE the per-IP limiter, and did both in the coroutine
      body — so an anonymous ~40 KB .mxl declaring tens of MB inflated on the uvicorn
      event loop, and a flood past the 60/h budget still paid full CPU for every
      request before returning 429. A few dozen requests a second could pin the loop
      and stall `/health`, community, classrooms and lesson polling for everyone. The
      limiter now runs first, and the read + entity scan moved into the bounded heavy
      pool under the 90 s timeout, like the parse they precede. No API change.
      *Verify:* `GET /v1/health` sha matches this commit or later, and `POST
      /v1/score/notes` with a small MusicXML still returns its note list (200);
      `GET /v1/health` keeps answering in its usual few ms *while* a ~5 MB .mxl is
      being read on `/v1/score/notes` (was: the loop stalled for the whole inflate).
- [ ] **`/analyze` limiter table is bounded** (branch `infra`, 2026-09-05 audit N095)
      — API image only, no stack or migration. `main._rate_hits` grew one entry per
      distinct client IP per hour and only ever reclaimed *expired* keys, so inside a
      live 1 h window a spray of distinct sources against the unauthenticated
      `/analyze` + `/score/notes` freed nothing, grew without limit, and made every
      request past 10,000 keys pay an O(n) scan while holding the global lock that
      gates admission to both. It now evicts the coldest keys down to a low-water
      mark, the same two-stage sweep the community limiter already had.
      *Verify:* `GET /v1/health` sha matches this commit or later, and `POST
      /v1/analyze` past the 60/h budget from one address still returns **429**
      (unchanged), while normal `/v1/analyze` latency is unchanged under load.
- [ ] **Public /docs, /redoc and /openapi.json turned off** (branch `infra`,
      2026-09-05 audit N061/N134) — **stack update AND image roll**, in either order
      (each half is inert without the other, so neither can break anything on its own).
      `infra/aws/ecs.yaml` adds `TENTACLE_DISABLE_DOCS=1` to the api container's
      `Environment`; the image reads it and passes `docs_url/redoc_url/openapi_url=None`
      to FastAPI. Today all three answer unauthenticated on the internet with the full
      route map — every path (including the legacy bare mount), every request-body field
      and every route docstring — and `/docs` also fetches and runs an unpinned
      `swagger-ui-dist@5` bundle from jsDelivr on the api.jointentacle.com origin. Local
      dev is unaffected (unset = on).
      *Verify:* after `aws cloudformation deploy --template-file infra/aws/ecs.yaml
      --stack-name <ecs stack>` **and** `./deploy.sh`:
      `curl -s -o /dev/null -w '%{http_code}' https://api.jointentacle.com/openapi.json`
      → **404** (today: 200), same for `/docs` and `/redoc`; `/v1/health` still 200.
- [ ] **`deploy.sh` now checks its own provenance** (branch `infra`, 2026-09-05 audit
      N131) — nothing to deploy; it changes what happens when you next run it, so read
      this before you do. The `-dirty` suffix used `git diff`, which only sees *tracked*
      changes — an untracked file under `apps/server` was baked in by `COPY . .` while
      `/health` reported an exact, clean sha. It now uses `git status --porcelain` and
      lists what it found. It also refuses to build when `HEAD` is not an ancestor of
      `origin/main`, because the queue above is computed as `git log <sha>..origin/main`
      and an off-main sha makes that list silently wrong. Deliberate off-main build:
      `TENTACLE_DEPLOY_ANY_COMMIT=1 ./deploy.sh`.
      *Verify:* `cd apps/server && git status --porcelain -- .` prints nothing before
      you deploy; the build banner reads `0 ahead / 0 behind origin/main`.
- [ ] **Verification codes stop going to CloudWatch** (branch `infra`, 2026-09-05 audit
      N089) — API image only, no stack or migration. `ecs.yaml` injects no SMTP config,
      so every classic sign-up and every "resend" fell through to
      `log.info("… verification code for %s: %s", email, code)` — a live code next to a
      child's email address, at INFO on the `tentacle` logger, shipped to CloudWatch by
      awslogs. The code is now logged only when `TENTACLE_EMAIL_DEV_ECHO` is on (local
      dev); otherwise the line says delivery was skipped and omits the code.
      **Still open, needs a decision:** with no SMTP wired up, `/community/register`
      still answers 200 `email_verification_required` and no code can ever reach the
      user — either add `TENTACLE_SMTP_*` to `ecs.yaml` (host/port/user/from as
      Environment, password as an SSM SecureString + its ARN in `ExecutionRole`, and the
      parameter has to exist in SSM *before* the stack update or the task won't start),
      or have those routes fail closed with 503.
      *Verify:* `/v1/health` sha matches this commit or later, then a sign-up and a grep
      of the `/ecs/tentacle-api` log group for the returned code → **no match** (today:
      the code is in the log).
- [ ] **Analyze: clamp the decoded sample rate + time-bound ffmpeg** (branch
      `karaoke`, commit "karaoke: clamp ffprobe rate and time-bound decode",
      2026-09-05 audit) — API image only, no stack or migration. A small AAC/M4A
      whose container declares a huge sampling frequency (AAC's explicit-rate field
      is 24 bits, up to ~16 MHz) reached the ffmpeg tier — libsndfile can't open
      M4A — and `-ar <declared>` asked ffmpeg to resample the whole take to it:
      16 MHz × 600 s × 4 B ≈ 38 GB of raw PCM buffered in the process → OOM of the
      whole API from one unauthenticated `POST /analyze`. The probed rate is now
      pinned to 8 kHz–192 kHz (else 48 k), and the decode carries a 60 s timeout so
      a wedged input can't hold a heavy-pool worker. No change for real takes.
      *Verify:* `GET /v1/health` sha matches this commit or later; a normal
      `POST /v1/analyze` still returns a score, and the task's memory stays flat
      (no multi-GB spike) under an M4A whose declared rate is absurd.
- [ ] **Notes: bound ornament realization before the span check** (branch
      `karaoke`, commit "karaoke: reject oversized ornaments before realizing",
      2026-09-05 audit) — API image only, no stack or migration. `?ornaments=true`
      realizes trills/turns via music21, which builds duration/quarterLength Note
      objects — so a catalog score (PDMX/TheSession) with a trill on a note of huge
      quarterLength, or a near-zero MetronomeMark, allocated billions of objects
      before the end-of-parse span check could reject it → OOM. The parse now rejects
      an out-of-range note timing at the top of the note loop (before realizing),
      clamps the pacing tempo to 20–400 bpm, and caps one ornament at 512 notes. No
      change to a real score's note stream; grading is unaffected (it never realizes).
      *Verify:* `GET /v1/health` sha matches this commit or later; a normal
      `GET /v1/scores/<piece with a trill>/notes?ornaments=true` still spells the
      trill out, and a crafted score with a giant-duration trill returns 400
      ("couldn't read that score") fast instead of spiking memory.
- [ ] **Per-note confidence measured against the raw reading** (branch `karaoke`,
      commit "karaoke: score confidence against the raw reading", 2026-08-25 audit
      P092) — API image only, no stack or migration. `confidence` in the deep report
      is frame-to-frame pitch agreement, but it was measured against the
      octave-SNAPPED reading while the frames are raw — so a note cleanly played a
      whole octave off had every frame 1200c from the reference and reported ~0
      confidence, on exactly the note the annotated sheet flags as `octave_off`.
      Display-only; grades, scores and the octave flag are unchanged.
      *Verify:* `GET /v1/health` sha matches this commit or later; `POST /v1/analyze`
      with a take played an octave off a held note → that note keeps `octave_off: ±1`
      and `grade: "green"` as today, but `confidence` now reads near 1.0 (was ~0.0);
      an in-tune take's confidences are unchanged.

- [ ] **Imported scores get a note timeline** (branch `library`, commit
      "library: serve notes for a score kept off disk", 2026-09-05 audit N079) — API
      image only, no stack or migration. `GET /library/user/{ext_id}/notes` always
      404'd: the handler needs `provider.musicxml_path()`, and the `user` provider
      keeps its scores in Postgres, so it returns None for every import. Play-along,
      live grading, the Listen part picker and the practice-this-bar drill all read
      that route, so an imported or teacher-assigned MusicXML rendered fine and was
      unplayable. It now falls back to `provider.musicxml()` through a temp file, the
      way `POST /score/notes` already does with an upload.
      *Verify:* import a MusicXML (`POST /v1/library/import`), then
      `GET /v1/library/user/<ext_id>/notes` → **200** with a populated `notes` array
      and a non-empty `parts` (today: 404 `score file not found`); catalogue scores
      (`/v1/library/pdmx/<id>/notes`) are unchanged.

- [ ] **Scan upload no longer blocks the event loop** (branch `library`, commit
      "library: store a scan off the event loop", 2026-09-05 audit N076) — API image
      only, no stack or migration. `PUT /library/scans/{scan_id}` is `async def` (it
      must be, for `request.stream()`), and after the streamed read it did the Aurora
      pool checkout, the usage query, boto3's synchronous `put_object` of the whole
      body and the commit ON the loop — so one 100 MB scan sync froze every other
      request on the task for seconds, and up to `POOL_TIMEOUT` (90 s) on a cold DB.
      That work now runs via `run_in_threadpool`. No API change; the same 413/503
      responses come back the same way.
      *Verify:* `GET /v1/health` sha matches this commit or later, and it keeps
      answering in its usual few ms *while* a large scan is being PUT to
      `/v1/library/scans/<id>` (was: the loop stalled for the whole upload); a normal
      scan sync from the app still returns `{"scan_id":…,"bytes":…}`.

- [ ] **OAuth links only to a VERIFIED email** (branch `account-security`, commit
      "account-security: link OAuth only to verified accounts", 2026-09-04 audit
      N158) — API image only, no stack or migration. `/oauth/google` and
      `/oauth/firebase` linked a provider identity to any existing row with a
      matching email. `/register` deliberately does not reserve an email for an
      unverified account, so anyone could POST a victim's address with a password
      of their own choosing and wait: the victim's first Google/Firebase sign-in
      linked their identity to that row, handing over the session, classroom
      memberships, student model and practice backup. Both link steps now require
      `email_verified = 1`; an unverified squatter row is left alone and the
      provider identity gets a fresh account. Latent today (`/oauth/google` is 503
      without `TENTACLE_GOOGLE_CLIENT_IDS`, and Firebase accounts pre-dating the
      cut-over are the exposure), but it is a takeover, not a nuisance.
      *Verify:* `GET /v1/health` sha matches this commit or later; a legitimate
      pre-Firebase account with a VERIFIED email still links on
      `POST /v1/community/oauth/firebase` (same username back, not a new one).
- [ ] **A rate-limited write is no longer cached for 24h** (branch `infra`, 2026-08-25
      audit P047) — API image only, no stack or migration. The Idempotency-Key
      middleware cached every response under 500, so a 429 raised inside a handler by
      `community._shared._rate_check` was stored and replayed for the full 24h TTL: a
      client that hit the limiter once got the same refusal back for a day, long after
      the limiter's own window had passed, and the write it was retrying never
      happened. 408/425/429 now join the 5xx as "not cached — let a retry actually
      retry".
      *Verify:* with the same `Idempotency-Key`, trip a limited route (e.g. repeated
      `POST /v1/community/login` with a bad password) until it answers **429**, wait out
      the limiter's window, then retry that same key → the handler runs again (no
      `Idempotency-Replayed: true` header). Today it replays 429 for 24h.
- [ ] **A flood can no longer evict an in-flight idempotency claim** (branch `infra`,
      2026-08-25 audit P083) — API image only, no stack or migration. The `_MAX_KEYS`
      cap evicted strictly oldest-first, and the keys are attacker-chosen: 10k distinct
      keys from an anonymous caller pushed out the claim of a request that was still
      running, so its concurrent retry no longer got the 409 and ran the handler a
      second time, and the finished handler found no entry left to store its response
      in. Eviction now skips unfinished claims and drops the oldest completed entry.
      *Verify:* `/v1/health` sha is this commit or later; behaviour is unchanged for
      ordinary traffic (a repeated `Idempotency-Key` still replays with
      `Idempotency-Replayed: true`), so there is no separate prod probe — the cover is
      `tests/test_idempotency.py::test_a_flood_cannot_evict_an_in_flight_claim`.
- [ ] **uvicorn trusts forwarding headers from loopback only** (branch `infra`,
      2026-08-25 audit P113) — API image only, no stack or migration. The CMD passed
      `--forwarded-allow-ips='*'`, so *any* peer that reached port 8000 could name its
      own client IP with `X-Forwarded-For` and uvicorn would believe it. The one peer
      that legitimately does is the cloudflared sidecar, which shares the task's
      network namespace and forwards to `localhost:8000` (DEPLOY.md), so the flag is
      now `127.0.0.1,::1`. Nothing in the app reads the forwarded scheme or
      `request.client.host` for a decision — the rate limiters already prefer
      `CF-Connecting-IP` — so this is defence in depth, not a behaviour change.
      *Verify:* `/v1/health` sha is this commit or later and still answers **200**
      through the tunnel (that alone proves the sidecar's hop is still trusted); the
      app's own behaviour is unchanged.

- [ ] **Migration `0010_catchup.sql`** (branch `infra`, commit "infra: add 0010_catchup
      for the schema only init_db had", 2026-09-06) — **DB migration; no stack, and the
      image change beside it is a test only.** Twelve tables (classwork topics + posts,
      assignment pieces/runs/recordings/attachments/practice/comments, the notification
      inbox, push device tokens, the planner's calendar, student rebuild jobs) and four
      columns (`users.school_consent_at`, `practice_state.version`,
      `assignments.topic_id`, `assignments.needs_recording`) had only ever landed in the
      sections' `init_db`, never in a numbered file — so `migrate up` on an empty
      database produced a schema the app does **not** have, and anything built from
      migrations alone (a restore rehearsal, a second region) came up missing class
      pages and notifications. On the live database this is a **no-op**: the auto-init
      built all of it long ago and every statement is `IF NOT EXISTS`. Verified locally
      both ways on Postgres 18 — applied to a migrations-only database it reproduces the
      init_db schema exactly (only `schema_migrations` and the two vestigial
      `lesson_jobs` columns differ, both explained in the file's header), and applied
      twice to an init_db-built schema it changes nothing.
      *Verify:* `DATABASE_URL=<prod, from SSM> python -m app.migrate status` lists
      `0010_catchup` as **applied** and nothing else pending; `SELECT count(*) FROM
      notifications;` still answers (nothing was dropped or recreated).
- [ ] **Server dependencies pinned to exact versions** (branch `infra`, commit
      "infra: pin the server dependencies to exact versions", 2026-09-06) — API image
      only, no stack or migration, but the next `./deploy.sh` **rebuilds the heavy pip
      layer** (`COPY requirements.txt` busts its cache), so allow the extra time on a
      home connection. `requirements.txt` carried `>=` floors, so the image resolved
      fresh at build time while CI reused a venv keyed on that file's hash — production
      ran a dependency set CI had never executed. Resolving the old and new files side
      by side for cp311 says what that was worth: an image built today would have
      installed **anthropic 1.4.0**, a major version, where every test runs against
      0.109.2 (`>=0.69` had no ceiling), plus cryptography 50.0.1 for 49.0.0 and
      psycopg 3.3.5 for 3.3.4. The pins are the versions the suite passes on; no route
      behaviour changes.
      *Verify:* `GET /v1/health` sha matches this commit or later — the pins change what
      a rebuild installs, not any response — then `POST /v1/analyze` with a short take
      still scores (numpy/librosa/soundfile), and, if the LLM keys are set, a
      `POST /v1/lessons/process` submission still returns a summary (the anthropic pin is
      what keeps that path off an untested major).

- [ ] **Lesson job errors stop echoing raw exception text** (branch `studio`,
      commit "studio: stop lesson errors echoing raw exceptions", 2026-09-05 audit)
      — API image only, no stack or migration. `GET /lessons/process/{id}` returns
      the job's `error` verbatim, and the unclassified branch stored
      `f"unexpected error: {e}"` — most plausibly a psycopg failure raised from the
      progress callback while Aurora is paused or scaling, whose message names the
      database host, its private IP and its port. That text now goes to CloudWatch
      and the client gets a fixed sentence plus the `error_kind` it already renders;
      `transcribe()` likewise scrubs the provider's message through
      `llm.describe_cause` instead of re-raising it untouched (the 503-vs-502 kind
      is preserved).
      *Verify:* `GET /v1/health` sha matches this commit or later, and a lesson that
      fails still polls back `"error_kind":"failed"` with a non-empty `error` — one
      that names no host, IP or port.

- [ ] **Lesson transcript TTL enforced on reads, not only on new jobs** (branch
      `studio`, commit "studio: enforce the lesson transcript TTL on reads",
      2026-09-05 audit) — API image only, no stack or migration. `lesson_jobs.result`
      is a whole lesson transcript and the 24h TTL was swept only at boot and on job
      creation — the two rarest events here — so on a quiet week the last transcript
      simply stayed. `GET /lessons/process/{id}` now refuses to serve a result past
      its TTL, and sweeps the table at most once every 15 min per process.
      **Still open, deliberately:** a deployment serving no lesson traffic at all for
      a day keeps its final transcript. Closing that needs a periodic tick, and a
      tick dials the DB from an idle process and blocks Aurora's scale-to-zero — the
      thing `min_size=0` was set for. That is a cost call, not a code one.
      *Verify:* `GET /v1/health` sha matches this commit or later, and a freshly
      finished lesson still polls back its full `result` (the TTL only bites past 24h).

- [ ] **Lesson admission cannot be outrun by a burst** (branch `studio`, commit
      "studio: cap concurrent lesson uploads with a real slot", 2026-09-05 audit) —
      API image only, no stack or migration. `running_count()` and `_check_quota()`
      both COUNT rows and none of a burst's rows exists until each request INSERTs
      its own, so N simultaneous `POST /lessons/process` all passed every check and
      each then read its whole upload (up to 80 MB) into memory on a worker thread —
      Starlette runs 40 sync handlers at once by default, on a 2 GB task. A
      per-process semaphore sized at `TENTACLE_MAX_LESSON_CONCURRENT` is now taken
      *before* the body is read, so the cap is a real memory ceiling; the row count
      stays as the cross-process view. **Still open, deliberately:** the daily/monthly
      spend caps can still be overshot by up to `MAX_CONCURRENT - 1` per process per
      burst — making them exact needs the whole admission (count, quota, INSERT) in
      one transaction under `pg_advisory_xact_lock`, which is a bigger change than
      this. Worth doing before Lessons carries real volume.
      *Verify:* `GET /v1/health` sha matches this commit or later; a normal lesson
      submit still returns a `job_id` (200) and polls through to `done`, and a burst
      of more than three simultaneous submits gets **429** for the extras rather than
      all being admitted.

- [ ] **Lesson summarizer: fence the transcript, bound its length** (branch
      `studio`, commit "studio: fence the transcript in the summarizer prompt",
      2026-08-25 audit P090) — API image only, no stack or migration. The raw
      transcript — untrusted text, since a lesson can be recorded off audio that
      addresses the model directly — was inlined in the prompt inside a plain
      triple-quote block, with nothing telling the model it was data and no length
      bound at all. It now sits between markers it cannot close (copies of them are
      stripped) that the system prompt names as a recording rather than a request,
      and a transcript longer than the model could ever echo back
      (`_MAX_TRANSCRIPT_CHARS`, 128k chars) is refused before the paid call instead
      of coming back as `_truncated` after it. No API change; a normal lesson is
      summarized exactly as before.
      *Verify:* `GET /v1/health` sha matches this commit or later, and a normal
      lesson submit still polls through to `done` with a populated `headline` and
      `corrected_transcript`.

- [ ] **Student-model: a future-dated session no longer freezes the record**
      (branch `student-model`) — API image only, no stack or migration.
      `started_at` was checked for FORMAT but not RANGE, so one session from a
      device with a wrong clock pinned `last_session_at` in the future (the
      practice streak reset to 1 for ever) and pushed the learning-velocity
      window past every real point (trend read "unknown"). Neither healed. The
      boundary now refuses a stamp more than 24 h ahead of the server, or older
      than 2000, with **422**; rows already stored heal on the next session.
      *Verify:* a signed-in `POST /v1/student/sessions` with `started_at` a year
      ahead → **422** naming the device clock (today: 201), and the same POST
      with `started_at` an hour ago → **201** as before.

- [ ] **Student-model: chunked session bodies hit the session cap, not 100 MB**
      (branch `student-model`) — API image only, no stack or migration.
      `POST /student/sessions` bounds its body on Content-Length, which a chunked
      request omits, and its 6 MB model-level cap runs only *after* FastAPI has
      parsed the JSON — so a signed-in caller sending ~100 MB with
      `Transfer-Encoding: chunked` had it fully parsed (a 5-10x expansion) on the
      one 2 GB task first. The route now has its own entry in `_body_limit_for`,
      so the ingress middleware cuts the stream off at ~7 MB.
      *Verify:* a signed-in chunked `POST /v1/student/sessions` of ~20 MB → **413**
      "request body too large" (today: 422 after the whole body is parsed); an
      ordinary session POST is unchanged (**201**).

- [ ] **Student-model: one skill's history reads one skill's rows**
      (branch `student-model`) — API image only, no stack or migration.
      `GET /student/skills/{id}/history` pulled the caller's ENTIRE
      `student_skill_history` table — every skill, no window — built the full dict
      and then kept one series of ~15. Now scoped in the WHERE clause, on the
      index that already exists. Same response shape.
      *Verify:* a signed-in `GET /v1/student/skills/intonation/history` returns the
      same `points` array as today, and `.../shifting/history` (a skill with no
      observations) returns `{"skill_id":"shifting","points":[]}`.

- [ ] **Library reads get a per-IP budget** (branch `library`, 2026-09-04 audit N001
      remainder) — API image only, no stack or migration. `GET /library/search`,
      `/library/{source}/{id}/musicxml` and `/library/{source}/{id}/notes` take no
      auth and do real work per request (an FTS query with a relevance-loosening
      loop, an .mxl inflate, a music21 parse) and had no rate limit at all — only
      `/analyze` and `/score/notes` were covered. One address could hold the whole
      0.5 vCPU task. The limiter moved out of `main.py` into `app/ratelimit.py` (a
      leaf module, so the library router can use it without an import cycle) and the
      three routes now share a two-window per-IP budget: **240/min** burst and
      **1800/h** sustained, sized for a classroom behind one school NAT (~30 pupils),
      not for one player. `/analyze` keeps its own stricter 60/h. The cheap lookups
      (`/library/sources`, `/library/{source}/{id}`, `/library/work-movements`) are
      not budgeted. Env overrides: `TENTACLE_LIBRARY_BURST_PER_MIN`,
      `TENTACLE_LIBRARY_MAX_PER_HOUR` (0 disables a window).
      *Verify:* `GET /v1/health` sha matches this commit or later; a normal
      `GET /v1/library/search?q=bach` is still **200** with the same body, and its
      response to the 241st request in one minute from one address is **429** with a
      `Retry-After` header. `POST /v1/analyze` past 60/h from one address is still
      **429** (unchanged).
- [ ] **Library sync: the marks guard, the scan upload's ceilings, and two quota
      races** (branch `library`, audit 2026-09-07) — **API image only; no stack, no
      migration.**
      - `PUT /library/marks/doc` now guards on `base_rev` — the revision the writing
        device last received from the server — instead of on the device's own `rev`.
        `rev` counts a device's own mutations (the eraser commits one per pointermove),
        so the device with the most unmerged work always held the biggest number: a
        phone that pulled at rev 100 and then erased a passage offline overwrote, with a
        200 and no conflict, the three marks a shared iPad had pushed in between. A
        client that sends no `base_rev` keeps the old looser guard, so the app already
        on a phone goes on syncing across this roll.
        **Verify:** `PUT /v1/library/marks/doc` twice as one account —
        `{"score_id":"t","doc":"{}","rev":1,"base_rev":null}` → **200**, then
        `{"score_id":"t","doc":"{}","rev":99,"base_rev":null}` → **409** carrying the
        stored document. The same pair without `base_rev` is still 200/200.
      - `PUT /library/scans/{id}` reads its body into one buffer instead of a chunk
        list it then joins (the join made an at-cap body cost twice the 100 MB limit),
        and takes one of `TENTACLE_MAX_SCAN_CONCURRENT` slots (default **3**) before
        reading a byte, waiting up to `TENTACLE_SCAN_QUEUE_WAIT_S` (default **20 s**)
        and answering **429** past that. Nothing bounded concurrent uploads before, so
        a handful of parallel 100 MB PUTs from one signed-in account could take the
        whole 2 GB task — and with `DesiredCount: 1` the whole API — down with an OOM.
        **Verify:** a normal scan upload still returns 200 with its byte count; four
        simultaneous large uploads answer 200/200/200 and 429 rather than killing the
        task (`aws ecs describe-tasks` shows no restart).
      - The two per-account storage quotas (2 GB of scans, 100 MB of marks) are now
        ordered by a per-user `pg_advisory_xact_lock`. Both were a SUM read before a
        row was written elsewhere, and a concurrent writer's row is invisible under
        READ COMMITTED, so N simultaneous uploads of different ids all read the same
        pre-write total and all passed — the ceilings were advisory.
        **Verify:** `GET /v1/library/scans` `used_bytes` for a heavy account stays at
        or below `quota_bytes`.
      - A scan's index row is now written inside the transaction the S3 upload has to
        survive, so a storage failure rolls the row back and a failed commit deletes
        the object again. The old order wrote the object first, so a row that failed to
        land left a file nothing could find: account erasure drives deletion off those
        rows and the task role has no `s3:ListBucket`.
        **Verify:** nothing to probe directly — it is a failure-path ordering change.
        After the roll, upload and delete one scan and confirm `GET /v1/library/scans`
        no longer lists it.
      - `rev` on `PUT /library/shelf` and `PUT /library/marks/doc` is bounded
        (0 … 2,000,000,000), so a value past the int4 column is a **422** instead of an
        unhandled 500. A stored `2147483647` would have wedged that account's shelf sync
        for good — the guard is strictly `<` and there is no DELETE route for a shelf.
        **Verify:** `PUT /v1/library/shelf` with `{"doc":"{}","rev":2147483648}` →
        **422** (today: 500).
      - `GET /library/{source}/{id}/musicxml` converts a source file that is not
        MusicXML instead of serving it verbatim under the MusicXML content type. Dormant
        on today's catalog (only PDMX is ingested), and live the moment The Session,
        KernScores or the music21 corpus is.
        **Verify:** nothing on the current catalog; if a folk/Humdrum source is ever
        ingested, its `/musicxml` body starts `<?xml` and contains `score-partwise`.

- [ ] **Search: cap the words one query can spend** (branch `library`, commit
      "library: cap the words a search query can spend", 2026-09-04 audit N001) —
      API image only, no stack or migration. `GET /library/search` is
      unauthenticated and its loosening retry costs O(n^2) in the word count, so a
      single GET with 800 junk words burned ~18 s of CPU on an uncancellable thread;
      `q` is now capped at 200 chars and only the first 12 words are searched.
      *Verify:* `Q=$(python3 -c 'print("+".join("zzq%d" % i for i in range(800)))'); curl -s -o /dev/null -w '%{http_code} %{time_total}\n' "https://api.jointentacle.com/v1/library/search?q=$Q"`
      → **422** immediately (was: 200 after many seconds of CPU), and an ordinary
      `?q=moonlight+sonata` still finds the sonata.

- [ ] **Import: don't parse an unbounded score on the request thread** (branch
      `library`, commit "library: skip scoring an import too big to parse",
      2026-09-04 audit N013) — API image only, no stack or migration.
      `POST /library/import` scored every upload with music21 inline, on FastAPI's
      default thread pool with no timeout: the .mxl guards admit 40 MB of
      decompressed XML, and a note-dense one wedges a worker (and can OOM the 2 GB
      task). The difficulty pass is now skipped for XML over 4 MB or more than
      `TENTACLE_LIBRARY_MAX_NOTES` (10k) notes — those pieces are hidden from
      search anyway, and `difficulty` is already nullable.
      *Verify:* a signed-in import of an ordinary part still comes back with a
      `difficulty` band; a huge orchestral .mxl imports promptly with
      `"difficulty": null` instead of hanging the request.

- [ ] **Abuse reports now reach a human** (branch `community`, commit "community:
      make abuse reports reach a human", 2026-09-04 audit N160) — API image roll
      only, no stack change, no migration. `INSERT INTO reports` was the table's only
      writer and the reporter's own GDPR export its only reader, so a child's report
      went nowhere and `reports.status` was never written by any code path. Now:
      filing one notifies the reported account's class owner (a new `report`
      notification kind), and an operator queue — `GET /community/reports` (open by
      default, with the reported text and its author) and `PATCH /community/reports/{id}`
      `{"status": "reviewed"|"actioned"|"dismissed"}` — is gated on a new
      **`TENTACLE_MODERATION_TOKEN`** (SSM SecureString + an `ecs.yaml` env line on
      the `infra` branch; see DEPLOY.md's env table). **Until that token is set the
      queue answers 404 and only the teacher notification is live** — set it, or
      accept that reports about accounts outside a classroom still reach nobody.
      Note: `content_filter`'s `blocklist.txt` was still the 18-line starter set it
      said it was; it has since been replaced (see the blocklist entry at the end of
      this queue), which ships in the same image.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' https://api.jointentacle.com/v1/community/reports`
      → **404** on the new image with no token (was **405**, the POST-only route), and
      **401** once the token is set; with the header it returns `{"reports":[...]}`.

- [ ] **Profile text goes through the content filter** (branch `community`, commit
      "community: filter the display name and bio too", 2026-09-04 audit N160) — API
      image only, no stack or migration. `content_filter.assert_clean` guarded post
      captions and comments and nothing else, so a display name and bio — which
      render on every class roster, practice board and byline — were unfiltered. Now
      `PATCH /community/me` (name + bio) and the display name a user TYPES at sign-up
      (`/register` and `/oauth/firebase`) go through it; a name supplied by the
      identity provider deliberately does not, so a real name can't lock anyone out
      of sign-in. The starter `blocklist.txt` this filtered against has since been
      replaced (see the blocklist entry at the end of this queue).
      *Verify:* a signed-in `PATCH /v1/community/me` with `{"bio":"sh1t at scales"}`
      → **400** "that bio contains language that isn't allowed in the community";
      `{"bio":"violinist"}` → **200** with the bio set.

- [ ] **Account deletion now erases the Firebase identity** (branch `community`,
      commit "community: erase the Firebase identity on delete", 2026-09-04 audit
      N010) — API image roll, **plus a new secret**; no stack template change beyond
      wiring the env var, no migration. `DELETE /community/me` erased every store we
      own and nothing at Google, so a deleted child's email address, password
      credential and linked Google identity stayed in Firebase Authentication
      indefinitely under a response that said `{"deleted": true}`. It now calls the
      Identity Toolkit `accounts:delete` admin endpoint, best-effort and logged like
      the other side stores. **No new Python dependency** — `google-auth` (already
      required for token verification) mints the access token and `httpx` makes the
      call.
      **What it needs from you:** a Firebase service-account key with the *Firebase
      Authentication Admin* role, in SSM as a SecureString, exposed to the task as
      `TENTACLE_FIREBASE_SERVICE_ACCOUNT` (add the env line to `ecs.yaml` on the
      `infra` branch — see DEPLOY.md § "Erasing the Firebase identity"). **Until that
      key is set the identity still survives deletion**; the only change is that the
      server now logs a warning naming the uid it left behind instead of leaving no
      trace. If it is decided not to set it, `apps/site/privacy.html`'s Retention
      paragraph needs to name the identity provider next to the transcription/AI
      processors, because today it does not.
      *Verify:* `curl -s https://api.jointentacle.com/v1/health` sha is this commit or
      later; then delete a throwaway Firebase-signed-in test account and confirm it is
      gone from the Firebase console's Authentication → Users list (it used to remain).

- [ ] **A school-consented student can reply in their own feedback thread** (branch
      `community`, commit "community: let a school-consented student reply",
      2026-09-04 audit N072) — API image only, no stack or migration. `POST
      /classrooms/{c}/assignments/{a}/comments` depended on `consented_user` — a
      PARENT's consent — while turn-in, done, runs and practice on the same
      assignment all use `classroom_user`. So the one population the school-consent
      route exists for, a class of under-13s their teacher approved, got 403 with
      `X-Consent-Required: parental_consent_required` when answering their own
      teacher: the private feedback loop ran one way only. Now `classroom_user`,
      which `classroom_user`'s own docstring already listed this route under.
      *Verify:* as an under-13 approved into a class, POST a comment on your own
      assignment → **200** (was **403**); a `pending` account in no class still 403.

- [ ] **Only a teacher account can grant school consent** (branch `community`,
      commit "community: need a teacher account to approve a student", 2026-09-04
      audit N074) — API image only, no stack or migration. Approving a join request
      is THE school-consent act: it stamps `users.school_consent_at`, permanently,
      and that unlocks classwork and the student model for the child in every class.
      `approve_member` gated on `_require_teacher` alone, i.e. the teacher ROLE in
      that class — so a co-teacher, who is whoever the owner promoted and may be a
      'student' account with `consent_status='pending'` (a child), could consent on
      another parent's behalf. It now also requires the approver's ACCOUNT role to be
      `teacher` with `consent_status='granted'`. Promotion to co-teacher is unchanged.
      *Verify:* promote a student-account member to co-teacher, then POST
      `/classrooms/{c}/members/{u}/approve` as them → **403** "only a teacher account
      can approve a student — ask the class owner"; the owner's approve still **200**.

- [ ] **The multipart turn-in's numbers are bounded** (branch `community`, commit
      "community: bound the turn-in's numeric form fields", 2026-09-04 audit N073) —
      API image only, no stack or migration. `POST
      /classrooms/{c}/assignments/{a}/submissions` took `duration_s`, `notes_hit` and
      `notes_total` as bare `Form(None)`, while the JSON twin of the same columns
      (`AssignmentRunIn`) has always had `ge`/`le`. So any student could turn in
      `duration_s=inf`, get a 200, and make every teacher's `GET .../progress` 500 for
      ever — `ValueError: Out of range float values are not JSON compliant` out of
      JSONResponse — with no route to delete a single take. The form now carries the
      same bounds (and `max_length` on the two piece strings).
      **This does not repair a row already stored.** If any live class has a poisoned
      take, find it with `SELECT id, assignment_id, user_id, duration_s FROM
      assignment_runs WHERE duration_s <> duration_s OR duration_s > 36000` and null
      the column.
      *Verify:* POST a take with `duration_s=inf` → **422** (was **200**), and that
      assignment's `/progress` still **200**.

- [ ] **Leaving or being removed takes the recordings with it** (branch `community`,
      commit "community: drop a leaver's recordings from the class", 2026-09-04 audit
      N144) — API image only, no stack or migration. `POST /classrooms/{c}/leave` and
      `POST /classrooms/{c}/members/{u}/deny` deleted only the `classroom_members`
      row. Nothing on the assignment tables keys off membership, so a child's
      turned-in audio stayed in a class they are no longer in: unreachable to them,
      still playable by the teacher through
      `GET .../submissions/{run_id}/audio`, and with no DELETE route for a submission
      anywhere in the API. Both handlers now drop that student's
      `assignment_recordings` for the class in the same transaction — the same trade
      the MAX_SUBMISSIONS_KEPT cap already makes, so scores, comments and practice
      (the teacher's record) are untouched. **Destructive on the departing student's
      audio only**, and only from the moment it is live.
      *Verify:* turn in a take as a student, leave the class, then
      `GET .../submissions/{run_id}/audio` as the teacher → **404** (was **200**);
      the same class's `/grades` still shows the score.

- [ ] **The last three open/over-broad community reads are closed** (branch
      `community`, commit "community: close the last open community reads",
      2026-09-04 audit N075/N077, N145, N146) — API image only, no stack or
      migration. Commit 5d6835fd made profiles, search and the boards sign-in-only;
      three reads it did not reach:
      (a) `GET /community/users/{u}/repertoire` had **no auth dependency at all** —
      the pieces a named child is practising, with the client-supplied
      `musicxml_url`s, served to the open internet, and 404-for-an-unknown-handle
      made it a username oracle. Now `Depends(current_user)`, like `get_profile`.
      (b) `GET /community/users?q=` did not escape LIKE wildcards, so `q=%` returned
      the first 50 age-gated accounts ordered by username — the directory the
      route's own docstring exists to forbid. `%`/`_`/`\` are now escaped with
      `ESCAPE '\'`.
      (c) `GET /community/studios/live` was anonymous and ran 1-2 extra queries per
      live room on a POOL_MAX=6 pool. Now `Depends(current_user)` (the app only ever
      calls it with a token, and behind a disabled flag). **The per-row query
      fan-out is NOT fixed** — batching it is still open.
      *Verify:* unauthenticated `GET /v1/community/users/anna/repertoire` → **401**
      (was 200 or 404); signed-in `GET /v1/community/users?q=%25` → `{"users":[]}`;
      unauthenticated `GET /v1/community/studios/live` → **401**.

- [ ] **The sign-up brake is charged to sign-ups, not sign-ins** (branch `community`,
      commit "community: charge the sign-up brake to sign-ups", 2026-09-04 audit
      N078) — API image only, no stack or migration. `/oauth/firebase` and
      `/oauth/google` both `_rate_record`ed register's 20/hour per-IP budget on
      **every** call, returning users included. `/oauth/firebase` is the only sign-in
      path once `TENTACLE_FIREBASE_PROJECT_ID` is set (`/register` is closed), and a
      school is one egress IP — so on the brief's primary deployment, shared iPads
      behind a NAT, the 21st student to sign in within the hour got `429 too many
      attempts — wait a bit and try again` with a Retry-After of up to an hour and
      nothing to tell the teacher why. The `_rate_check` still runs on every call;
      the record now happens only on the new-account branch, or when the token fails
      to verify (so junk still can't be hammered for free).
      *Verify:* sign the same returning account in 25× from one IP → all **200** (the
      21st used to be **429**); 25 junk `id_token`s from one IP still ends in **429**.
      `TENTACLE_REGISTER_MAX` / `TENTACLE_REGISTER_WINDOW_S` still tune the budget.
- [ ] **Deep report: grade timing against the click, and say which way you leant**
      (branch `karaoke`, commit "karaoke: grade timing against the click the take was
      played to", 2026-09-06) — API image only. Ken's ruling on the two-definitions
      split: the deep report and the on-screen score must answer the same question.
      New optional form field on `POST /v1/analyze`, **`click_bpm`** — the metronome
      tempo a live take was clocked at, which the app could not previously tell the
      server at all (PlayAlong's tempo is a slider that overrides the score's own
      marking). When present, per-note `timing_ms_off` is measured against that grid
      instead of the tempo fitted to the take; the fitted tempo still sizes the search
      windows. Absent — every upload, and any older client — grades exactly as today,
      so this is self-resolving across the deploy gap. Adds `timing_bpm` to the report
      (the grid timing was measured against) and `analysis.timing_tendency_ms` (signed
      mean ms off the beat), which turns the rhythm cue from "practise with the
      metronome" into "you ran ahead of the beat (~130 ms early) — listen to the
      metronome rather than leading it".
      *Verify:* `POST /v1/analyze` with a live take + `click_bpm=<the run's tempo>` →
      `timing_bpm` equals it, and a take played evenly but faster than the click has
      NEGATIVE `timing_ms_off` growing through the piece. The SAME take posted without
      `click_bpm` returns `timing_bpm == tempo_bpm` and today's timings — that pair is
      the whole check. `analysis.timing_tendency_ms` is present and signed.

- [ ] **Auth brakes count the attempt they admit** (branch `community`, commit
      "community: reserve the rate-limit slot up front", 2026-08-25 audit P042) —
      API image only, no stack or migration. The guessing brakes checked the cap
      and recorded the attempt in two separate lock acquisitions, so N concurrent
      requests all read the same under-the-cap count before any of them recorded:
      a burst bought one guess per request instead of eight in total, on login,
      verify-email and class-code join. `_rate_reserve` now does both under one
      lock and a correct password/code/code-hit refunds its slot, so a legitimate
      caller is still never charged. No API change.
      *Verify:* 200 parallel `POST /v1/community/login` with a wrong password for
      one username → at most `TENTACLE_LOGIN_MAX_FAILS` (8) come back **401** and
      the rest **429** (was: all 200 of them 401); the right password then still
      signs in once the window passes, and a first correct password never counts.

- [ ] **A block closes the studio too** (branch `community`, commit "community:
      shut a blocked visitor out of the studio", 2026-08-25 audit P078) — API image
      only, no stack or migration. `_can_view_studio` returned True for
      `visibility='public'` without consulting the block list, so someone you had
      blocked could still browse to your room in `/studios/live`, join it, sit on
      the roster and post comments — the one surface where a block was not
      symmetric. The check now runs before visibility, so it closes the public room
      in both directions; `friends`/`private` rooms are unaffected.
      *Verify:* with anna blocking ben, a signed-in `POST
      /v1/community/studios/anna/join` as ben → **403** (today: 200 while anna's
      room is public), `GET /v1/community/studios/live` as ben omits anna, and
      after `DELETE /v1/community/users/ben/block` the join is **200** again.

- [ ] **Moderation gate reaches the surfaces that are on** (branch `community`,
      commit "community: filter studio and classroom text too", 2026-08-25 audit
      P028) — API image only, no stack or migration. `content_filter.assert_clean`
      guarded only the post caption and post comment — both behind the
      off-by-default feed — so the free text that ships enabled went in unfiltered:
      studio room comments, class Stream announcements and the assignment feedback
      thread. All three now go through the same gate (400 with the usual message).
      *Verify:* signed in, `POST /v1/community/studios/<a live owner>/comments` with
      a blocklisted word → **400** "contains language that isn't allowed" (today:
      200); an ordinary comment is still **200**, and the same for
      `POST /v1/community/classrooms/{id}/posts` and
      `POST /v1/community/classrooms/{id}/assignments/{aid}/comments`.

- [ ] **Part download quotes the stored filename** (branch `community`, commit
      "community: quote the part's filename in the header", 2026-08-25 audit P088)
      — API image only, no stack or migration. The attachment download
      interpolated `assignment_attachments.filename` straight into
      `Content-Disposition` and the upload only stripped/truncated it, so a name
      carrying a `"` or a control character could close the quoted parameter and
      have the rest read as more header. The header is now built from a scrubbed
      ASCII fallback plus the RFC 5987 `filename*` form (existing rows included).
      *Verify:* `GET /v1/community/classrooms/{id}/assignments/{aid}/attachment` as
      a class member → `Content-Disposition: inline; filename="<name>";
      filename*=UTF-8''<name>` and the PDF still opens; an ordinary name is
      unchanged from today's.

- [ ] **Device tokens must be APNs-shaped** (branch `community`, commit
      "community: require a real shape for a device token", 2026-08-25 audit P089)
      — API image only, no stack or migration. `POST /community/push/register`
      accepted any 8-512 character string and `push._send_batch` interpolates it
      into the APNs request path, so a stored token carrying `/`, `?` or `..` was a
      caller-chosen URL against Apple's host. Registration now requires 64-200 hex
      characters (what iOS actually hands over) and the send skips any legacy row
      that doesn't match, rather than requesting it.
      *Verify:* signed in, `POST /v1/community/push/register` with
      `{"token":"../../x"}` → **422** (today: 200 and the row is stored); the real
      app's 64-hex token still registers **200** and push still arrives.

- [ ] **A new assignment comes back with its own id** (branch `community`, commit
      "community: echo the new assignment's id", 2026-08-25 audit P053) — API image
      only, no stack or migration. `POST /classrooms/{id}/assignments` answered with
      the whole class and nothing to say which row it had just written, so the app
      attached a PDF part to `assignments[0]` — "the newest one" — which is another
      teacher's assignment as soon as two are posted at the same moment. The
      response now carries `assignment_id` alongside the class; the client falls
      back to the old guess against an older server, so this is additive.
      *Verify:* `POST /v1/community/classrooms/{id}/assignments` as the teacher →
      the body has an `assignment_id` matching the new row in `assignments[]` (and
      not the classroom's own `id`); posting two in a row gives two different ones.
- [ ] **Community: a real blocklist behind `content_filter`** (branch `community`,
      commit "community: replace the starter word blocklist", 2026-09-06) — API image
      only, no stack or migration. `blocklist.txt` was the 18-word starter set the file
      itself said to replace before real scale: on a child-facing classroom feed it
      caught almost no racial, homophobic, transphobic or ableist slur and nothing
      sexual. It is now ~330 terms — the single-word entries of the MIT-licensed
      LDNOOBW `en` list, minus a documented set of removals that are ordinary words in
      a music app (`cum` — "Cum Sancto Spiritu"; `fingering`; `scat`; `negro`, as in
      "Negro spirituals"; `hooker`; `hardcore`; `wop`, since doo-wop tokenizes to
      doo + wop), plus the slurs and inflections that list omits. The matcher is
      untouched — still whole-word after leet/repeat normalization, so "classical" and
      "Scunthorpe" still pass — and the same gate covers display name, bio, caption and
      comment.
      *Verify:* on a scratch account, `PATCH /v1/community/me` with
      `{"bio":"you are a retard"}` → **400** "that bio contains language that isn't
      allowed" (today **200** — the term is not in the starter list), and
      `{"bio":"scat singing over the changes"}` → **200** with the bio set (the
      curation must not swallow music vocabulary).

- [ ] **Community: the data export matches what deletion erases** (branch `community`,
      commit "community: export what the erase destroys", 2026-09-06) — API image
      only, no stack or migration. `GET /community/me/export` returned 13 collections
      from the community DB while `DELETE /community/me` empties five databases: a
      player who asked for a copy of their data got their feed and none of their
      classwork, practice model, lesson transcripts, annotations or scans, and a
      player who asked for erasure lost all of it. The bundle now also carries the
      classroom half (memberships, classes owned, class posts, assignments authored,
      done/practice/runs/recordings/feedback thread), studios and presence, the
      notification inbox, sessions and devices by timestamp, the reporter's own note
      on reports they filed, and the four side stores (student model, analytics,
      lesson jobs, library marks/shelf/scans/imports). Recordings, PDFs, MusicXML,
      annotation docs and practice-session payloads are listed with size + a
      `download` path, not inlined; every collection is capped at 5,000 rows with
      whatever was cut named in `truncated`. Credentials and other people's text stay
      out — the bundle's own `notes` says so. Read-only: no schema or write path moved.
      *Verify:* a signed-in `GET /v1/community/me/export` → 200 with top-level
      `notes`, `truncated`, `student_model`, `analytics_events`, `lessons`, `library`,
      `notifications`, `assignment_runs` and `classroom_memberships` keys (today: none
      of them), `profile` still without `pass_hash`/`pass_salt`, and every
      `assignment_recordings[]` entry carrying `download` and no `audio`.
      Note: this reads the student/analytics/lessons/library databases on their own
      connections. On a deployment where one is unconfigured the endpoint still
      answers 200 with that section empty, and logs one exception per call — the same
      behaviour account deletion already has.

### Can't tell from git — confirm, don't guess

Stacks, migrations and task config leave no trace in the image's commit history.
Each commit named here *is* an ancestor of `000fa470`, which only means the code
that reads the resource shipped — not that the resource was ever created. The
`aws` calls are read-only `describe`/`head` inspections; stacks are named
`tentacle-*` (`aws cloudformation describe-stacks --query 'Stacks[].StackName'`
lists them).

- [ ] **CFN `storage.yaml` — private user-scans bucket** (`4d9f7815`, PR #764).
      Creates `jointentacle-user-scans` (private, API-only — deliberately NOT on
      the CDN). It was meant to land before the image roll, and that image is now
      live — so if the bucket was never created, scan sync has been failing into a
      missing bucket ever since.
      *Confirm:* `aws s3api head-bucket --bucket jointentacle-user-scans` — exit 0
      means it exists, 404 means this stack update never ran.
- [ ] **CFN `ecs.yaml` — scans-bucket wiring + `LessonsAllowlist` / `LessonsEnabled`**
      (`4d9f7815`, `70a57930`, + the `LessonsEnabled` param). Ken decided Lessons
      goes on for **everyone**, not just an allowlist, so deploy with
      `LessonsEnabled=1` and leave `LessonsAllowlist` empty — the global switch makes
      the allowlist irrelevant. Then roll the service; env injects at task start, so
      the stack update on its own changes nothing.
      **Spend:** every run calls two PAID providers (transcription + AI summary), and
      `TENTACLE_LESSON_DAILY_MAX` (12/day) + `TENTACLE_LESSON_MONTHLY_MINUTES`
      (600/month) are enforced **per account** — nothing caps the total bill, so cost
      now scales with the number of active accounts. Roll back by redeploying with
      `LessonsEnabled=''` and rolling the service again.
      *Confirm:* `GET /v1/lessons/enabled` returns `{"enabled":true}` for any signed-in
      account (that reads the running task's env, so it settles it), and the Lessons
      tile appears in Studio.
- [ ] **DB migrations `0006_user_shelf.sql` + `0007_user_scan_files.sql`** —
      `migrate status`, then `up` (advisory lock makes it safe alongside a roll).
      *Confirm:* `DATABASE_URL=<prod, from SSM /tentacle/database-url> python -m app.migrate status`
      lists them as applied. The image that needs them is live, so if they are still
      pending, the shelf and scan endpoints are querying tables that don't exist.
- [ ] **Migration file renamed: `0002_user_scores_dedup.sql` → `0008_`** (two
      branches had both taken `0002`; the runner keys on the full stem, so the
      number never collided — this just makes the numbering honest). If the DB
      already ran it as `0002_…`, the next `migrate up` re-runs it under the new
      stem — a no-op (`IF NOT EXISTS` throughout) — and the old `0002_user_scores_dedup`
      row in `schema_migrations` simply stays behind as history. Nothing to do
      beyond a normal `migrate up`; do NOT stamp by number.
      *Confirm:* `migrate status` lists `0008_user_scores_dedup.sql` (as pending
      until the next `up`).
- [ ] **APNs push delivery — config, not code** (`TENTACLE_APNS_*`, see
      DEPLOY.md § Push notifications). Until the key/ids are in SSM and on the
      task, the notification *inbox* works but lock-screen push is a silent
      no-op. Needs a paid Apple developer membership.
      *Confirm:* `aws ssm get-parameters-by-path --path /tentacle --query 'Parameters[].Name'`
      (names only, no values) shows the APNs entries, **and**
      `aws ecs describe-task-definition --task-definition <the live one> --query 'taskDefinition.containerDefinitions[0].secrets'`
      shows them injected — SSM alone is not enough, env binds at task start.
- [ ] **CFN `db-analytics.yaml`** (`53d9176a`) — dedicated analytics Aurora,
      explicitly "not yet deployed"; until then analytics rides the shared DSN
      (a no-op fallback, not broken). Deploy when analytics volume warrants it,
      then repoint `/tentacle/analytics-database-url` in `ecs.yaml`.
      *Confirm:* the analytics stack is absent from
      `aws cloudformation describe-stacks --query 'Stacks[].StackName'`.

### Shipped — in the live image, nothing to do

Kept so nobody redeploys them. Each is an ancestor of `000fa470`.

- [x] **API image batch through 2026-08-21** — library scan pages against the
      account (`65b9afb7`, `8ad1d1bf`, PR #761), community owner adult flag
      (`eef334b8`), analytics constant-time admin token compare (`e4348910`),
      rate-limited class-code joins (`6a0ebc8e`), per-caller idempotency cache
      (`0214886b`), library shelf sync (`c0953338`, PR #725), leaderboard Monday
      reset (`78fcfccd`), library scoring fixes (`7a383bde`), calibration harness
      (`a6975588`), First Songs (`9668bd31`).
- [x] **/analyze DoS guards** (`8f103fe9`) — soundfile decode cap and
      `MAX_SCORE_BEATS`.
- [x] **Privacy/authz fixes from the 2026-08-25 audit** (`9bd80c20`, PR #796) —
      account deletion commits the student/analytics erases, `/logout` disables the
      caller's device-token row, deleting a class is owner-only.
- [x] **Student-model timestamp validation** (`f86c8255`, PR #798).
- [x] **Student-model request bound + erasure gap** (`a57c7ea2`) — 6 MB body
      ceiling on `POST /student/sessions`, `student_rebuild_jobs` erased with the
      account.
- [x] **Request-body ceiling + ffmpeg demuxer guard** (`ce3b097d`, `c015f68f`) —
      the pure-ASGI body ceiling and the playlist/concat/SDP refusal.
- [x] **Lesson upload demuxer guard** (`35552345`) — `POST /lessons/process`
      refuses an M3U/concat/SDP body before the paid providers run.

## Keeping this file honest (both Claudes, both humans)

- **About to work the list?** Re-derive it first — `curl /v1/health` for the sha,
  then `git merge-base --is-ancestor <commit> <sha>` per item — and fix the Queue
  heading to the sha you just read. This file went a fortnight without that: seven
  shipped items still sat unticked, which buried the one that really was dark — the
  anonymous-search fix — behind eight entries that needed nothing or could not be
  judged at all.
- **Ancestry only judges the image.** A stack deploy, an applied migration and an
  SSM value are not commits in it, so those items keep a *Confirm* line instead of
  a *Verify* one and belong in "Can't tell from git" until someone runs it. Never
  delete one because its commit looks live.
- **Merging a PR that touches `apps/server/` or `infra/aws/`?** Add one line under
  "Dark": what it is, its commit/PR, and a one-line *Verify* probe. (Ken's side
  does this at PR time — it's part of shipping the change.) Append the entry to the
  Dark section itself — above `### Can't tell from git` — never to the end of the
  file: the end of the file is inside "Shipped", whose header tells the deployer to
  stop reading, and twenty dark entries once sat there under a header that called
  them live. Do **not** add a sentence summarising how many items are pending.
  Prose counts go stale on the very next merge, and the deployer who believes one
  stops early.
- **Just deployed?** Move what went live to "Shipped" with its sha, run its
  *Verify* line, and update the Queue heading with the `sha` from `/v1/health`. If
  you deployed only part of an item (e.g. image but not a stack), say so on the
  item rather than moving it.
- Probes above are read-only `curl`s against prod, or read-only `aws describe`/
  `head` calls — always safe to run.
