-- The funnel read-model measures ACTIVATION from signup on, with no anonymous stitch.
--
-- event_firsts used to join an account's signed-in events to the anonymous events of
-- whichever session later signed in, keyed on a shared session id. The client
-- re-mints the session id on every account switch — deliberately, so a shared iPad can
-- never merge two children — so that join matched nothing, and the onboarding funnel
-- could never advance past its first stage. Ken's ruling (audit b3#90): drop the
-- stitch and measure activation (signup → onboarding_completed → practice_completed),
-- rather than build an explicit session hand-over across sign-in.
--
-- A materialized view's definition cannot be altered in place, so this drops and
-- recreates it — the data is derived, nothing is lost — and puts back the unique index
-- from 0012 that REFRESH ... CONCURRENTLY needs. The app's init_db creates the same
-- view for a fresh database; this file is the path for a database that has the old one.
-- Schema-qualified for the runner's empty search_path.
DROP MATERIALIZED VIEW IF EXISTS public.event_firsts;
CREATE MATERIALIZED VIEW public.event_firsts AS
    SELECT
        'u:' || e.user_id::text AS actor,
        e.name,
        MIN(e.server_ts) AS first_ts
    FROM public.events e
    WHERE e.user_id IS NOT NULL
    GROUP BY 1, 2;
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_firsts_actor_name
    ON public.event_firsts (actor, name);
