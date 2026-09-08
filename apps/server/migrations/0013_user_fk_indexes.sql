-- Index every foreign key that points at users(id), so deleting an account does not
-- sequential-scan the tables that reference it.
--
-- DELETE /me ends in `DELETE FROM users WHERE id = ?`, and Postgres then enforces each
-- referencing constraint. With no index leading with the referencing column that is one
-- sequential scan per table, and the request holds one of six pooled connections for the
-- whole of it — so at real table sizes a couple of concurrent erasures plus ordinary
-- traffic starve the pool. Every column below is either unindexed or sits SECOND in a
-- composite (likes' primary key is (post_id, user_id); the assignment tables' are
-- (assignment_id, user_id)), which a foreign-key check cannot use.
--
-- device_tokens already had an index on user_id, but partial (WHERE enabled = 1), so the
-- disabled rows — exactly the ones a long-lived account accumulates — were uncovered.
-- Replaced with a plain one under a NEW NAME: it serves the send path just as well, since
-- filtering enabled rows is cheap once the account's rows are found, and the rename is
-- what makes the replacement land. `CREATE INDEX IF NOT EXISTS idx_device_tokens_user`
-- matches on the name, so reusing it would silently keep the partial index on every
-- database that already has one.
--
-- Schema-qualified throughout: 0001_initial is a pg_dump that resets search_path to ''
-- for the runner's session, so an unqualified name would not resolve here.
--
-- app/community/db.py's init_db builds the same indexes, so a database created by the
-- app's boot-time auto-init ends up in the same place without this file. It is not a
-- statement-for-statement copy: the drop of the old partial index is spelled
-- `DROP INDEX IF EXISTS` there too, but unqualified, because init_db runs with the
-- app's search_path rather than the runner's empty one.

CREATE INDEX IF NOT EXISTS idx_likes_user ON public.likes(user_id);
CREATE INDEX IF NOT EXISTS idx_comments_user ON public.comments(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_actor ON public.notifications(actor_id);
CREATE INDEX IF NOT EXISTS idx_studio_comments_user ON public.studio_comments(user_id);
CREATE INDEX IF NOT EXISTS idx_studio_presence_user ON public.studio_presence(user_id);
CREATE INDEX IF NOT EXISTS idx_classroom_posts_author ON public.classroom_posts(author_id);
CREATE INDEX IF NOT EXISTS idx_assignments_author ON public.assignments(author_id);
CREATE INDEX IF NOT EXISTS idx_assignment_runs_user ON public.assignment_runs(user_id);
CREATE INDEX IF NOT EXISTS idx_assignment_done_user ON public.assignment_done(user_id);
CREATE INDEX IF NOT EXISTS idx_assignment_practice_user ON public.assignment_practice(user_id);
CREATE INDEX IF NOT EXISTS idx_assignment_comments_author ON public.assignment_comments(author_id);
CREATE INDEX IF NOT EXISTS idx_assignment_comments_student ON public.assignment_comments(student_id);
CREATE INDEX IF NOT EXISTS idx_assignment_attachments_uploader
    ON public.assignment_attachments(uploaded_by);

DROP INDEX IF EXISTS public.idx_device_tokens_user;
CREATE INDEX IF NOT EXISTS idx_device_tokens_user_id ON public.device_tokens(user_id);
