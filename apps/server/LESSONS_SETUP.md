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

## 3. Set the two API keys

Add these to `apps/server/.env` (git-ignored; `run.sh` loads it). Ken supplies the
key values:

```bash
GLADIA_API_KEY=<gladia key>          # speech-to-text (multilingual, code-switching)
GEMINI_API_KEY=<gemini key>          # summary + musical-term correction
```

Optional overrides (defaults are fine):

```bash
# TENTACLE_LESSON_MODEL=gemini-2.5-pro   # higher-quality summaries
# TENTACLE_LESSON_SUMMARIZER=gemini      # or "claude" if using ANTHROPIC_API_KEY instead
# TENTACLE_MAX_LESSON_MB=80              # max upload size
```

## 4. Restart the server

Restart however you run it (`./run.sh`, systemd, Docker, your process manager) so
it reloads the new code + `.env`.

> **Run it as a single worker** (or move the job store to Redis/Postgres later).
> Lesson jobs are tracked in memory per process, so with multiple workers a poll
> can land on a worker that doesn't know the job. One `uvicorn` worker is fine.

## 5. Verify it's live

```bash
# Endpoint exists? Expect 401 (auth required), NOT 404 (feature missing / old code).
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<server>/lessons/process
```

- **401** → the Lessons router is deployed. Good.
- **404** → the server is running old code without the feature — repeat step 1.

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
