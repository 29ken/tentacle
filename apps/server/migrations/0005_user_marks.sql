-- Annotations follow the ACCOUNT, not the device.
--
-- Marks lived only in the device's localStorage and file sandbox, so signing in on a
-- second device opened every piece blank. This is where the account's copy goes. See
-- app/library/marksdb.py for why they are their own rows rather than another slice of
-- the practice_state blob (per-score, hot, and far too large for that 6MB cap).
--
-- Mirrors marksdb.init_db() — keep the two in step (see migrations/README.md).
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the runner's
-- session, so an unqualified name would not resolve here. (marksdb.init_db needs no
-- qualification — it runs on the app's own connection, with a normal search_path.)

CREATE TABLE IF NOT EXISTS public.user_marks (
    id          SERIAL PRIMARY KEY,
    -- Community user id (the owner). No FK: separate database.
    user_id     INTEGER NOT NULL,
    -- The client's scoreId: "<source>:<ext_id>" for a catalog piece, or the content
    -- hash of an imported PDF. Device-stable by construction, which is what makes the
    -- same piece the same row on every device the player signs in on.
    score_id    TEXT NOT NULL,
    -- The serialized MarkDoc (JSON text). Opaque: the device owns the schema, so a
    -- client newer than the server round-trips fields this server never heard of.
    doc         TEXT NOT NULL,
    -- MarkDoc.rev. Monotonic per document; the write guard compares against it so a
    -- stale device cannot overwrite a newer document.
    rev         INTEGER NOT NULL DEFAULT 0,
    -- Size of `doc`, denormalised so the per-user quota is one SUM rather than a scan.
    bytes       INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);

-- One document per (owner, score). Also the upsert's conflict target.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_marks_owner_score
    ON public.user_marks (user_id, score_id);

-- The sync index read ("what changed since I last looked") is owner + time.
CREATE INDEX IF NOT EXISTS idx_user_marks_owner_updated
    ON public.user_marks (user_id, updated_at);
