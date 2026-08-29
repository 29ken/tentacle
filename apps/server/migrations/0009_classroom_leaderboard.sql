-- The class practice board: a class's students ranked by this week's practice
-- minutes, readable by its members (GET /community/classrooms/{id}/leaderboard).
-- Whether it's shown is the teacher's call, kept on the class and on by default.
--
-- Schema-qualified for the same reason as 0008: 0001_initial (a pg_dump) resets
-- search_path to '' for the runner's session, so an unqualified name would not
-- resolve here.
ALTER TABLE public.classrooms ADD COLUMN IF NOT EXISTS show_leaderboard BOOLEAN NOT NULL DEFAULT TRUE;
