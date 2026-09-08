-- A unique index on the analytics funnel read-model, so its refresh can run
-- CONCURRENTLY.
--
-- Without one, the only refresh Postgres will accept is the plain form, which takes
-- ACCESS EXCLUSIVE on public.event_firsts and holds it for the whole recompute — a
-- full GROUP BY over every event ever ingested. That blocks every other reader of the
-- view for the duration, so an owner dashboard polling two funnels queues the second
-- read behind the first. REFRESH ... CONCURRENTLY takes EXCLUSIVE instead, which a
-- plain SELECT does not conflict with, and Postgres only allows it on a view carrying
-- a unique index over plain columns that covers every row.
--
-- (actor, name) is exactly the view's GROUP BY, so the index cannot fail to build.
--
-- Schema-qualified: 0001_initial (a pg_dump) resets search_path to '' for the
-- runner's session, so an unqualified name would not resolve here.
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_firsts_actor_name
    ON public.event_firsts (actor, name);
