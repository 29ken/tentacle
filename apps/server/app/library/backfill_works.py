"""Group separately-uploaded movements into one work, over an existing catalog.

The catalog already carries ``work_uid``/``movement_number`` and the client already
collapses on them (``groupMovements.ts``), but only the intra-file splitter ever
wrote them. A set that arrived as N independent uploads — which is how a
crowd-sourced corpus ships most collections — stayed scattered across the results:
ten rows all reading "24 Caprices for Solo Violin Op. 1", nothing to tell them
apart. This pass finds those sets and fills the columns in, so the same rows render
as one card that expands into a numbered list.

    cd apps/server
    ./.venv/bin/python -m app.library.backfill_works --dry-run       # report only
    ./.venv/bin/python -m app.library.backfill_works --source pdmx   # apply

Reading each candidate's MusicXML is the slow part (``works.movement_index`` needs
the engraved credits, not just the catalog row), so files are fetched concurrently
and only for rows already in a candidate cluster — a few hundred of ~10k, not the
whole corpus. With no local corpus the provider falls back to the CDN, so this runs
against a bare checkout.

Safe to re-run: assignment is derived from the data, not accumulated, and a row
that no longer resolves is reset rather than left with a stale group.
"""

from __future__ import annotations

import argparse
import sys
from concurrent.futures import ThreadPoolExecutor

from . import catalog, works
from .providers import get_provider


def _load_xml(source: str, uid: str) -> str | None:
    provider = get_provider(source)
    if provider is None:
        return None
    try:
        return provider.musicxml(uid)
    except Exception:  # noqa: BLE001 - a missing/corrupt file just means "no index"
        return None


def resolve_cluster_numbers(
    clusters: dict[str, works.Cluster],
    titles: dict[str, str],
    source: str,
    jobs: int = 8,
    composers: dict[str, str] | None = None,
) -> int:
    """Read each candidate's file and fill in its index — or, failing that, its
    movement name. Returns the number of files read."""
    composers = composers or {}
    pending = [(c, m) for c in clusters.values() for m in c.members]
    if not pending:
        return 0

    def resolve(item: tuple[works.Cluster, works.Member]) -> None:
        cluster, member = item
        xml = _load_xml(source, member.uid)
        if xml is None:
            return
        member.number = works.movement_index(xml, title=titles.get(member.uid))
        if member.number is None:
            member.name = works.movement_name(
                xml, set_title=cluster.set_title, composer=composers.get(member.uid)
            )

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        list(pool.map(resolve, pending))
    return len(pending)


def plan(rows: list[dict], source: str, jobs: int = 8) -> tuple[list[tuple], list[dict]]:
    """(updates, grouped_clusters) — the writes this pass would make.

    ``updates`` is in ``catalog.set_work_grouping`` order; ``grouped_clusters`` is a
    human-readable summary for the report.
    """
    clusters = works.build_clusters(rows)
    titles = {r["uid"]: r.get("title") or "" for r in rows}
    composers = {r["uid"]: r.get("composer") or "" for r in rows}
    resolve_cluster_numbers(clusters, titles, source, jobs=jobs, composers=composers)

    updates: list[tuple] = []
    summary: list[dict] = []
    for cluster in clusters.values():
        # Numbered sets first; a set that numbers nothing falls back to its
        # movement names (a Requiem's Kyrie/Lacrimosa), which sort as NULL.
        assigned: dict[str, tuple[int | None, str]] = dict(cluster.assignments())
        by = "number"
        if not assigned:
            assigned = dict(cluster.named_assignments())
            by = "name"
        if not assigned:
            continue
        work_uid = works.work_uid_for(cluster.key)
        for uid, (number, title) in sorted(
            assigned.items(), key=lambda kv: (kv[1][0] is None, kv[1][0] or 0, kv[1][1])
        ):
            updates.append((work_uid, number, title, uid))
        summary.append(
            {
                "work_uid": work_uid,
                "title": cluster.set_title,
                "members": len(cluster.members),
                "grouped": len(assigned),
                "by": by,
                "labels": [t for _, t in sorted(assigned.values(), key=lambda v: (v[0] is None, v[0] or 0))],
            }
        )
    summary.sort(key=lambda s: -s["grouped"])
    return updates, summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", default="pdmx", help="catalog source to group")
    ap.add_argument("--dry-run", action="store_true", help="report, write nothing")
    ap.add_argument("--jobs", type=int, default=8, help="concurrent file reads")
    ap.add_argument("--top", type=int, default=25, help="clusters to list in the report")
    args = ap.parse_args(argv)

    conn = catalog.connect()
    rows = catalog.rows_for_source(conn, args.source)
    if not rows:
        print(f"no rows for source {args.source!r} — nothing to group", file=sys.stderr)
        return 1

    updates, summary = plan(rows, args.source, jobs=args.jobs)
    grouped = sum(s["grouped"] for s in summary)
    by_name = sum(s["grouped"] for s in summary if s["by"] == "name")
    print(f"{len(rows)} rows | {len(summary)} works | {grouped} rows grouped "
          f"({100 * grouped / len(rows):.1f}%) — {grouped - by_name} by index, "
          f"{by_name} by movement name")
    for s in summary[: args.top]:
        head = ", ".join(lbl.split(":")[-1].strip() for lbl in s["labels"][:6])
        print(f"  {s['grouped']:3d}/{s['members']:<3d} [{s['by'][:3]}] "
              f"{s['title'][:44]:44s} {head[:58]}")

    if args.dry_run:
        print("\n--dry-run: no changes written")
        return 0
    written = catalog.set_work_grouping(conn, updates)
    print(f"\nwrote {written} rows")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
