/**
 * The home practice set is ticked off BY STEP ID (see useDailyProgress), and a
 * routine the player never edited is never written to storage — so the default
 * routine has to come back with the SAME ids on the next launch. It didn't:
 * ids were minted per load, so swiping the app away (which kills it) handed the
 * home screen four new ids and a finished set read "up next — Tune up" again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryScore } from "../api/client.ts";
import {
  defaultSteps,
  stepReady,
  stepTitle,
  usePracticeSet,
  type PieceRef,
} from "./usePracticeSet.ts";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  } as Storage;
}

/** A cold launch: a fresh module registry over whatever storage the device kept. */
async function launch() {
  vi.resetModules();
  const { usePracticeSet } = await import("./usePracticeSet.ts");
  const { useDailyProgress } = await import("./useDailyProgress.ts");
  return { steps: usePracticeSet.getState().steps, progress: useDailyProgress };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("practice set across launches", () => {
  it("gives the default routine the same ids every launch", async () => {
    const first = await launch();
    const second = await launch();
    expect(second.steps.map((s) => s.id)).toEqual(first.steps.map((s) => s.id));
  });

  it("still shows a finished set as finished after a relaunch", async () => {
    vi.stubGlobal("localStorage", memoryStorage());

    const first = await launch();
    for (const step of first.steps) first.progress.getState().markDone(step.id);

    const second = await launch();
    const done = second.progress.getState().done;
    // What the home screen asks: is anything still "up next"? (-1 = all done.)
    expect(second.steps.findIndex((s) => !done.includes(s.id))).toBe(-1);
  });

  it("keeps a half-finished set half finished (up next is the next step, not the first)", async () => {
    vi.stubGlobal("localStorage", memoryStorage());

    const first = await launch();
    first.progress.getState().markDone(first.steps[0].id);

    const second = await launch();
    const done = second.progress.getState().done;
    expect(second.steps.findIndex((s) => !done.includes(s.id))).toBe(1);
    expect(second.steps[0].kind).toBe("tuning");
  });
});

/** The music behind a `piece` step can come from the library (a reference) or
 *  from a file the player uploaded (inlined bytes). They are exclusive. */
describe("attaching music to a piece step", () => {
  const pieceStepId = () => usePracticeSet.getState().steps.find((s) => s.kind === "piece")!.id;

  const score = (extId: string, title: string): LibraryScore => ({
    uid: `pdmx:${extId}`,
    source: "pdmx",
    ext_id: extId,
    title,
    musicxml_url: `/library/pdmx/${extId}/musicxml`,
    kind: "musicxml",
  });

  beforeEach(() => {
    // The store is a module singleton and this file relaunches it — reset the
    // routine so each case starts from the untouched default.
    usePracticeSet.getState().resetToDefault();
  });

  it("a fresh routine's piece step is the only one not ready to start", () => {
    const steps = defaultSteps();
    expect(steps.filter((s) => s.kind !== "piece").every(stepReady)).toBe(true);
    expect(stepReady(steps.find((s) => s.kind === "piece")!)).toBe(false);
  });

  it("a library SCAN makes the step ready and names it", () => {
    const id = pieceStepId();
    const ref: PieceRef = { docKey: "scan:abc123", kind: "pdf", scanId: "abc123" };
    usePracticeSet.getState().setPieceDoc(id, ref, "Kreutzer no. 2 (scan)");

    const step = usePracticeSet.getState().steps.find((s) => s.id === id)!;
    expect(stepReady(step)).toBe(true);
    expect(step.piece).toEqual(ref);
    // The chosen document's name takes over the "Your piece" placeholder.
    expect(stepTitle(step)).toBe("Kreutzer no. 2 (scan)");
  });

  it("re-picking drops the previous attachment, both ways round", () => {
    const id = pieceStepId();
    usePracticeSet.getState().setPiece(id, "<score-partwise/>", "Uploaded");
    expect(usePracticeSet.getState().steps.find((s) => s.id === id)?.piece).toBeUndefined();

    // Otherwise the step would keep opening the piece it was told to replace.
    usePracticeSet
      .getState()
      .setPieceDoc(id, { docKey: "piece:pdmx:42", kind: "score", score: score("42", "Gavotte") }, "Gavotte");
    const swapped = usePracticeSet.getState().steps.find((s) => s.id === id)!;
    expect(swapped.pieceXml).toBeUndefined();
    expect(swapped.piece?.docKey).toBe("piece:pdmx:42");

    usePracticeSet.getState().setPiece(id, "<score-partwise/>", "Uploaded again");
    const back = usePracticeSet.getState().steps.find((s) => s.id === id)!;
    expect(back.piece).toBeUndefined();
    expect(back.pieceXml).toBe("<score-partwise/>");
  });
});
