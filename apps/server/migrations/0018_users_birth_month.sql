-- The age gate knew the birth YEAR only, so a 12-year-old born in December counted
-- as 13 from the first of January and skipped the parental-consent path for the
-- best part of a year. The month closes that: with it, the check subtracts a year
-- until the birth month has passed, and treats the birth month itself as not yet
-- reached (the day is unknown, so it errs towards the child). Nullable: a client
-- that predates the month keeps the year-only rule, and existing rows are not
-- re-asked.
--
-- Schema-qualified for the runner's empty search_path (see 0010).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS birth_month SMALLINT;
