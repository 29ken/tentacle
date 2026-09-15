/**
 * A take under review must survive a tab change, and must not be given up
 * before the mic that replaces it has opened. Both are decisions over the
 * pendingTakes stash; the wiring in RecordTurnIn is checked by reading its
 * source, since there is no component harness here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { dropStashedTake, stashedTake } from "./pendingTakes.ts";
import { holdForReview, recordAgain } from "./takeReview.ts";

const take = (n: number) => ({ blob: new Blob([`take-${n}`]), durationS: n });

beforeEach(() => dropStashedTake(812));

describe("a take under review", () => {
  it("is held, so the panel can be unmounted and still offer it back", () => {
    holdForReview(812, take(31));
    expect(stashedTake(812)?.durationS).toBe(31);
  });

  it("is let go only once the replacing take is actually recording", () => {
    holdForReview(812, take(31));
    // The mic was refused: the review stays, on screen and in the stash.
    expect(recordAgain(812, false)).toBe(false);
    expect(stashedTake(812)?.durationS).toBe(31);
    // The mic opened: recording over it is the answer to the held take.
    expect(recordAgain(812, true)).toBe(true);
    expect(stashedTake(812)).toBeNull();
  });
});

describe("RecordTurnIn", () => {
  const src = readFileSync(fileURLToPath(new URL("./RecordTurnIn.tsx", import.meta.url)), "utf8")
    .replace(/\s*\n\s*/g, " ");

  it("holds every take it shows for review, not only one that ended by itself", () => {
    // showTake is the single door into the review stage — the Stop button, the
    // interruption handler and the unmount hand-over all go through it — so the
    // hold belongs inside it, where none of the three can skip it.
    const body = /const showTake = useCallback\(\s*\(([^)]*)\)\s*=>\s*\{(.*?)\},\s*\[/.exec(src);
    expect(body).not.toBeNull();
    expect(body![2]).toMatch(/holdForReview\(assignmentId/);
  });

  it("asks the mic before it lets a held take go", () => {
    const begin = /const begin = async \(\) => \{(.*?)\};/.exec(src);
    expect(begin).not.toBeNull();
    const startAt = begin![1].indexOf("recorder.start()");
    const dropAt = begin![1].indexOf("recordAgain(assignmentId");
    expect(startAt).toBeGreaterThan(-1);
    expect(dropAt).toBeGreaterThan(startAt);
    // …and nothing in begin() lets go of the stash directly.
    expect(begin![1]).not.toMatch(/dropStashedTake/);
  });
});
