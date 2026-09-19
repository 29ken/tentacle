-- The parent's half of an under-13 account.
--
-- A child signing up used to give their OWN email, which was kept indefinitely on a
-- row that could never leave 'pending', because the copy promised a parent could
-- approve "from Settings" and nothing existed behind the promise. Now an under-13
-- sign-up collects the PARENT's address and never the child's (users.email stays
-- NULL): a code goes to the parent, and entering it in the child's Settings is what
-- flips consent_status to 'granted' and stamps parent_consented_at.
--
-- The code itself lives in its own table rather than email_verifications, whose one
-- row per user means "this account is confirming its own address" and whose
-- /verify-email would hand out a session for a matching code — a parent's code must
-- do exactly one thing. Stored as a digest, like the verification codes; the real
-- brakes are the short expiry and the attempt cap in the API.
--
-- Schema-qualified for the runner's empty search_path (see 0010).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS parent_email TEXT;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS parent_consented_at TEXT;

CREATE TABLE IF NOT EXISTS public.parent_consents (
    user_id    INTEGER PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
