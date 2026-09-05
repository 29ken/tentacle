# Pending deploys — what's merged but not live

This file is the queue between "merged to `main`" and "running in production".
Ken doesn't operate AWS; **the collaborator deploys**. If you (or your Claude)
are about to redeploy anything, work through this file top to bottom — and tick
off / delete what you shipped afterwards so the queue stays truthful.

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
  `migrations/README.md` ("Adopting on the live DB"): `stamp` once, then `up`.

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

## Queue (as of 2026-08-21)

Last verified live deploy: between `9668bd31` (First Songs — confirmed live) and
`c0953338` (shelf — confirmed dark). Everything below is confirmed-or-likely dark.

- [ ] **CFN `storage.yaml` — private user-scans bucket** (`4d9f7815`, PR #764).
      Creates `jointentacle-user-scans` (private, API-only — deliberately NOT on
      the CDN). Deploy **before** the image roll; scan sync stores into it.
- [ ] **CFN `ecs.yaml` — scans-bucket wiring + `LessonsAllowlist` / `LessonsEnabled`**
      (`4d9f7815`, `70a57930`, + the new `LessonsEnabled` param). Ken decided Lessons
      goes on for **everyone**, not just an allowlist, so deploy with
      `LessonsEnabled=1` and leave `LessonsAllowlist` empty — the global switch makes
      the allowlist irrelevant. Then roll the service; env injects at task start, so
      the stack update on its own changes nothing.
      **Spend:** every run calls two PAID providers (transcription + AI summary), and
      `TENTACLE_LESSON_DAILY_MAX` (12/day) + `TENTACLE_LESSON_MONTHLY_MINUTES`
      (600/month) are enforced **per account** — nothing caps the total bill, so cost
      now scales with the number of active accounts. Roll back by redeploying with
      `LessonsEnabled=''` and rolling the service again.
      *Verify:* `GET /v1/lessons/enabled` returns `{"enabled":true}` for any signed-in
      account, and the Lessons tile appears in Studio.
- [ ] **DB migrations `0006_user_shelf.sql` + `0007_user_scan_files.sql`** —
      `migrate status`, then `up` (advisory lock makes it safe alongside a roll).
- [ ] **API image redeploy** (`./deploy.sh`) — ships everything on `main` since
      the last roll. Confirmed dark right now, newest first:
      - library **scan pages against the account** (`65b9afb7`, `8ad1d1bf`, PR #761) — needs the bucket + `0007` above
      - community: owner adult flag (`eef334b8`)
      - analytics: constant-time admin token compare (`e4348910`)
      - community: rate-limit class-code joins (`6a0ebc8e`)
      - community: per-caller idempotency cache (`0214886b`)
      - library **shelf sync — folders/names/order follow the account** (`c0953338`, PR #725) — needs `0006` above
      - analytics PR #765 (merged 2026-08-21)
      - *possibly also* (deploy point ambiguous — the sha stamp ends this class of guesswork):
        leaderboard Monday reset (`78fcfccd`), library scoring fixes (`7a383bde`),
        calibration harness (`a6975588`)
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' https://api.jointentacle.com/v1/library/shelf`
      → **401** (live, auth-gated) not **404** (old image); `/v1/health` sha matches your HEAD.
- [ ] **API image — /analyze DoS guards** (karaoke branch, merged 2026-08-26):
      caps the soundfile decode at the source (audio decompression bomb) and
      rejects crafted MusicXML beat spans (`MAX_SCORE_BEATS`) before anything
      sizes an array off them. Image roll only — no stack, no migration.
      *Verify:* POST a 1-note MusicXML with `<duration>400000000</duration>` to
      `/score/notes` → 400 "too long to analyze" (was: worker OOM).
- [ ] **Migration file renamed: `0002_user_scores_dedup.sql` → `0008_`** (two
      branches had both taken `0002`; the runner keys on the full stem, so the
      number never collided — this just makes the numbering honest). If the DB
      already ran it as `0002_…`, the next `migrate up` re-runs it under the new
      stem — a no-op (`IF NOT EXISTS` throughout) — and the old `0002_user_scores_dedup`
      row in `schema_migrations` simply stays behind as history. Nothing to do
      beyond a normal `migrate up`; do NOT stamp by number.
      *Verify:* `migrate status` lists `0008_user_scores_dedup.sql` (as pending
      until the next `up`).
- [ ] **Privacy/authz fixes from the 2026-08-25 audit** (`9bd80c20`, PR #796) —
      API image roll only; no stack change, no migration. Account deletion now
      commits the student/analytics erases (they were being rolled back) and
      additionally erases `lesson_jobs`, the library user tables and the scan
      objects in S3; `/logout` disables the caller's device-token row; deleting a
      class is owner-only.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' -X POST https://api.jointentacle.com/v1/community/logout`
      → **200** (the route accepts a bodyless call; it no-ops without a token), and
      `/v1/health` sha matches this commit or later.
- [ ] **Student-model timestamp validation** (`f86c8255`, PR #798) — API image
      roll only. Rejects a non-ISO `started_at` (422) instead of storing it and
      500ing on every later read; already-stored bad stamps now drop out of the
      date arithmetic instead of raising.
      *Verify:* a signed-in `POST /v1/student/sessions` with
      `{"started_at":"yesterday"}` returns **422**, not 201.
- [ ] **Community: class practice board + social reads locked down** (branch
      `community`, `f7ea6ab3` + `5d6835fd`) — **migration `0009_classroom_leaderboard.sql`**
      (`classrooms.show_leaderboard`, default on; the auto-init adds it too), then
      an API image roll. New `GET /community/classrooms/{id}/leaderboard` ranks a
      class's students by this week's minutes (members only; the teacher's switch is
      `PATCH /classrooms/{id}` `{"show_leaderboard": false}`). `GET /users` (search),
      `/users/{u}`, `/users/{u}/followers|following` and `/leaderboard` now need a
      bearer token; an empty search lists nobody (the "newest members" browse is
      gone); accounts not past the age gate (`consent_status != 'granted'`) are left
      off search and the public boards; `/me` gains a private `consent_status`.
      The client is forward-compatible — against the old image the class board just
      reads "not available yet" and everything else keeps working.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' https://api.jointentacle.com/v1/community/leaderboard`
      → **401** (was 200, anonymous), and `migrate status` lists `0009` as applied.

- [ ] **APNs push delivery — config, not code** (`TENTACLE_APNS_*`, see
      DEPLOY.md § Push notifications). Until the key/ids are in SSM and on the
      task, the notification *inbox* works but lock-screen push is a silent
      no-op. Needs a paid Apple developer membership. Unverified whether prod
      has this — check before assuming.
- [ ] **CFN `db-analytics.yaml`** (`53d9176a`) — dedicated analytics Aurora,
      explicitly "not yet deployed"; until then analytics rides the shared DSN
      (a no-op fallback, not broken). Deploy when analytics volume warrants it,
      then repoint `/tentacle/analytics-database-url` in `ecs.yaml`.

- [ ] **Student-model request bound + erasure gap** (branch `student-model`) —
      API image only, no stack or migration. `POST /student/sessions` now refuses
      a body over 6 MB: a Content-Length check rejects it **before** the JSON is
      parsed (413), and an aggregate cap on the parsed model catches a chunked
      upload (422). The old `MAX_ANALYSES=20` bounded the analysis *count*, not
      its size, so twenty free-form dicts could still be hundreds of MB on a
      2 GB task. Also adds `student_rebuild_jobs` to the account-erasure table
      list — its rows carry `user_id`, so an erased account was still named there.
      **Verify:** an ordinary session still ingests —
      `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://api.jointentacle.com/v1/student/sessions -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d '{"duration_minutes":5}'`
      → **201**; and an oversized one is refused before it is read — the same call
      with `-H 'Content-Length: 99999999'` → **413**.

- [ ] **Request-body ceiling + ffmpeg demuxer guard** (branch `karaoke`, commits
      "karaoke: never let ffmpeg open what an upload names" + "karaoke: refuse an
      oversize body before it spools", 2026-08-27 audit pass 2) —
      API image only, no stack or migration. A pure-ASGI middleware refuses a request
      whose body is over its route's ceiling BEFORE Starlette spools it to /tmp
      (`/analyze` = audio cap + score cap + 1 MB; `/score/notes` and `/library/import`
      = score cap + 1 MB; everything else `TENTACLE_MAX_BODY_MB`, default **100**,
      which must stay above the 80 MB lesson upload). ffprobe/ffmpeg refuse
      playlist / concat / SDP uploads and run with `-protocol_whitelist file,crypto,data`;
      the score/audio temps are cleaned up on the 413 path; an empty score is a 400.
      *Verify:* `curl -s -o /dev/null -w '%{http_code}' -X POST https://api.jointentacle.com/v1/analyze -H 'Content-Type: multipart/form-data; boundary=x' -H 'Content-Length: 999999999'`
      → **413** at once (was: the connection sat open while the body spooled); a
      normal take still grades.

- [ ] **Lesson upload demuxer guard** (branch `studio`, commit "studio: refuse
      playlist uploads on the lesson path", 2026-08-27 audit pass 2) — API image
      only, rides on the karaoke `media_guard` entry above. `POST /lessons/process`
      refuses an M3U/concat/SDP body with a 400 before the paid providers run; the
      video→audio strip probes the container first and runs ffmpeg with
      `-protocol_whitelist file,crypto,data`.
      *Verify:* a signed-in `POST /v1/lessons/process` with a file whose first line
      is `#EXTM3U` → **400** "playlist"; a real `.m4a` still returns a `job_id`.

- [ ] **Profile-edit column allowlist** (branch `community`, commit "community: spell
      out the columns PATCH /me may write", 2026-08-28 audit pass 2 rank 31) — API
      image only; defence-in-depth, no behaviour change. The UPDATE's SET list is now
      intersected with an explicit set of four columns instead of relying on the
      model ignoring unknown keys.
      *Verify:* a signed-in `PATCH /v1/community/me` with `{"bio":"x","xp":999999}`
      → **200** with `bio` set and `xp` unchanged.

- [ ] **Ornaments follow the bar's accidentals** (branch `karaoke`, commit "karaoke:
      spell ornaments with the bar's accidentals") — API image only, no stack or
      migration. Affects the LISTEN preview's note stream (`?ornaments=1`) only;
      grading still sees one note per written ornament, so no report changes.
      A trill/mordent/turn used to take its auxiliary from the key signature alone,
      so a bar that had already sounded an E-flat still trilled D against E natural.
      *Verify:* `GET /v1/scores/<a piece with a trill after a bar accidental>/notes?ornaments=1`
      → the ornament's auxiliary carries the bar's accidental (e.g. `E-4`, ~311.1 Hz,
      not `E4`/329.6); the same call without `ornaments=1` is unchanged.
- [ ] **Listen preview: trills paced by the clock, grace notes sound** (branch
      `karaoke`, commit "karaoke: pace trills by the clock and sound grace notes",
      2026-08-29) — API image only. `?ornaments=true` used to spell a trill out as
      fixed 32nds (at a slow tempo, a 3-notes-a-second wobble); it now runs at ~0.08 s
      a note whatever the tempo. Grace notes (zero-length from music21, so they never
      sounded — and in the GRADED stream they sat on their main note's beat and stole
      its onset) now take their time from the note they lean on when listening, and
      are left out of the graded stream.
      *Verify:* `GET /v1/library/<source>/<id>/notes?ornaments=true` on a slow piece
      with a trill (e.g. the BWV 1001 Adagio) → the trill's notes each have
      `duration_beats * 60 / tempo_bpm ≈ 0.08`; without `ornaments=true` the response
      has **no** `duration_beats: 0` notes (was: one per grace note).

- [ ] **Deep report: a rushed passage reads rushed** (branch `karaoke`, commit
      "karaoke: anchor note timing on the played entry, not the grid", 2026-09-05) —
      API image only. Per-note `timing_ms_off` (the annotated sheet's stem colours)
      and the rhythm score were taken from the onset NEAREST each note's grid
      position. Once a player drifts, that grid stops describing the audio, and the
      detector's spurious mid-note onsets (bow changes, string crossings) sit closer
      to it than the real attacks — so a deliberately rushed scale came back with
      blue, purple and uncoloured stems mixed together and rhythm 94.6 where the
      quick score was right. Timing is now anchored on the pitch-warped entry the
      pipeline already computes (all 11 rushed notes read early; rhythm 69.7), and
      `fit_tempo_from_onsets` refuses a tempo the played entries contradict (it read
      an accelerating take 8% fast, and halved one real take's tempo outright).
      *Verify:* `POST /v1/analyze` with a take that holds tempo and then rushes
      (`auto_tempo=true`) → every note in the rushed passage has a NEGATIVE
      `timing_ms_off` and the values grow through the passage; `rhythm_score` sits
      well below 90. On a steady take, `notes[].timing_ms_off` stays within ±50 and
      `rhythm_score` is unchanged from today's.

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
      Note: `content_filter`'s `blocklist.txt` is still the 18-line starter set it
      says it is; curating it is a separate, unshipped piece of work.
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
      of sign-in. Same starter `blocklist.txt` as before — still 18 words, still
      uncurated.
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

## Keeping this file honest (both Claudes, both humans)

- **Merging a PR that touches `apps/server/` or `infra/aws/`?** Add one line to
  the Queue: what it is, its commit/PR, and a one-line *Verify* probe. (Ken's
  side does this at PR time — it's part of shipping the change.)
- **Just deployed?** Tick off / delete what went live, run its *Verify* line,
  and update the "Last verified live deploy" line with the `sha` from
  `/v1/health`. If you deployed only part of the queue (e.g. image but not a
  stack), say so on the item rather than deleting it.
- Probes above are read-only `curl`s against prod — always safe to run.
