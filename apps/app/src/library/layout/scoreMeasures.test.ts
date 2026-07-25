import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPO_BPM, readSheetFacts } from "./scoreMeasures.ts";

/** A fabricated OSMD `MusicSheet`. OSMD measures time in WHOLE notes, so a 4/4 bar is 1. */
const bar = (
  number: number,
  opts: {
    /** Trailing content, in order; `null` marks a rest. Durations are in whole notes. */
    tail?: { rest: boolean; len: number }[];
    barStyle?: string;
    rehearsal?: boolean;
  } = {},
) => ({
  MeasureNumber: number,
  Duration: { RealValue: 1 },
  endingBarStyleXml: opts.barStyle,
  rehearsalExpression: opts.rehearsal ? {} : undefined,
  VerticalSourceStaffEntryContainers: (opts.tail ?? [{ rest: false, len: 1 }]).map((e) => ({
    StaffEntries: [
      { VoiceEntries: [{ Notes: [{ isRest: e.rest, Length: { RealValue: e.len } }] }] },
    ],
  })),
});

describe("readSheetFacts", () => {
  it("reports measure durations in quarter-note beats", () => {
    const { measures } = readSheetFacts({ SourceMeasures: [bar(1), bar(2)] });
    expect(measures.map((m) => m.number)).toEqual([1, 2]);
    expect(measures[0]!.beats).toBe(4);
  });

  it("carries the ENGRAVED (XML) number as `printed`, keeping `number` as the running count", () => {
    const facts = readSheetFacts({
      SourceMeasures: [
        { ...bar(4), MeasureNumberXML: 1 }, // running 4, engraved 1 (a −3 edition offset)
        { ...bar(5), MeasureNumberXML: 2 },
      ],
    });
    expect(facts.measures.map((m) => m.number)).toEqual([4, 5]);
    expect(facts.measures.map((m) => m.printed)).toEqual([1, 2]);
  });

  it("prints the running number when the file names no XML number", () => {
    const facts = readSheetFacts({ SourceMeasures: [bar(1), bar(2)] });
    expect(facts.measures.map((m) => m.printed)).toEqual([1, 2]);
  });

  it("counts only the rest that runs to the barline — a turn needs a free hand at the end", () => {
    const sheet = {
      SourceMeasures: [
        // rest, note, rest, rest -> only the trailing two count
        bar(1, {
          tail: [
            { rest: true, len: 0.25 },
            { rest: false, len: 0.25 },
            { rest: true, len: 0.25 },
            { rest: true, len: 0.25 },
          ],
        }),
      ],
    };
    expect(readSheetFacts(sheet).measures[0]!.restBeatsAtEnd).toBe(2);
  });

  it("reports no turn opportunity in a bar that plays to the barline", () => {
    const sheet = { SourceMeasures: [bar(1, { tail: [{ rest: false, len: 1 }] })] };
    expect(readSheetFacts(sheet).measures[0]!.restBeatsAtEnd).toBe(0);
  });

  it("reads a double barline as a section end but a repeat as not one", () => {
    const facts = readSheetFacts({
      SourceMeasures: [bar(1, { barStyle: "light-light" }), bar(2, { barStyle: "heavy-light" })],
    });
    expect(facts.measures[0]!.isSectionEnd).toBe(true);
    // Turning the page at a repeat is the WORST place, because the player jumps back over it.
    expect(facts.measures[1]!.isSectionEnd).toBe(false);
  });

  it("finds rehearsal marks", () => {
    const facts = readSheetFacts({ SourceMeasures: [bar(1), bar(2, { rehearsal: true })] });
    expect(facts.measures.map((m) => m.hasRehearsalMark)).toEqual([false, true]);
  });

  it("uses the score's tempo, falling back to a plainly-moderate default", () => {
    expect(readSheetFacts({ SourceMeasures: [bar(1)], DefaultStartTempoInBpm: 72 }).tempoBpm).toBe(72);
    expect(readSheetFacts({ SourceMeasures: [bar(1)] }).tempoBpm).toBe(DEFAULT_TEMPO_BPM);
    expect(readSheetFacts({ SourceMeasures: [bar(1)], DefaultStartTempoInBpm: 0 }).tempoBpm).toBe(
      DEFAULT_TEMPO_BPM,
    );
  });

  it("degrades to an empty list on a sheet it cannot read, rather than throwing", () => {
    // The caller then leaves OSMD's own capacity-based pagination alone, which is fine.
    expect(readSheetFacts(null).measures).toEqual([]);
    expect(readSheetFacts({ SourceMeasures: "nope" }).measures).toEqual([]);
    expect(readSheetFacts({ SourceMeasures: [{}] }).measures).toEqual([]);
  });
});
