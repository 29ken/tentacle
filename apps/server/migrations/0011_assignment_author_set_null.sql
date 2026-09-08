-- An assignment belongs to the CLASS, not to the person who typed it.
--
-- assignments.author_id was NOT NULL REFERENCES users(id) ON DELETE CASCADE, so a
-- teacher deleting their own account deleted every assignment they had written — and
-- with them, by the cascades hanging off assignments, every student's assignment_runs
-- (scores, override grades, teacher notes) and assignment_recordings. A co-teacher
-- (set_member_role) authors assignments in a class somebody ELSE owns, so one person
-- exercising their own privacy rights silently gutted another teacher's gradebook and
-- destroyed thirty students' turned-in audio, with no warning to anyone and no
-- recovery. Deleting the CLASS still takes its assignments — that is classroom_id's
-- cascade and it is correct.
--
-- Schema-qualified throughout: 0001_initial is a pg_dump that resets search_path to ''
-- for the runner's session, so an unqualified name would not resolve here.

ALTER TABLE public.assignments ALTER COLUMN author_id DROP NOT NULL;

-- Drop whatever the foreign key is currently called and put it back with SET NULL.
-- The name is Postgres' default (assignments_author_id_fkey) on every database we
-- have, but it is looked up rather than assumed, because a constraint added by hand
-- on some older instance would otherwise leave the CASCADE quietly in place — and the
-- whole point of this migration is that nobody notices until a class is already gone.
DO $$
DECLARE
    fk_name text;
BEGIN
    SELECT con.conname INTO fk_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'assignments'
      AND con.contype = 'f'
      AND con.conkey = ARRAY[
          (SELECT attnum FROM pg_attribute
            WHERE attrelid = rel.oid AND attname = 'author_id')
      ]::smallint[];

    IF fk_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.assignments DROP CONSTRAINT %I', fk_name);
    END IF;

    ALTER TABLE public.assignments
        ADD CONSTRAINT assignments_author_id_fkey
        FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE SET NULL;
END
$$;
