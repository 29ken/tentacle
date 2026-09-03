import { describe, expect, it } from "vitest";
import { coachActions, dueWording, STALE_DAYS, type CoachInputs } from "./studioCoach.ts";
import type { PieceGroup, PracticeRun } from "../state/history.ts";
import type { PracticeStep } from "../state/usePracticeSet.ts";

const TODAY = "2026-09-03";

const STEPS: PracticeStep[] = [
  { id: "s-tune", kind: "tuning", label: "Tune up" },
  { id: "s-scale", kind: "scales", label: "Scales" },
  { id: "s-piece", kind: "piece", label: "Piece", pieceXml: "<x/>", pieceTitle: "Gavotte" },
];

function run(date: string, key = "own:g", overall = 70): PracticeRun {
  return { id: date + key, key, title: "Gavotte", date, kind: "live", overall } as PracticeRun;
}

function group(over: Partial<PieceGroup> = {}): PieceGroup {
  return {
    key: "own:g",
    title: "Gavotte",
    runs: [run("2026-09-02")],
    best: 70,
    trend: [70],
    tendencyTrend: [null],
    trouble: null,
    tempoLadder: [],
    measureDiff: [],
    ...over,
  } as PieceGroup;
}

function inputs(over: Partial<CoachInputs> = {}): CoachInputs {
  return {
    today: TODAY,
    steps: STEPS,
    done: [],
    runs: [],
    pieces: [],
    due: [],
    tunedThisSession: true,
    todayMin: 0,
    ...over,
  };
}

describe("coachActions", () => {
  it("puts tuning first while the session is young", () => {
    const [first] = coachActions(inputs({ tunedThisSession: false }));
    expect(first.id).toBe("tune");
    expect(first.reason).toContain("haven't tuned");
  });

  it("stops nagging about tuning once you're plainly playing", () => {
    const ids = coachActions(inputs({ tunedThisSession: false, todayMin: 40 })).map((a) => a.id);
    expect(ids).not.toContain("tune");
  });

  it("lets a deadline outrank your own set", () => {
    const acts = coachActions(
      inputs({
        due: [{ classId: 4, className: "Strings 1", title: "Bar 1–16 slowly", dueAt: TODAY }],
      }),
    );
    expect(acts[0].id).toBe("due-4");
    expect(acts[0].reason).toBe("Due today for Strings 1.");
    // The set is still offered underneath — the coach can be overruled.
    expect(acts.map((a) => a.id)).toContain("step-s-tune");
  });

  it("ignores homework that isn't due yet", () => {
    const acts = coachActions(
      inputs({
        due: [{ classId: 4, className: "Strings 1", title: "Etude", dueAt: "2026-09-30" }],
      }),
    );
    expect(acts[0].id).toBe("step-s-tune");
  });

  it("names a bar that keeps failing, with the count behind it", () => {
    const stuck = group({ trouble: { measure: 12, hits: 4, reports: 5, avgScore: 41 } });
    const acts = coachActions(inputs({ pieces: [stuck], done: STEPS.map((s) => s.id) }));
    const trouble = acts.find((a) => a.id === "trouble-own:g");
    expect(trouble?.title).toBe("Bar 12 of Gavotte");
    expect(trouble?.reason).toContain("4 of your last 5 takes");
  });

  it("won't call one bad take a pattern", () => {
    const once = group({ trouble: { measure: 12, hits: 1, reports: 6, avgScore: 41 } });
    const ids = coachActions(inputs({ pieces: [once] })).map((a) => a.id);
    expect(ids).not.toContain("trouble-own:g");
  });

  it("nudges a piece that's going stale, oldest first", () => {
    const old = group({
      key: "own:a",
      title: "Bach",
      runs: [run("2026-08-01", "own:a"), run("2026-07-30", "own:a")],
    });
    const older = group({
      key: "own:b",
      title: "Elgar",
      runs: [run("2026-07-01", "own:b"), run("2026-06-30", "own:b")],
    });
    const acts = coachActions(inputs({ pieces: [old, older] }));
    const stale = acts.find((a) => a.id.startsWith("stale-"));
    expect(stale?.id).toBe("stale-own:b"); // the one left longest
    expect(stale?.reason).toContain("days");
  });

  it("leaves a piece alone until it has actually gone quiet", () => {
    const recent = group({
      key: "own:a",
      runs: [run("2026-09-01", "own:a"), run("2026-08-30", "own:a")],
    });
    const ids = coachActions(inputs({ pieces: [recent] })).map((a) => a.id);
    expect(ids).not.toContain("stale-own:a");
    // Sanity: the threshold is the thing being tested.
    expect(STALE_DAYS).toBeGreaterThan(2);
  });

  it("always ends with something you'd want to play", () => {
    const acts = coachActions(inputs());
    expect(acts[acts.length - 1].id).toBe("free");
  });

  it("celebrates a finished set instead of inventing more work", () => {
    const acts = coachActions(inputs({ done: STEPS.map((s) => s.id) }));
    expect(acts.map((a) => a.id)).not.toContain("step-s-tune");
    expect(acts[acts.length - 1].reason).toContain("set is done");
  });
});

describe("dueWording", () => {
  it("says it the way a person would", () => {
    expect(dueWording(TODAY, TODAY)).toBe("today");
    expect(dueWording("2026-09-04", TODAY)).toBe("tomorrow");
    expect(dueWording("2026-09-06", TODAY)).toBe("in 3 days");
    // Overdue reads as "today" — the coach's job is to get it done, not to scold.
    expect(dueWording("2026-09-01", TODAY)).toBe("today");
  });
});
