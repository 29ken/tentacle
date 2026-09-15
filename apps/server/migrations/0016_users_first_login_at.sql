-- A username reclaim must be judged on something Sign out cannot erase.
--
-- POST /register lets a fresh sign-up take over an UNVERIFIED username in place — the
-- "wrong email?" resubmit flow — as long as the row has never been used. "Used" was
-- read off live rows in `sessions`, and POST /logout deletes exactly that row. So an
-- unverified account that had signed in, built classes and collected students' work
-- became reclaimable again the moment its owner signed out: anyone who knew the
-- handle could register it with their own password and inherit everything on it.
--
-- This column is stamped once, on the account's first successful /login, and never
-- cleared. /register refuses the reclaim while it is set.
--
-- Schema-qualified for the runner's empty search_path (see 0010).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS first_login_at TEXT;

-- Rows that exist before this runs never took the stamp, and the ones that matter are
-- exactly the ones that signed out before it existed: the stamp alone would leave
-- every used-but-unverified account reclaimable until its owner happened to sign in
-- again, which is the window this migration is closing. Sign out cannot erase what
-- the account did while signed in, so that is the evidence: a class it owns or
-- joined, a post, practice it mirrored, a repertoire entry, a studio, a push token,
-- a follow it made, a take it handed in — or a session still standing. Every one of
-- those needs a token, and /register mints none, so an untouched sign-up has no row
-- in any of them and stays reclaimable. `created_at` is the only date the row has;
-- the guard reads only whether the stamp is set, never when.
UPDATE public.users u SET first_login_at = u.created_at
WHERE u.first_login_at IS NULL AND (
       EXISTS (SELECT 1 FROM public.sessions s WHERE s.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.classrooms c WHERE c.owner_id = u.id)
    OR EXISTS (SELECT 1 FROM public.classroom_members m WHERE m.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.posts p WHERE p.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.practice_minutes pm WHERE pm.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.practice_state ps WHERE ps.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.repertoire r WHERE r.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.studios st WHERE st.owner_id = u.id)
    OR EXISTS (SELECT 1 FROM public.device_tokens d WHERE d.user_id = u.id)
    OR EXISTS (SELECT 1 FROM public.follows f WHERE f.follower_id = u.id)
    OR EXISTS (SELECT 1 FROM public.assignment_runs ar WHERE ar.user_id = u.id)
);
