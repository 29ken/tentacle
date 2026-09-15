"""S3 storage for a player's imported PDF scans, so the PAGES follow the account and
not just the catalogue entry.

The shelf sync (shelfdb.py) already carries everything *about* a scan — its title, its
folder, its place in the hand-sorted order, the name the player gave it. What it cannot
carry is the file, so a second device lists the piece and cannot open it. This is where
the bytes go.

**Why S3 and not Postgres.** ``assignment_attachments`` stores a teacher's PDF part as
``BYTEA`` and that was the right shortcut: one 8 MB file per assignment, a few hundred in
total. Scans are the opposite — thousands of them, megabytes each, never queried, only
ever fetched whole. In Postgres they would ride in every backup and snapshot for ever at
roughly four times the price. A blob you only ever hand back by name belongs in object
storage.

**Per-user copies, deliberately NOT deduplicated.** A scan's id is already the SHA-256 of
its own bytes, so keying on the hash alone would store one object no matter how many
players imported the same part — free, and tempting. It is not taken: one object serving
forty accounts reads far less like forty private backups than forty objects do, and at
$0.023/GB-month the saving is pennies against a posture worth keeping clean. The key
therefore includes the owner.

**The row is the index, S3 is the storage.** S3 cannot cheaply answer "what does this user
have and how much does it add up to", so ``user_scan_files`` tracks ownership and size and
the quota is one SUM. It is also what authorises a read: the bucket is private and every
byte is served through this API, so a scan is only ever handed to the account that put it
there.

Its own DSN (``TENTACLE_LIBRARY_USER_DB``, else ``DATABASE_URL``) — the same one
userdb.py, marksdb.py and shelfdb.py use, since this is the same section. No FK to users:
separate database.
"""
from __future__ import annotations

from typing import Iterator, Protocol

import os
from typing import Any

from .. import db_pg

# The bucket holding the corpus already exists (infra/aws/storage.yaml); scans are a new
# key prefix on it rather than a new bucket, so there is one storage layer to reason
# about and no new stack. Unset = this server has no scan storage, and every route below
# degrades to "not available" rather than erroring.
BUCKET = os.environ.get("TENTACLE_SCAN_BUCKET", "")
PREFIX = os.environ.get("TENTACLE_SCAN_PREFIX", "user-scans")
REGION = os.environ.get("AWS_REGION", "us-east-1")

# Per-file and per-user ceilings. A music PDF is a few MB; the client resamples anything
# genuinely oversampled to 300 dpi before it ever gets here. These are anti-runaway
# brakes, not a product limit. 0 disables either.
MAX_SCAN_BYTES = int(os.environ.get("TENTACLE_MAX_SCAN_BYTES", str(100 * 1024 * 1024)))
MAX_SCAN_TOTAL_BYTES = int(
    os.environ.get("TENTACLE_MAX_SCAN_TOTAL_BYTES", str(2 * 1024 * 1024 * 1024))
)


def configured() -> bool:
    """Is there somewhere to put a scan? Both halves have to be true: a bucket to write
    to AND a database to record ownership in. Checked before anything else because an
    unreachable "" DSN does not raise — psycopg's pool *blocks* retrying."""
    return bool(BUCKET) and bool(db_pg.resolve_dsn(None, "TENTACLE_LIBRARY_USER_DB"))


_client: Any = None


def client() -> Any:
    """The S3 client, built once.

    boto3 is imported lazily and the module is optional, exactly like google-auth in the
    OAuth path: a server with no scan storage configured should not need the dependency
    installed to boot. Credentials come from the ECS task role — never from a key in the
    environment (see infra/aws/ecs.yaml).
    """
    global _client
    if _client is None:
        import boto3  # noqa: PLC0415 - optional dependency, only needed when configured

        _client = boto3.client("s3", region_name=REGION)
    return _client


def storage_key(user_id: int, scan_id: str) -> str:
    """Where one account's copy of one scan lives.

    Owner first so a whole account's scans are one prefix — which is what makes deleting
    an account, or auditing what it holds, a single call rather than a scan of the bucket.
    """
    return f"{PREFIX}/{int(user_id)}/{scan_id}.pdf"


def connect(dsn_: str | None = None) -> db_pg.Conn:
    return db_pg.connect(db_pg.resolve_dsn(dsn_, "TENTACLE_LIBRARY_USER_DB"), init_db)


def init_db(conn: db_pg.Conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS user_scan_files (
            id          SERIAL PRIMARY KEY,
            -- Community user id (the owner). No FK: separate database.
            user_id     INTEGER NOT NULL,
            -- The client's scan id: the SHA-256 of the file's own bytes, which is also
            -- the library doc key and the annotation join key. Device-stable by
            -- construction, so the same PDF is the same row on every device.
            scan_id     TEXT NOT NULL,
            -- Where the object sits in the bucket. Stored rather than recomputed so a
            -- future change to the key scheme cannot orphan what is already written.
            storage_key TEXT NOT NULL,
            bytes       INTEGER NOT NULL,
            created_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        -- One copy per (owner, scan). Also the upsert's conflict target.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_scan_files_owner_scan
            ON user_scan_files(user_id, scan_id);
        """
    )


def usage(conn: db_pg.Conn, user_id: int, exclude_scan_id: str | None = None) -> int:
    """Total bytes this account is storing.

    ``exclude_scan_id`` leaves the file being replaced out of the total, so re-uploading
    an existing scan is measured as its delta rather than counted twice — otherwise
    someone sitting near the ceiling could never re-sync a file they already have.
    """
    if exclude_scan_id is None:
        row = conn.execute(
            "SELECT COALESCE(SUM(bytes), 0) AS b FROM user_scan_files WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COALESCE(SUM(bytes), 0) AS b FROM user_scan_files "
            "WHERE user_id = ? AND scan_id <> ?",
            (user_id, exclude_scan_id),
        ).fetchone()
    return int(row["b"])


def put_object(key: str, data: bytes) -> None:
    """Write the bytes. Server-side encrypted, and explicitly private — the bucket blocks
    public access anyway, but a scan should never depend on a bucket-level setting for
    that."""
    client().put_object(
        Bucket=BUCKET,
        Key=key,
        Body=data,
        ContentType="application/pdf",
        ServerSideEncryption="AES256",
    )


def get_object(key: str) -> bytes:
    return client().get_object(Bucket=BUCKET, Key=key)["Body"].read()


class ObjectBody(Protocol):
    """What a stored object streams as: boto3's StreamingBody, or a test's stand-in."""

    def iter_chunks(self, chunk_size: int = ...) -> Iterator[bytes]: ...
    def close(self) -> None: ...


# How much of a scan is in memory at once while it is served — see open_object.
STREAM_CHUNK_BYTES = 1 << 20


def open_object(key: str) -> ObjectBody:
    """Open the bytes for streaming rather than reading them whole.

    A scan can be MAX_SCAN_BYTES (100 MB by default), and `get_object` holds all of it
    in the task's heap for as long as the response takes to send — which the client
    controls. The upload side is bounded by a semaphore for exactly that reason; the
    download side was not, and it needed no bound as long as nothing buffered. Handing
    the caller boto3's streaming body means a slow reader pins one chunk, not the file.
    A missing key or an unreachable bucket still raises HERE, before any headers go
    out, so the route can answer 502 instead of a truncated 200.
    """
    return client().get_object(Bucket=BUCKET, Key=key)["Body"]


def delete_object(key: str) -> None:
    client().delete_object(Bucket=BUCKET, Key=key)
