-- A refused provider DELETE backs off instead of being retried on every sweep.
--
-- The ledger (0014) records every object the lesson pipeline puts at Gladia and the
-- sweep goes back for whatever a dead process or a refused DELETE left. A row the
-- provider keeps refusing — a URL on a host the key must not be sent to, an endpoint
-- that answers 405 — used to be retried on every new lesson for ever, and because
-- the sweep takes the oldest rows first, enough of them crowded every fresh leftover
-- out of the batch. `attempts` counts the refusals and `next_try_at` is when the row
-- is next due (NULL = now); retention.defer doubles the wait from ten minutes up to a
-- day. Existing rows read as never refused and due now, which is what they were.
--
-- lessons/db.init_db carries the same ALTERs for a database the auto-init built from
-- 0014's shape; this file is the path that reports failure. Schema-qualified for the
-- runner's empty search_path (see 0012).
ALTER TABLE public.provider_objects ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.provider_objects ADD COLUMN IF NOT EXISTS next_try_at TEXT;
