import type { LibraryScore } from "../api/client.ts";

/**
 * A library result is either a standalone score or a multi-movement work whose
 * movements (a partita's Allemanda, Corrente, … split at ingest) share a
 * `work_uid`. The search list collapses every loaded movement row of a work into
 * one `WorkGroup` card — wherever the work first appears — so the movements don't
 * scatter across the note-count-sorted list. The card is seeded with the movements
 * loaded so far and completed on expand via `api.workMovements`.
 */
export interface WorkGroup {
  kind: "work";
  workUid: string;
  /** Display title for the work (the part shared by its movements' titles). */
  title: string;
  composer?: string | null;
  instrument?: string | null;
  source: string;
  /** Movements loaded so far, ordered by movement_number. */
  movements: LibraryScore[];
}

export interface SingleItem {
  kind: "single";
  score: LibraryScore;
}

export type LibraryItem = WorkGroup | SingleItem;

/** Group library results, collapsing each work's movement rows into one card. */
export function groupMovements(scores: LibraryScore[]): LibraryItem[] {
  const items: LibraryItem[] = [];
  const workAt = new Map<string, number>(); // work_uid -> index in items

  for (const s of scores) {
    if (s.work_uid) {
      let idx = workAt.get(s.work_uid);
      if (idx === undefined) {
        idx = items.length;
        workAt.set(s.work_uid, idx);
        items.push({
          kind: "work",
          workUid: s.work_uid,
          title: "",
          composer: s.composer,
          instrument: s.instrument,
          source: s.source,
          movements: [],
        });
      }
      (items[idx] as WorkGroup).movements.push(s);
    } else {
      items.push({ kind: "single", score: s });
    }
  }

  for (const it of items) {
    if (it.kind === "work") {
      it.movements.sort(
        (a, b) => (a.movement_number ?? 0) - (b.movement_number ?? 0),
      );
      it.title = workTitle(it.movements);
    }
  }
  return items;
}

/** The work's display title: the prefix shared by its movements' titles, trimmed
 *  of a trailing separator. Falls back to the first movement's title. */
export function workTitle(movements: LibraryScore[]): string {
  const titles = movements.map((m) => m.title).filter(Boolean);
  if (titles.length === 0) return "Untitled work";
  if (titles.length === 1) return stripMovementSuffix(titles[0]);
  let prefix = titles[0];
  for (const t of titles.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < t.length && prefix[i] === t[i]) i++;
    prefix = prefix.slice(0, i);
  }
  const trimmed = prefix.replace(/[\s:–-]+$/, "").trim();
  return trimmed || stripMovementSuffix(titles[0]);
}

/** A movement's short label: its title with the work prefix removed. */
export function movementLabel(work: WorkGroup, m: LibraryScore): string {
  const title = m.title ?? "";
  if (work.title && title.toLowerCase().startsWith(work.title.toLowerCase())) {
    const rest = title.slice(work.title.length).replace(/^[\s:–-]+/, "").trim();
    if (rest) return rest;
  }
  const tail = title.split(":").pop()?.trim();
  return tail || `Movement ${m.movement_number ?? "?"}`;
}

function stripMovementSuffix(title: string): string {
  const i = title.lastIndexOf(":");
  return i > 0 ? title.slice(0, i).trim() : title;
}
