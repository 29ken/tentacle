-- The library's ORGANISATION follows the account, not the device.
--
-- Which pieces are on the shelf, the folders they are filed in, the hand-sorted order of
-- every view, and the names the player gave them lived only in the device's localStorage.
-- Signing in on a second device showed an empty, unsorted library. This is where the
-- account's copy goes. See app/library/shelfdb.py for why it is one row per user rather
-- than another slice of the practice_state blob.
--
-- Mirrors shelfdb.init_db() — keep the two in step (see migrations/README.md).
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the runner's
-- session, so an unqualified name would not resolve here. (shelfdb.init_db needs no
-- qualification — it runs on the app's own connection, with a normal search_path.)

CREATE TABLE IF NOT EXISTS public.user_shelf (
    -- Community user id (the owner), and the whole key: a player has one shelf. No FK:
    -- separate database.
    user_id     INTEGER PRIMARY KEY,
    -- The serialized ShelfDoc (JSON text). Opaque: the device owns the schema, so a
    -- client newer than this server round-trips fields it has never heard of.
    doc         TEXT NOT NULL,
    -- ShelfDoc.rev. Strictly monotonic per shelf; the write guard compares against it so
    -- two devices that both edited from the same rev cannot silently overwrite each
    -- other — the loser gets the winning document back and merges.
    rev         INTEGER NOT NULL DEFAULT 0,
    -- Size of `doc`, denormalised so a quota check is a read of one column.
    bytes       INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
