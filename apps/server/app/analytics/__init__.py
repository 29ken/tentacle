"""First-party, self-hosted product analytics.

A tiny event sink: the client batches behavioural events (app_open, practice
completed, score recorded, …) and POSTs them to ``/analytics/events``; they land
in a SEPARATE SQLite database from the community one so high-volume event writes
never contend with user-facing reads/writes. Consent is enforced at ingest:
events from an under-13 account whose parental consent is still ``pending`` are
dropped. No third-party processor is involved — the data never leaves this server.
"""
