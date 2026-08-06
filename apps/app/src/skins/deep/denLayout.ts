/**
 * Where everything sits in the den, in SCREEN FRACTIONS (0..1).
 *
 * One shared coordinate space is the whole trick: the 3D scene places its
 * objects from these numbers (via the ortho stage's world extent) and the DOM
 * places its hit targets from the same ones, so taps land exactly on the
 * treasures without projecting anything.
 *
 * Rows spread across the FULL width — no fixed scene width, no side gutters,
 * no horizontal scrolling. A phone gets a tight shelf, an iPad a grand one.
 */
export type DenSlotKind = "earned" | "locked" | "awaiting";

export interface DenItem {
  id: string;
  /** TreasureArt / buildTreasure id. */
  artId: string;
  kind: DenSlotKind;
  /** Locked progress 0..1 — lengthens the concretion's glow seams. */
  seam: number;
  label: string;
  /** Short chip shown on tap ("41/50h", "×3"). */
  peek?: string;
}

export interface PlacedItem extends DenItem {
  nx: number;
  ny: number;
  row: number;
}

/** Vertical bands: the light line floats, the accretion line rests on the
 *  shelf, the playing honors sit along the near ledge. */
export const ROW_Y = [0.2, 0.47, 0.75];

/** Side inset so the end pieces never kiss the screen edge. */
const INSET = 0.075;

export function placeDen(rows: DenItem[][]): PlacedItem[] {
  const out: PlacedItem[] = [];
  rows.forEach((items, row) => {
    const n = items.length;
    if (n === 0) return;
    const span = 1 - INSET * 2;
    items.forEach((it, i) => {
      // Evenly spread; a single item centres rather than hugging the inset.
      const nx = n === 1 ? 0.5 : INSET + (span * i) / (n - 1);
      // A gentle alternating lift keeps a row from reading as a ruler.
      const ny = (ROW_Y[row] ?? 0.5) + (i % 2 ? 0.028 : -0.028);
      out.push({ ...it, nx, ny, row });
    });
  });
  return out;
}

/** World position for a placed item, given the ortho stage's extent. */
export function toWorld(
  item: { nx: number; ny: number },
  world: { w: number; h: number },
): { x: number; y: number } {
  return { x: (item.nx - 0.5) * world.w, y: (0.5 - item.ny) * world.h };
}

/** How big one piece may be so a row never collides, in world units. */
export function itemScale(rowCount: number, world: { w: number; h: number }): number {
  const cell = world.w / Math.max(rowCount, 1);
  // treasures are built to fit a unit sphere (diameter 2), so halve the budget
  return Math.min(cell * 0.62, world.h * 0.13) / 2;
}
