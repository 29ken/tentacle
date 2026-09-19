-- Lock-screen pushes are composed on the server, so the server has to know what
-- language each device reads. The app sends its UI language (a BCP-47 tag, reduced
-- to the primary subtag of one of the languages it ships) when it registers the
-- device token; pushes to that device are rendered from that language's template
-- (app/community/push_i18n.py). NULL — every row that predates this, and any
-- device that has not re-registered since — reads English, exactly as before.
--
-- Schema-qualified for the runner's empty search_path (see 0010).
ALTER TABLE public.device_tokens ADD COLUMN IF NOT EXISTS locale TEXT;
