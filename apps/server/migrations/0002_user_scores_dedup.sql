-- Dedup guard for user_scores: a double-submit (the same MusicXML re-imported by the
-- same user, e.g. a retried POST /import) must not create a second row.
--
-- content_sha256 is the natural key: the SHA-256 of the stored xml. New imports carry
-- it and the partial unique index below rejects a second identical import; the handler
-- catches that and returns the row that already exists, so the import is idempotent.
-- Existing rows are grandfathered (content_sha256 stays NULL, and NULLs don't collide),
-- so this never fails on data that predates the column.
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the runner's
-- session, so an unqualified name would not resolve here.
ALTER TABLE public.user_scores ADD COLUMN IF NOT EXISTS content_sha256 TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_scores_dedup
    ON public.user_scores (user_id, content_sha256)
    WHERE content_sha256 IS NOT NULL;
