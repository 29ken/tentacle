import { describe, expect, it } from "vitest";
import {
  defaultSheetTitle,
  exerciseTitle,
  sheetId,
  sheetMeasures,
  sheetSections,
  sheetSummary,
  sheetToTimeline,
  sheetXml,
  type FundamentalsSheet,
  type SheetExercise,
} from "./sheet.ts";
import { sectionPadding } from "./scaleMusicXml.ts";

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
  exercises: [scale()],
  ...over,
});

describe("sheetId", () => {
  it("is the same for the same music under a different name", () => {
    expect(sheetId(sheet({ title: "Monday warm-up" }))).toBe(sheetId(sheet({ title: "Scales" })));
  });

  it("changes with the tempo — it is printed on the page", () => {
    expect(sheetId(sheet({ bpm: 80 }))).not.toBe(sheetId(sheet({ bpm: 96 })));
  });

  it("changes with the exercises", () => {
    expect(sheetId(sheet())).not.toBe(sheetId(sheet({ exercises: [scale({ octaves: 2 })] })));
    expect(sheetId(sheet())).not.toBe(sheetId(sheet({ exercises: [scale(), scale({ rootName: "G" })] })));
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
    expect(sheetId(sheet({ exercises: [reordered] }))).toBe(sheetId(sheet()));
  });
});

describe("sheetXml", () => {
  const three = sheet({
    exercises: [
      scale({ direction: "updown" }), // 15 slots — deliberately not a whole bar
      scale({ family: "arpeggios", typeId: "major-arp" }),
      scale({ rootName: "G", startOctave: 3 }), // a different key signature
    ],
  });

  it("prints one measure per padded bar of every section", () => {
    const xml = sheetXml(three);
    expect((xml.match(/<measure /g) ?? []).length).toBe(sheetMeasures(three));
  });

  it("names every section over its first bar", () => {
    const xml = sheetXml(three);
    for (const section of sheetSections(three)) {
      expect(xml).toContain(`<words font-weight="bold">${section.title}</words>`);
    }
  });

  it("closes inner sections with a double bar and the sheet with a final one", () => {
    const xml = sheetXml(three);
    expect((xml.match(/light-light/g) ?? []).length).toBe(2); // sections 1 and 2
    expect((xml.match(/light-heavy/g) ?? []).length).toBe(1); // the end
  });

  it("reprints the key only where it changes", () => {
    // A major, A major arpeggio (same 3 sharps), then G major — one change, plus the
    // opening signature.
    expect((sheetXml(three).match(/<key>/g) ?? []).length).toBe(2);
  });

  it("survives a title that would otherwise break the document", () => {
    // The three characters that would break the document are dropped, not escaped —
    // the same thing `exerciseToMusicXml` has always done to a title.
    const xml = sheetXml(sheet({ title: "A & <B>" }));
    expect(xml).toContain("<work-title>A  B</work-title>");
  });

  it("renders an empty sheet as an empty part rather than throwing", () => {
    expect(sheetXml(sheet({ exercises: [] }))).toContain("<part id=\"P1\"></part>");
  });
});

describe("sheetToTimeline", () => {
  const two = sheet({
    exercises: [scale({ direction: "updown" }), scale({ family: "arpeggios", typeId: "major-arp" })],
  });

  it("shares one beat space with the engraved page", () => {
    const sections = sheetSections(two);
    const tl = sheetToTimeline(two);
    // Section 2 must start where the engraver's padded bar line falls, not one beat
    // after section 1's last note — otherwise every cursor after the first section drifts.
    const firstLen = sections[0].slots.length;
    const boundary = firstLen + sectionPadding(firstLen);
    const sounded = tl.notes.filter((n) => !n.isRest);
    expect(sounded[firstLen].beatStart).toBe(boundary);
    expect(tl.totalBeats % 4).toBe(0);
    expect(tl.totalBeats / 4).toBe(sheetMeasures(two));
  });

  it("sounds every slot of every section", () => {
    const total = sheetSections(two).reduce((n, s) => n + s.slots.length, 0);
    expect(sheetToTimeline(two).notes.filter((n) => !n.isRest).length).toBe(total);
  });

  it("carries the sheet's title and tempo", () => {
    const tl = sheetToTimeline(two);
    expect(tl.title).toBe("Test sheet");
    expect(tl.bpm).toBe(80);
  });
});

describe("naming", () => {
  it("titles a lone exercise after itself and a set after its key", () => {
    expect(defaultSheetTitle([scale()], "violin")).toBe(exerciseTitle(scale(), "violin"));
    expect(defaultSheetTitle([scale({ rootName: "G" }), scale()], "violin")).toBe("G warm-up");
    expect(defaultSheetTitle([], "violin")).toBe("Fundamentals");
  });

  it("summarises a set by count and a single by name", () => {
    expect(sheetSummary(sheet())).toBe(`${exerciseTitle(scale(), "violin")} · 80 bpm`);
    expect(sheetSummary(sheet({ exercises: [scale(), scale()] }))).toBe("2 exercises · 80 bpm");
  });

  it("marks the octave count only when there is more than one", () => {
    expect(exerciseTitle(scale({ octaves: 2 }), "violin")).toContain("· 2 oct");
    expect(exerciseTitle(scale(), "violin")).not.toContain("oct");
  });
});
