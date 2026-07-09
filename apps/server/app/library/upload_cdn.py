"""Stage the corpus MusicXML for the CloudFront CDN.

Since ``switch the API to AWS``, the 4.2 GB corpus no longer lives next to the
server — it's served from S3 + CloudFront (``infra/aws/storage.yaml``). OSMD in the
app renders MusicXML *client-side*, so the CDN only needs the plain XML text; there
is no server render and nothing to "pre-render".

This decompresses every playable score (``.mxl`` zip -> plain MusicXML via the same
``read_musicxml`` the server uses), gzips it, and writes it under a staging dir keyed
by ext_id. Then upload with a single resumable sync (all objects share one
content-type/encoding, so the flags below apply to the whole tree):

    aws s3 sync <stage>/ s3://jointentacle-scores/pdmx/ \
        --content-encoding gzip \
        --content-type application/vnd.recordare.musicxml+xml \
        --cache-control 'public, max-age=31536000, immutable' \
        --profile tentacle

A score's MusicXML is content-addressed (keyed by the mxl hash) and never changes, so
``immutable`` is correct: the browser caches it forever and never revalidates, and
CloudFront keeps it warm. To add the header to already-uploaded objects, re-copy their
metadata in place (no re-download):

    aws s3 cp s3://jointentacle-scores/pdmx/ s3://jointentacle-scores/pdmx/ --recursive \
        --metadata-directive REPLACE --content-encoding gzip \
        --content-type application/vnd.recordare.musicxml+xml \
        --cache-control 'public, max-age=31536000, immutable' --profile tentacle

Both halves resume: staging skips files already written; ``s3 sync`` skips objects
already uploaded. Smoke-test with ``--limit 2`` first.

    cd apps/server
    ./.venv/bin/python -m app.library.upload_cdn --limit 2      # smoke test
    ./.venv/bin/python -m app.library.upload_cdn                # full stage

Scope matches the app: only scores under ``TENTACLE_LIBRARY_MAX_NOTES`` (default
10000) — the same cap ``api.py`` uses to hide unplayably huge scores from search,
so the CDN set == the browsable set (no dangling links).
"""

from __future__ import annotations

import argparse
import gzip
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from pathlib import Path

from . import catalog
from .mxl import read_musicxml
from .providers.pdmx import PdmxProvider

MAX_NOTES = int(os.environ.get("TENTACLE_LIBRARY_MAX_NOTES", "10000"))
# .../app/library/upload_cdn.py -> parents[2] == apps/server (sibling of _library)
_DEFAULT_STAGE = Path(__file__).resolve().parents[2] / "_library" / "cdn_stage"


def _rows(max_notes: int, limit: int | None) -> list[tuple[str, str]]:
    """(ext_id, rel_path) for every playable pdmx score under ``max_notes`` notes."""
    sql = (
        "SELECT ext_id, rel_path FROM scores "
        "WHERE source='pdmx' AND rel_path<>'' "
        "AND n_notes<>'' AND CAST(n_notes AS INTEGER) < ? "
        "ORDER BY ext_id"
    )
    params: list[object] = [max_notes]
    if limit:
        sql += " LIMIT ?"
        params.append(limit)
    with closing(catalog.connect()) as conn:
        return [(str(r[0]), str(r[1])) for r in conn.execute(sql, params)]


def _stage_one(ext_id: str, rel_path: str, root: Path, stage: Path) -> str | None:
    """Write gzipped plain MusicXML to ``stage/{ext_id}.musicxml``. Returns an error
    string on failure, ``None`` on success or skip (already staged)."""
    out = stage / f"{ext_id}.musicxml"
    if out.exists():
        return None  # resume: already staged
    src = root / rel_path
    try:
        xml = read_musicxml(src)  # .mxl zip -> plain XML text
    except Exception as e:  # noqa: BLE001 — one bad file must not kill the batch
        return f"{ext_id}: {e}"
    tmp = out.with_suffix(".musicxml.tmp")  # write-then-rename so a crash can't leave a half file
    tmp.write_bytes(gzip.compress(xml.encode("utf-8")))
    tmp.rename(out)
    return None


def stage(stage_dir: Path, max_notes: int, limit: int | None, workers: int) -> None:
    stage_dir.mkdir(parents=True, exist_ok=True)
    root = PdmxProvider()._root_path()
    rows = _rows(max_notes, limit)
    print(f"staging {len(rows)} scores (< {max_notes} notes) -> {stage_dir}")
    done = errors = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_stage_one, e, p, root, stage_dir): e for e, p in rows}
        for fut in as_completed(futs):
            err = fut.result()
            done += 1
            if err:
                errors += 1
                if errors <= 20:
                    print(f"  skip {err}")
            if done % 5000 == 0:
                print(f"  {done}/{len(rows)} ({errors} skipped)")
    print(f"done: {done - errors} staged, {errors} skipped, in {stage_dir}")
    print(
        "next (uploads to S3 — review before running):\n"
        f"  aws s3 sync {stage_dir}/ s3://jointentacle-scores/pdmx/ \\\n"
        "      --content-encoding gzip \\\n"
        "      --content-type application/vnd.recordare.musicxml+xml \\\n"
        "      --cache-control 'public, max-age=31536000, immutable' \\\n"
        "      --profile tentacle"
    )


def _self_check() -> None:
    """gzip round-trips and the query compiles against the real catalog."""
    blob = b"<score-partwise/>"
    assert gzip.decompress(gzip.compress(blob)) == blob
    rows = _rows(MAX_NOTES, limit=1)
    assert rows and len(rows[0]) == 2, "query returned no (ext_id, rel_path) rows"
    print(f"self-check OK — sample row: {rows[0]}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stage-dir", type=Path, default=_DEFAULT_STAGE)
    ap.add_argument("--max-notes", type=int, default=MAX_NOTES)
    ap.add_argument("--limit", type=int, default=None, help="stage only N scores (smoke test)")
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--self-check", action="store_true")
    args = ap.parse_args()
    if args.self_check:
        _self_check()
        return
    stage(args.stage_dir, args.max_notes, args.limit, args.workers)


if __name__ == "__main__":
    main()
