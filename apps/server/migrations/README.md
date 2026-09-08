# Postgres migrations

No ORM here, so no Alembic — just ordered `NNNN_name.sql` files applied in filename
order, tracked in a `schema_migrations` table. Runner: [`app/migrate.py`](../app/migrate.py).

```bash
DATABASE_URL=postgres://…  python -m app.migrate          # apply pending
DATABASE_URL=postgres://…  python -m app.migrate status   # [x] applied / [ ] pending
DATABASE_URL=postgres://…  python -m app.migrate stamp 0001_initial.sql   # mark THOSE
                                                          # files applied WITHOUT running
```

`stamp` takes the filenames and the runner refuses a bare one. Stamping everything
pending is almost always wrong: a live database has the baseline's schema and *not* the
later files' DDL, so a blanket stamp records real work as done and `status` — the probe
[`PENDING_DEPLOYS.md`](../PENDING_DEPLOYS.md) ticks deploys off against — then reads
green for DDL that never ran.

Each file runs once, in its own transaction. Re-running is a no-op. A session advisory
lock stops two migrators racing during a rolling deploy.

## Adding a migration

Add `0002_<name>.sql` (plain SQL). The app still auto-creates its schema on boot
(`CREATE TABLE IF NOT EXISTS` in each section's `init_db`), so for now update **both**
the migration and the matching `init_db` when you change schema. Migrations are the
source of truth going forward; the auto-init stays as a safety net.

## Adopting on the live DB (one-time)

Aurora already has this schema (built by the auto-init). Don't run `up` for the baseline
there — its plain `CREATE TABLE`s would collide. Instead **stamp the baseline by name**,
then `up` the rest for real:

```bash
DSN="$(aws ssm get-parameter --name /tentacle/database-url --with-decryption \
  --query Parameter.Value --output text --profile tentacle)"
DATABASE_URL="$DSN" python -m app.migrate stamp 0001_initial.sql   # the baseline ONLY
DATABASE_URL="$DSN" python -m app.migrate status                   # 0002+ still pending
DATABASE_URL="$DSN" python -m app.migrate up                       # …now run them
```

Only `0001_initial.sql` is a dump of what the auto-init already built. Everything after it
is DDL the live database has never seen unless `up` ran it, and stamping it is how a
column ends up missing on a database that reports itself fully migrated.

## How `0001_initial.sql` was generated

A pg_dump of the current live schema — reproduced by running the five `init_db` functions
(community, analytics, student, lessons, library `user_scores`) against a scratch DB, then:

```bash
pg_dump --schema-only --no-owner --no-privileges "$SCRATCH" \
  | grep -vE '^\\(un)?restrict '   # drop pg_dump 18's psql-only meta-commands (non-deterministic token)
```
