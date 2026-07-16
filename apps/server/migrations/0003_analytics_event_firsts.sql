-- Analytics read-model: the first time each actor reached each event, computed
-- from the raw events table. Funnels (analytics/api.py FUNNELS) are counted over
-- this instead of scanning raw events per query.
--
-- An actor is a signed-in user; anonymous pre-signup events are stitched to the
-- user via the session that later signed in (MIN(user_id): deterministic if two
-- accounts ever shared a session). A session that never signs in is its own actor.
--
-- REFRESH MATERIALIZED VIEW public.event_firsts is a full recompute — idempotent.
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the
-- runner's session, so an unqualified name would not resolve here.
CREATE MATERIALIZED VIEW IF NOT EXISTS public.event_firsts AS
    WITH session_owner AS (
        SELECT session_id, MIN(user_id) AS user_id
        FROM public.events
        WHERE session_id IS NOT NULL AND user_id IS NOT NULL
        GROUP BY session_id
    )
    SELECT
        COALESCE('u:' || COALESCE(e.user_id, su.user_id)::text,
                 's:' || e.session_id) AS actor,
        e.name,
        MIN(e.server_ts) AS first_ts
    FROM public.events e
    LEFT JOIN session_owner su ON su.session_id = e.session_id
    WHERE e.user_id IS NOT NULL OR e.session_id IS NOT NULL
    GROUP BY 1, 2;
