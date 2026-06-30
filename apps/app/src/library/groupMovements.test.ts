import { describe, expect, it } from "vitest";
import type { LibraryScore } from "../api/client.ts";
import { groupMovements, movementLabel, workTitle, type WorkGroup } from "./groupMovements.ts";

function score(p: Partial<LibraryScore>): LibraryScore {
  return {
    uid: p.uid ?? "s:1",
    source: p.source ?? "custom",
    ext_id: p.ext_id ?? "1",
    title: p.title ?? "Untitled",
    musicxml_url: p.musicxml_url ?? "/x",
    work_uid: p.work_uid ?? null,
    movement_number: p.movement_number ?? null,
    composer: p.composer ?? null,
  };
}

describe("groupMovements", () => {
  it("collapses a work's movement rows into one card wherever it first appears", () => {
    const rows = [
      score({ uid: "a", title: "Sonata: Adagio", work_uid: "w1", movement_number: 1 }),
      score({ uid: "x", title: "Some Other Piece" }), // standalone in between
      score({ uid: "b", title: "Sonata: Fuga", work_uid: "w1", movement_number: 2 }),
    ];
    const items = groupMovements(rows);
    expect(items.map((i) => i.kind)).toEqual(["work", "single"]);
    const work = items[0] as WorkGroup;
    expect(work.movements.map((m) => m.uid)).toEqual(["a", "b"]); // grouped, not scattered
  });

  it("orders movements by movement_number regardless of input order", () => {
    const rows = [
      score({ uid: "c", title: "P: Ciaccona", work_uid: "w", movement_number: 5 }),
      score({ uid: "a", title: "P: Allemanda", work_uid: "w", movement_number: 1 }),
      score({ uid: "b", title: "P: Corrente", work_uid: "w", movement_number: 2 }),
    ];
    const work = groupMovements(rows)[0] as WorkGroup;
    expect(work.movements.map((m) => m.movement_number)).toEqual([1, 2, 5]);
  });

  it("derives the work title from the shared prefix and short movement labels", () => {
    const movements = [
      score({ title: "Partita No. 2 in D Minor: Allemanda", work_uid: "w", movement_number: 1 }),
      score({ title: "Partita No. 2 in D Minor: Ciaccona", work_uid: "w", movement_number: 5 }),
    ];
    const work = groupMovements(movements)[0] as WorkGroup;
    expect(workTitle(movements)).toBe("Partita No. 2 in D Minor");
    expect(movementLabel(work, movements[0])).toBe("Allemanda");
    expect(movementLabel(work, movements[1])).toBe("Ciaccona");
  });

  it("leaves standalone scores untouched", () => {
    const items = groupMovements([score({ uid: "z", title: "Lone Song" })]);
    expect(items).toEqual([{ kind: "single", score: expect.objectContaining({ uid: "z" }) }]);
  });
});
