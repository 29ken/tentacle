-- The PAGES of an imported scan follow the account, not just the catalogue entry.
--
-- 0006 made the library's organisation sync — folders, filing, order, names — so a second
-- device showed the piece in the right folder and could not open it, because the PDF was
-- on the device that imported it. The bytes live in S3 (see app/library/scanstore.py for
-- why object storage rather than another BYTEA column); this table is the index over
-- them: who owns what, how big it is, and where it sits in the bucket.
--
-- It is also the authorisation. The bucket is private and every byte is served through
-- the API, so a scan is only ever handed back to the account whose row points at it.
--
-- Mirrors scanstore.init_db() — keep the two in step (see migrations/README.md).
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the runner's
-- session, so an unqualified name would not resolve here. (scanstore.init_db needs no
-- qualification — it runs on the app's own connection, with a normal search_path.)

CREATE TABLE IF NOT EXISTS public.user_scan_files (
    id          SERIAL PRIMARY KEY,
    -- Community user id (the owner). No FK: separate database.
    user_id     INTEGER NOT NULL,
    -- The client's scan id: the SHA-256 of the file's own bytes, which is also the
    -- library doc key and the annotation join key. Device-stable by construction, so the
    -- same PDF is the same row on every device the player signs in on.
    scan_id     TEXT NOT NULL,
    -- Where the object sits in the bucket. Stored rather than recomputed, so a future
    -- change to the key scheme cannot orphan what is already written.
    storage_key TEXT NOT NULL,
    bytes       INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);

-- One copy per (owner, scan) — copies are per-user on purpose, not deduplicated by hash
-- across accounts; scanstore.py explains why. Also the upsert's conflict target.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_scan_files_owner_scan
    ON public.user_scan_files (user_id, scan_id);
