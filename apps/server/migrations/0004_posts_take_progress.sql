-- Sharing a take asynchronously: the tempo it was played at, and how it compares
-- with an earlier take of the SAME piece.
--
-- The differentiated thing Tentacle can post that a video platform can't is the
-- delta — "this passage now vs a month ago" — so a shared take carries the earlier
-- take's score/date alongside its own. Both columns are nullable: a plain text post
-- and a first-ever take of a piece have neither.
--
-- `progress` is JSON-in-TEXT rather than a column per field. Nothing queries or
-- joins on it (it is one card's presentation payload, read back whole and rendered),
-- and the alternative was six nullable columns for a single feature. The server does
-- NOT trust the client's blob: PostProgress (app/community/_shared.py) validates and
-- re-serializes it, so only known, bounded, numeric fields are ever stored — which is
-- also why this stays free of user free-text and needs no moderation surface.
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the
-- runner's session, so an unqualified name would not resolve here.
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS bpm INTEGER;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS progress TEXT;
