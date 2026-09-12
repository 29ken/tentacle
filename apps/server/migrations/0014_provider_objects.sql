-- The transcription provider ledger (lessons DB) — see app/lessons/retention.py.
--
-- Every URL Gladia hands the lesson pipeline (the uploaded audio, the transcription)
-- is written here before it is used and deleted only when the provider has confirmed
-- the DELETE. Whatever is still here belongs to a process that died mid-lesson or a
-- DELETE the provider refused, and the sweep at boot / on each new job goes back for
-- it. Before this table a Spot reclaim mid-poll left a recording at the provider that
-- nothing could ever name — the one asterisk on "deleted after processing".
--
-- The app's own init_db creates it too (lessons/db.py); this file is the path that
-- reports failure, so run it rather than relying on boot. Schema-qualified for the
-- runner's empty search_path (see 0012).
CREATE TABLE IF NOT EXISTS public.provider_objects (
    url        TEXT PRIMARY KEY,
    job_id     TEXT,
    created_at TEXT NOT NULL
);
