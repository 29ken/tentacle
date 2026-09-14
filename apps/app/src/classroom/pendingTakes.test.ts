/**
 * The holding place for a turn-in take that ended by itself — an interrupted
 * audio session, or the class screen going away mid-record. Before it existed
 * the bytes were dropped while the recorder told the student the take "was
 * saved", and a second tap of Stop then said nothing had been recorded at all.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { accountScope } from "../state/accountScope.ts";
import { dropStashedTake, stashTake, stashedTake } from "./pendingTakes.ts";

const take = (n: number) => ({ blob: new Blob([`take-${n}`]), durationS: n });

/** Empty the module's map between cases — it is process-wide by design. */
beforeEach(() => {
  for (const id of [1, 2, 3, 4, 812, 813]) dropStashedTake(id);
});

describe("pendingTakes", () => {
  it("hands a salvaged take back for the assignment it belongs to", () => {
    stashTake(812, take(31));
    expect(stashedTake(812)?.durationS).toBe(31);
    expect(stashedTake(813)).toBeNull();
  });

  it("keeps it until it is claimed, so the panel can be unmounted twice", () => {
    stashTake(812, take(31));
    expect(stashedTake(812)).not.toBeNull();
    expect(stashedTake(812)).not.toBeNull();
  });

  it("lets go when the student records again or the take reaches the teacher", () => {
    stashTake(812, take(31));
    dropStashedTake(812);
    expect(stashedTake(812)).toBeNull();
  });

  it("keeps the later attempt for the same assignment", () => {
    stashTake(812, take(10));
    stashTake(812, take(45));
    expect(stashedTake(812)?.durationS).toBe(45);
  });

  it("doesn't carry an unbounded pile of audio around", () => {
    stashTake(1, take(1));
    stashTake(2, take(2));
    stashTake(3, take(3));
    stashTake(4, take(4));
    expect(stashedTake(1)).toBeNull(); // the oldest goes
    expect(stashedTake(4)?.durationS).toBe(4);
  });

  it("doesn't offer one account's take to the next account on the device", () => {
    // Assignment ids are global. A records, listens back, signs out without
    // turning in; B signs in on the same class iPad and opens the same
    // assignment — an unscoped stash offered B A's take, one tap from sending
    // it as B's own.
    accountScope.switchTo("student-a");
    stashTake(812, take(31));
    accountScope.switchTo(null); // A signs out…
    expect(stashedTake(812)).toBeNull();
    accountScope.switchTo("student-a");
    stashTake(812, take(31));
    accountScope.switchTo("student-b"); // …or B signs in straight over A
    expect(stashedTake(812)).toBeNull();
    accountScope.switchTo(null);
  });
});

/**
 * …and that a classroom recorder is actually wired to it. `onCaptured` is the
 * hook's only way of handing over a take that ended by itself; the panel with no
 * handler dropped every one of them, and there is no component harness here that
 * could catch that.
 */
describe("every recorder in the classroom", () => {
  it("is given somewhere to put a take that ends by itself", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const deaf: string[] = [];
    for (const name of readdirSync(dir)) {
      if (!/\.tsx$/.test(name) || name.includes(".test.")) continue;
      const src = readFileSync(join(dir, name), "utf8").replace(/\s*\n\s*/g, " ");
      for (const m of src.matchAll(/usePerformanceRecorder\(([^)]*)/g)) {
        if (!/onCaptured/.test(m[1])) deaf.push(`${name}: usePerformanceRecorder(${m[1]})`);
      }
    }
    expect(deaf).toEqual([]);
  });
});
