-- The API's own database role, so a compromised API is not the cluster's master.
--
-- Run as the MASTER user (`tentacle`), connected to the `tentacle` database, AFTER
-- creating the role. That step carries the password, so it is not in this file — and
-- it is done the way DEPLOY.md step 2 shows (a pg_roles-guarded CREATE, then a SCRAM
-- verifier), not as `CREATE ROLE ... PASSWORD '<plaintext>'`: an erroring statement
-- is logged in full, and the cluster log is exported to CloudWatch.
--
--     (DEPLOY.md, "Restricted database role", step 2)
--     \i apps/server/ops/app_role.sql
--
-- Idempotent: every statement here can be re-run. The full cut-over — SSM parameter,
-- stack flip, verification, rollback — is the "Restricted database role" section of
-- DEPLOY.md.
--
-- WHAT IT GRANTS, AND WHY THIS MUCH. The API's own init_db runs DDL at boot
-- (CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS) and Postgres checks
-- CREATE on the schema and ownership of the table BEFORE it notices the object already
-- exists — so a role that can only read and write would fail to boot against a schema
-- that is already complete. The role therefore OWNS the app's tables, which is exactly
-- the master user's power over the app's data and none of its power over anything
-- else: no rds_superuser, no CREATEROLE, no other database on the cluster, nothing on
-- the analytics cluster (its own credential). The stricter shape — the app does no DDL
-- at all and migrations are the only schema path — is a server change (skip init_db's
-- DDL behind a flag), not a grant, and is left for a later ruling.

-- 1. Get in.
GRANT CONNECT ON DATABASE tentacle TO tentacle_app;
GRANT USAGE, CREATE ON SCHEMA public TO tentacle_app;

-- 2. The master user becomes a member of the app role. Two reasons, and the order
--    matters: Postgres only lets you hand an object to a role you can SET ROLE to, so
--    this has to precede step 3; and afterwards it is how a person running a migration
--    as master may still ALTER a table the app owns ("may act as owner").
GRANT tentacle_app TO tentacle;

-- 3. Own what the app made and maintains. Everything in public was created by the
--    master user (boot-time init_db, or migrations run by a person); hand it over.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname, c.relkind FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'S', 'v', 'm', 'p')
             AND pg_get_userbyid(c.relowner) <> 'tentacle_app'
             -- a SERIAL/identity sequence is linked to its column and moves with the
             -- table; altering it on its own is refused
             AND NOT EXISTS (SELECT 1 FROM pg_depend d
                             WHERE d.objid = c.oid AND d.classid = 'pg_class'::regclass
                               AND d.deptype = 'a')
  LOOP
    EXECUTE format('ALTER %s public.%I OWNER TO tentacle_app',
                   CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW'
                                  WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
                   r.relname);
  END LOOP;
END $$;

-- 4. Anything a person later creates as master BY HAND (an ad-hoc table in psql) is at
--    least readable and writable by the app. Not owned: no default privilege can grant
--    ownership, and ownership is what the app's own boot DDL needs (see the header) —
--    which is why app/migrate.py issues a migration's DDL as this role via SET ROLE
--    once it exists, and why a hand-run CREATE as master is followed by re-running
--    this file. Both are covered by tests/test_migrate.py.
ALTER DEFAULT PRIVILEGES FOR ROLE tentacle IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tentacle_app;
ALTER DEFAULT PRIVILEGES FOR ROLE tentacle IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO tentacle_app;

-- 5. What it is NOT. These are the defaults for a plain LOGIN role, stated so a later
--    hand cannot loosen them by accident without seeing this.
ALTER ROLE tentacle_app NOCREATEDB NOCREATEROLE;  -- SUPERUSER: only a superuser may even mention it, and the master is not one
