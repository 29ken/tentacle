/**
 * How far a class counts as read, and what the card's "new" badge makes of it.
 *
 * The case that matters is the bus: a student opens the class with no signal, so
 * the screen paints Sunday's copy from disk. Stamping "now" then claimed they
 * had read Monday's and Tuesday's assignments — which were never in the bytes
 * they were shown — and the badge measures strictly from the stamp, so those
 * posts became permanently invisible.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Assignment, ClassroomDetail } from "../api/community.ts";

// Account-scoped storage: it has to exist before accountScope is imported. See
// useInstrument.test for why this is hoisted.
const { store } = vi.hoisted(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  } as never;
  return { store };
});

const { classSeenAt, markClassSeen, seenThrough } = await import("./classSeen.ts");
const { classCardStatus } = await import("./classCardStatus.ts");

const SUNDAY = Date.parse("2026-09-06T09:00:00Z");
const WEDNESDAY = Date.parse("2026-09-09T08:10:00Z");

beforeEach(() => store.clear());

describe("seenThrough", () => {
  it("is the age of the copy on screen, not the moment it was opened", () => {
    expect(seenThrough(SUNDAY, WEDNESDAY).toISOString()).toBe("2026-09-06T09:00:00.000Z");
  });

  it("falls back to now when nothing says how old the data is", () => {
    expect(seenThrough(undefined, WEDNESDAY).getTime()).toBe(WEDNESDAY);
  });
});

describe("markClassSeen", () => {
  it("records when the class was read to", () => {
    markClassSeen(7, new Date(SUNDAY));
    expect(classSeenAt(7)).toBe("2026-09-06T09:00:00.000Z");
    expect(classSeenAt(8)).toBeNull();
  });

  it("moves forward when a fresher copy lands", () => {
    markClassSeen(7, new Date(SUNDAY));
    markClassSeen(7, new Date(WEDNESDAY));
    expect(classSeenAt(7)).toBe("2026-09-09T08:10:00.000Z");
  });

  it("never rewinds", () => {
    // Reading Wednesday's class online and then opening Sunday's saved copy on
    // the train must not resurrect everything already read.
    markClassSeen(7, new Date(WEDNESDAY));
    markClassSeen(7, new Date(SUNDAY));
    expect(classSeenAt(7)).toBe("2026-09-09T08:10:00.000Z");
  });
});

/** A student's class holding one assignment, posted at `postedAt`. */
function classWith(postedAt: string): ClassroomDetail {
  return {
    role: "student",
    assignments: [
      { id: 1, created_at: postedAt, due_at: null, done: false, submitted: false } as Assignment,
    ],
    posts: [],
  } as unknown as ClassroomDetail;
}

describe("an offline open of a saved copy", () => {
  it("leaves work posted since it still counting as new", () => {
    // Wednesday, no signal: the screen paints the copy fetched on Sunday.
    markClassSeen(7, seenThrough(SUNDAY, WEDNESDAY));
    const status = classCardStatus(
      classWith("2026-09-07T18:00:00Z"), // posted Monday
      "2026-09-09",
      classSeenAt(7),
    );
    expect(status.fresh).toBe(1);
  });

  it("…and a successful refresh then marks it read", () => {
    markClassSeen(7, seenThrough(SUNDAY, WEDNESDAY));
    markClassSeen(7, seenThrough(WEDNESDAY, WEDNESDAY)); // the fetch lands
    const status = classCardStatus(
      classWith("2026-09-07T18:00:00Z"),
      "2026-09-09",
      classSeenAt(7),
    );
    expect(status.fresh).toBe(0);
  });

  it("is what the class screen actually stamps", () => {
    // The screen is the only writer, and there is no component harness here —
    // so the wiring is checked in the source. A bare markClassSeen(classId) is
    // the defect: it means "read up to now" whatever the screen is painting.
    const src = readFileSync(new URL("./ClassScreen.tsx", import.meta.url), "utf8").replace(
      /\s*\n\s*/g,
      " ",
    );
    expect(src).toMatch(/markClassSeen\([^)]*seenThrough\(/);
  });
});
