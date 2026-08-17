import { canStore } from "../../state/canStore.ts";

/**
 * Where a reader's floating tool window sits, and the rules that keep it reachable.
 *
 * Split out of `sheetTools.tsx` because it is the part with a right answer: a window dragged
 * past an edge, or left near one before the phone rotated, must still be on screen afterwards —
 * a card whose ✕ is off the side of the display is a tool you cannot put away. Pure functions
 * taking the viewport as arguments, so the clamp is tested rather than eyeballed on a device.
 */

export type SheetToolId = "tuner" | "metronome";

export interface Pos {
  x: number;
  y: number;
}

/** Both windows are one width, so opening the second under the first lines their edges up. */
export const PANEL_W = 228;

/** How much of the gap to the viewport edge a window always keeps. */
export const EDGE_PAD = 8;

/**
 * Where each window lands the first time: below the reader's top bar (safe area + its 48px
 * button row) and hard right, where the reader's own settings menu already drops — the strip a
 * page is least likely to be read through. Stacked, so opening both doesn't put one on the other.
 */
const DEFAULT_TOP: Record<SheetToolId, number> = { tuner: 104, metronome: 272 };

export function defaultPos(id: SheetToolId, viewportW: number): Pos {
  return { x: Math.max(EDGE_PAD, viewportW - PANEL_W - EDGE_PAD - 4), y: DEFAULT_TOP[id] };
}

/**
 * Pull a position back inside the viewport.
 *
 * A window wider or taller than the viewport (a small phone in landscape) can't satisfy both
 * edges, so the top-left wins: you can still see the header, which is the part that closes and
 * drags. That is why the max is floored at `EDGE_PAD` rather than allowed to go negative.
 */
export function clampPos(p: Pos, w: number, h: number, viewportW: number, viewportH: number): Pos {
  const maxX = Math.max(EDGE_PAD, viewportW - w - EDGE_PAD);
  const maxY = Math.max(EDGE_PAD, viewportH - h - EDGE_PAD);
  return {
    x: Math.min(Math.max(p.x, EDGE_PAD), maxX),
    y: Math.min(Math.max(p.y, EDGE_PAD), maxY),
  };
}

export const posKey = (id: SheetToolId): string => `tentacle.sheetTool.${id}.pos`;

/** The two calls this module makes on storage — injected in tests, `localStorage` in the app. */
export interface PosStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** Guarded localStorage, or null where storage is unavailable (Node/vitest, storage disabled). */
function defaultStorage(): PosStorage | null {
  if (!canStore()) return null;
  return localStorage;
}

/** The saved position for a tool, or null when there isn't a usable one. */
export function loadPos(id: SheetToolId, storage: PosStorage | null = defaultStorage()): Pos | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(posKey(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Pos> | null;
    // Anything non-finite would place the window at `left: NaNpx` — i.e. nowhere.
    if (!Number.isFinite(v?.x) || !Number.isFinite(v?.y)) return null;
    return { x: v!.x as number, y: v!.y as number };
  } catch {
    return null;
  }
}

export function savePos(
  id: SheetToolId,
  p: Pos,
  storage: PosStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(posKey(id), JSON.stringify(p));
  } catch {
    /* out of quota — the window still works, it just forgets where it was */
  }
}
