# Lessons feature — server setup

The **Lessons** feature (Studio → Lessons: record → transcribe → summarize) runs
its AI pipeline on the server. It needs the latest code, two Python deps, and two
API keys. Without them, `POST /lessons/process` returns a clean 503 (or the app
just spins). Follow these steps on the server, then restart it.

## 1. Get the latest code

The real-progress + no-more-infinite-loading fix lives on the **`studio`** branch
(merge its PR to `main` first if you deploy from `main`):

```bash
git fetch origin
git checkout main && git pull        # after the studio PR is merged
# — or, to test before the merge:  git checkout studio && git pull
```

Confirm the pipeline files are present:

```bash
ls apps/server/app/lessons/          # api.py jobs.py transcribe.py summarize.py …
```

## 2. Install the Python dependencies

The summary step needs the Gemini SDK (and the Anthropic SDK as an alternative);
both are in `requirements.txt` now:

```bash
cd apps/server
source .venv/bin/activate            # your existing venv
pip install -r requirements.txt      # pulls in google-genai + anthropic
```

## 3. Set the two API keys — and open the feature gate

Add these to `apps/server/.env` (git-ignored; `run.sh` loads it). Ken supplies the
key values:

```bash
GLADIA_API_KEY=<gladia key>          # speech-to-text (multilingual, code-switching)
GEMINI_API_KEY=<gemini key>          # summary + musical-term correction
```

**Keys alone are not enough.** Lessons is deferred pre-revenue and ships **off**:
`TENTACLE_LESSONS_ENABLED` is unset by default, and with it unset every account is
turned away *before* any paid work runs — `POST /lessons/process` answers 503 and
`GET /lessons/enabled` answers `false`, so the client hides the Studio entry point
entirely. This is the real cost gate; it is not affected by the keys above. Choose
one:

```bash
TENTACLE_LESSONS_ENABLED=1           # on for everyone (only with a budget behind it)
# …or, the usual choice while it is deferred:
TENTACLE_LESSONS_ALLOWLIST=12,34     # comma/space-separated ACCOUNT IDS (Ken's, demo)
```

In production these are ECS task env vars set in `infra/aws/ecs.yaml`, not `.env` —
and they inject at task **start**, so changing the parameter does nothing until the
service is rolled (see `PENDING_DEPLOYS.md`).

Optional overrides (defaults are fine):

```bash
# TENTACLE_LESSON_MODEL=gemini-2.5-pro   # higher-quality summaries
# TENTACLE_LESSON_MODEL_GEMINI=gemini-2.5-pro   # per-provider, wins over the above
# TENTACLE_LESSON_MODEL_CLAUDE=claude-opus-4
# TENTACLE_LESSON_SUMMARIZER=gemini      # or "claude" if using ANTHROPIC_API_KEY instead
# TENTACLE_MAX_LESSON_MB=80              # max upload size
```

**`TENTACLE_LESSON_MODEL` applies only to the provider whose family its id names**
(`gemini-…` → Gemini, `claude-…` → Claude); an id naming neither goes to the
primary provider alone. It used to go to every attempt, which quietly disabled the
fallback it was set alongside: with both keys configured, a pinned Gemini id was
sent to Anthropic the moment Gemini rate-limited, so the second provider 404'd on a
model it has never heard of and the lesson was reported as "all providers failed".

The consequence to know about: **a flat override whose id names the provider you
are NOT running is ignored, not sent** — set `GEMINI_API_KEY` and
`TENTACLE_LESSON_MODEL=claude-opus-4` and every lesson uses the Gemini default
instead. It is not silent: the server logs `TENTACLE_LESSON_MODEL=… names a
different provider than …` on each attempt it is dropped for, so grep the API log
if a pin looks like it did nothing. Use `TENTACLE_LESSON_MODEL_GEMINI` / `_CLAUDE`
to pin one provider outright; those win over the flat form and are never
reinterpreted.

## 4. Restart the server

Restart however you run it (`./run.sh`, systemd, Docker, your process manager) so
it reloads the new code + `.env`.

> **Run it as a single worker.** Job *records* are durable — they live in a
> Postgres table (`app/lessons/db.py`), so a restart no longer vaporises a lesson
> Gladia and Gemini have already been paid for, and any worker can answer a poll.
> What is still per-process is the **throttling**: the concurrency semaphore
> (`TENTACLE_MAX_LESSON_CONCURRENT`, default 3) and the analyze/library rate
> limiters are in-memory, so N workers multiply every ceiling by N. One `uvicorn`
> worker keeps the cost gates meaning what they say.

## 5. Verify it's live

Ask the endpoint that answers the gate, not one that only proves a router exists.
A 401 from `POST /lessons/process` is returned whether Lessons is on or off, so it
is not a success signal: it would have fired at every point during the setup above.

```bash
# Is the router deployed at all? 200 (with "enabled": false for an anonymous caller)
# means yes; 404 means the server is running old code — repeat step 1.
curl -s https://<server>/v1/lessons/enabled

# Is the gate open for the account that will use it? Needs that account's token.
curl -s -H "Authorization: Bearer <token>" https://<server>/v1/lessons/enabled
```

- `{"enabled": true}` for Ken's account → keys set, gate open, client will show the
  Studio tile. Good.
- `{"enabled": false}` with a valid token → the router is live but step 3's gate is
  not open for that account: `TENTACLE_LESSONS_ENABLED` is unset and the account id
  is not in `TENTACLE_LESSONS_ALLOWLIST` (in production, check the task actually
  restarted — env injects at task start).
- **404** → old code without the feature. Repeat step 1.

Then have Ken record a **short 1–2 minute clip** in the app. It should show a live
percentage (Uploading → Transcribing → Writing the summary → Done) and finish in
well under a minute.

## If a lesson still fails

The server prints the real reason — **check the logs** when a lesson is submitted:

- `set GLADIA_API_KEY` / `set GEMINI_API_KEY` → key missing from `.env` (or server
  not restarted after adding it).
- a Gladia/Gemini HTTP error → the key is invalid, out of quota, or the server
  can't reach the provider (network/egress).
- `google-genai SDK not installed` → step 2 didn't run in the active venv.
- **503 "lesson processing is currently unavailable", or no Lessons tile in Studio at
  all** → not an error in the pipeline: the feature gate from step 3 is shut for that
  account. The logs will say nothing, because nothing ran.
