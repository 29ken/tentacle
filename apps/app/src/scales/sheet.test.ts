import { describe, expect, it } from "vitest";
import {
  defaultSheetTitle,
  exerciseTitle,
  settleDirection,
  sheetId,
  sheetMeasures,
  sheetSlots,
  sheetSummary,
  sheetToTimeline,
  sheetXml,
  type FundamentalsSheet,
  type SheetExercise,
} from "./sheet.ts";
import { catalogueFor } from "./catalogue.ts";
import { recommendations } from "./recommend.ts";
import { ROUTINES, stepKey } from "./routines.ts";
import { INSTRUMENTS } from "./scales.ts";
import type { PracticeRun } from "../state/history.ts";

const scale = (over: Partial<SheetExercise> = {}): SheetExercise => ({
  family: "scales",
  rootName: "A",
  typeId: "ionian",
  octaves: 1,
  startOctave: 4,
  direction: "up",
  ...over,
});

const sheet = (over: Partial<FundamentalsSheet> = {}): FundamentalsSheet => ({
  title: "Test sheet",
  bpm: 80,
  instrumentId: "violin",
  exercise: scale(),
  ...over,
});

describe("sheetId", () => {
  it("is the same for the same music under a different name", () => {
    expect(sheetId(sheet({ title: "Monday warm-up" }))).toBe(sheetId(sheet({ title: "Scales" })));
  });

  it("changes with the tempo — it is printed on the page", () => {
    expect(sheetId(sheet({ bpm: 80 }))).not.toBe(sheetId(sheet({ bpm: 96 })));
  });

  it("changes with the exercise", () => {
    expect(sheetId(sheet())).not.toBe(sheetId(sheet({ exercise: scale({ octaves: 2 }) })));
    expect(sheetId(sheet())).not.toBe(sheetId(sheet({ exercise: scale({ rootName: "G" }) })));
    expect(sheetId(sheet())).not.toBe(sheetId(sheet({ exercise: scale({ family: "brokenThirds" }) })));
  });

  it("does not depend on the order the spec's keys were written in", () => {
    // A sheet round-tripped through storage need not carry its keys in one order.
    const reordered: SheetExercise = {
      direction: "up",
      startOctave: 4,
      octaves: 1,
      typeId: "ionian",
      rootName: "A",
      family: "scales",
    };
    expect(sheetId(sheet({ exercise: reordered }))).toBe(sheetId(sheet()));
  });
});

describe("sheetXml", () => {
  it("engraves one measure per padded bar of the exercise", () => {
    const s = sheet({ exercise: scale({ direction: "updown" }) }); // 15 slots → 4 bars
    expect((sheetXml(s).match(/<measure /g) ?? []).length).toBe(sheetMeasures(s));
  });

  it("prints the tempo mark on the saved document and omits it for a preview", () => {
    expect(sheetXml(sheet())).toContain("<per-minute>80</per-minute>");
    expect(sheetXml(sheet(), false)).not.toContain("per-minute");
  });

  it("carries the key signature so accidentals are not spelled note by note", () => {
    // A major = three sharps.
    expect(sheetXml(sheet())).toContain("<fifths>3</fifths>");
  });

  it("titles the document with the sheet's name", () => {
    expect(sheetXml(sheet({ title: "Warm-up" }))).toContain("<work-title>Warm-up</work-title>");
  });

  it("survives a title that would otherwise break the document", () => {
    // The three characters that would break it are dropped, not escaped — the same
    // thing `exerciseToMusicXml` has always done to a title.
    expect(sheetXml(sheet({ title: "A & <B>" }))).toContain("<work-title>A  B</work-title>");
  });
});

describe("sheetToTimeline", () => {
  it("sounds every slot of the exercise, one per beat", () => {
    const s = sheet({ exercise: scale({ direction: "updown" }) });
    const tl = sheetToTimeline(s);
    expect(tl.notes).toHaveLength(sheetSlots(s).length);
    expect(tl.notes.every((n, i) => n.beatStart === i)).toBe(true);
  });

  it("shares one beat space with the engraved page", () => {
    // No mid-piece padding to reconcile now that a sheet is a single exercise: the
    // engraver pads only the LAST bar, past the end of the timeline.
    const s = sheet({ exercise: scale({ direction: "updown" }) });
    expect(sheetToTimeline(s).totalBeats).toBe(sheetSlots(s).length);
    expect(sheetMeasures(s)).toBe(Math.ceil(sheetSlots(s).length / 4));
  });

  it("carries the sheet's title and tempo", () => {
    const tl = sheetToTimeline(sheet());
    expect(tl.title).toBe("Test sheet");
    expect(tl.bpm).toBe(80);
  });
});

describe("naming", () => {
  it("names a sheet after its exercise", () => {
    expect(defaultSheetTitle(scale(), "violin")).toBe(exerciseTitle(scale(), "violin"));
  });

  it("summarises by exercise and tempo", () => {
    expect(sheetSummary(sheet())).toBe(`${exerciseTitle(scale(), "violin")} · 80 bpm`);
  });

  it("marks the octave count only when there is more than one", () => {
    expect(exerciseTitle(scale({ octaves: 2 }), "violin")).toContain("· 2 oct");
    expect(exerciseTitle(scale(), "violin")).not.toContain("oct");
  });
});

describe("settleDirection", () => {
  const shiftReturn = (direction: "up" | "updown"): SheetExercise =>
    scale({ family: "shifting", shiftPattern: "shiftReturn", direction });

  it("mints one sheet for a drill that ignores its direction, whichever the dial said", () => {
    const up = sheet({ exercise: settleDirection(shiftReturn("up")) });
    const updown = sheet({ exercise: settleDirection(shiftReturn("updown")) });
    expect(sheetXml(up)).toBe(sheetXml(updown)); // the same music…
    expect(sheetId(up)).toBe(sheetId(updown)); // …is the same document
    expect(sheetId(sheet({ exercise: settleDirection(scale({ family: "pulse", direction: "updown" })) })))
      .toBe(sheetId(sheet({ exercise: scale({ family: "pulse", direction: "up" }) })));
  });

  it("leaves a direction the drill uses alone", () => {
    expect(settleDirection(scale({ direction: "updown" })).direction).toBe("updown");
    const oneFinger = scale({ family: "shifting", shiftPattern: "oneFinger", direction: "updown" });
    expect(settleDirection(oneFinger).direction).toBe("updown");
  });

  it("keeps the id of every sheet already minted with the settled value", () => {
    const ex = shiftReturn("updown");
    expect(settleDirection(ex)).toBe(ex);
    expect(sheetId(sheet({ exercise: settleDirection(ex) }))).toBe(sheetId(sheet({ exercise: ex })));
    const pulse = scale({ family: "pulse", direction: "up" });
    expect(settleDirection(pulse)).toBe(pulse);
  });

  it("moves a Shift & return saved from a recommendation pill — the stated cost", () => {
    // The pills are the drill's other door, and they mint the value the catalogue
    // does not, so a sheet saved from one lands on a second tile once it is settled.
    // Pinned so the choice stays a stated cost: if the pills ever mint the settled
    // value themselves, the comment on settleDirection is out of date.
    // Cleared up to the technique routine's Shift & return, so it is the step on offer.
    const steps = ROUTINES.flatMap((r) => r.steps);
    const before = steps.slice(0, steps.findIndex((st) => st.family === "shifting"));
    const runs = before.map((st) => ({ key: stepKey(st), overall: 92 }) as PracticeRun);
    const rows = recommendations({ runs, ladderActive: false, ladderCleared: [], strings: [], weakestSkill: "shifting" });
    const pills = rows.filter((r) => r.exercise.family === "shifting");
    expect(pills.map((r) => r.label)).toEqual(["Next up", "Weakest"]);
    for (const pill of pills) {
      const saved = sheet({ exercise: pill.exercise });
      const settled = sheet({ exercise: settleDirection(pill.exercise) });
      expect(settled.exercise.direction).toBe("updown");
      expect(sheetId(settled)).not.toBe(sheetId(saved));
    }
  });

  it("keeps every catalogue search hit on the id it has always been saved under", () => {
    // The search is the door Fundamentals opens on, so a saved Shift & return came
    // through here with the catalogue's own direction. Re-saving the same hit must
    // land on the same tile, or the fix for one duplicate mints another.
    for (const inst of INSTRUMENTS) {
      for (const entry of catalogueFor(inst.id)) {
        const saved = sheet({ instrumentId: inst.id, exercise: entry.exercise });
        const resaved = sheet({ instrumentId: inst.id, exercise: settleDirection(entry.exercise) });
        expect(sheetId(resaved)).toBe(sheetId(saved));
      }
    }
  });
});
