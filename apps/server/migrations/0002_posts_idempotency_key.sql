-- Dedup guard for posts: a double-submit (a retried POST /posts carrying the same
-- Idempotency-Key) must not create a second post.
--
-- idempotency_key is the natural key here — a post has no content-based one (two
-- identical "nice practice!" posts are both legitimate), so the key the client sends
-- is what identifies "the same submit". The handler stores it and the partial unique
-- index below rejects a second insert with the same (user_id, key); the handler
-- catches that and returns the post that already exists. Keyless posts (older clients)
-- keep a NULL key and are unconstrained — the idempotency middleware still covers the
-- common single-instance retry; this index is the cross-instance / race backstop.
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the runner's
-- session, so an unqualified name would not resolve here.
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_idempotency
    ON public.posts (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
