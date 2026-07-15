# Postgres migrations

No ORM here, so no Alembic — just ordered `NNNN_name.sql` files applied in filename
order, tracked in a `schema_migrations` table. Runner: [`app/migrate.py`](../app/migrate.py).

```bash
DATABASE_URL=postgres://…  python -m app.migrate          # apply pending
DATABASE_URL=postgres://…  python -m app.migrate status   # [x] applied / [ ] pending
DATABASE_URL=postgres://…  python -m app.migrate stamp    # mark pending applied WITHOUT running
```

Each file runs once, in its own transaction. Re-running is a no-op. A session advisory
lock stops two migrators racing during a rolling deploy.

## Adding a migration

Add `0002_<name>.sql` (plain SQL). The app still auto-creates its schema on boot
(`CREATE TABLE IF NOT EXISTS` in each section's `init_db`), so for now update **both**
the migration and the matching `init_db` when you change schema. Migrations are the
source of truth going forward; the auto-init stays as a safety net.

## Adopting on the live DB (one-time)

Aurora already has this schema (built by the auto-init). Don't run `up` there — its plain
`CREATE TABLE`s would collide. Instead **stamp** it once so future `0002+` apply cleanly:

```bash
DATABASE_URL="$(aws ssm get-parameter --name /tentacle/database-url --with-decryption \
  --query Parameter.Value --output text --profile tentacle)" \
  python -m app.migrate stamp
```

## How `0001_initial.sql` was generated

A pg_dump of the current live schema — reproduced by running the five `init_db` functions
(community, analytics, student, lessons, library `user_scores`) against a scratch DB, then:

```bash
pg_dump --schema-only --no-owner --no-privileges "$SCRATCH" \
  | grep -vE '^\\(un)?restrict '   # drop pg_dump 18's psql-only meta-commands (non-deterministic token)
```
