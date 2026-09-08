import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chordPitchAt,
  clientPointToWrapSpace,
  colorNotes,
  computeArrows,
  DRAGGING_COLOR,
  makeBeatLookup,
  PITCH_COLOR,
  PITCH_COLOR_CB,
  pitchColors,
  TIMING_TOL_MS,
} from "./annotate.ts";
import type { NoteResult, PitchResult } from "../api/client.ts";

function res(beat: number, name = "A4", grade = "green"): NoteResult {
  return {
    index: Math.round(beat * 4),
    pitch_name: name,
    target_hz: 440,
    detected_hz: 441,
    cents_off: 4,
    grade: grade as NoteResult["grade"],
    timing_ms_off: null,
    beat_start: beat,
    duration_beats: 1,
  };
}

describe("makeBeatLookup", () => {
  it("matches a result by exact beat and by tiny float drift", () => {
    const lookup = makeBeatLookup([res(0), res(1.5), res(3)]);
    expect(lookup(1.5)?.beat_start).toBe(1.5);
    expect(lookup(1.5 + 0.01)?.beat_start).toBe(1.5); // tuplet drift tolerated
    expect(lookup(0)?.beat_start).toBe(0);
  });

  it("returns null beyond the tolerance and for unmatched beats", () => {
    const lookup = makeBeatLookup([res(0), res(2)]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2.2)).toBeNull();
  });

  it("skips rests and results without a beat", () => {
    const rest = { ...res(1), pitch_name: "rest" };
    const noBeat = { ...res(2), beat_start: undefined };
    const lookup = makeBeatLookup([res(0), rest, noBeat]);
    expect(lookup(1)).toBeNull();
    expect(lookup(2)).toBeNull();
    expect(lookup(0)).not.toBeNull();
  });

  it("annotation constants stay sane", () => {
    expect(Object.keys(PITCH_COLOR).sort()).toEqual(["green", "missing", "red", "yellow"]);
    expect(TIMING_TOL_MS).toBe(50);
  });
});

describe("clientPointToWrapSpace (arrow anchoring under ancestor transforms)", () => {
  const wrap = { offsetWidth: 800, offsetHeight: 600, scrollLeft: 0, scrollTop: 0 };

  it("is a plain offset from the wrap when no transform is active", () => {
    const rect = { left: 100, top: 50, width: 800, height: 600 };
    expect(clientPointToWrapSpace(300, 250, rect, wrap)).toEqual({ left: 200, top: 200 });
  });

  it("divides out a mid-animation ancestor scale (the page-entry spring)", () => {
    // page-in holds the page at scale(0.985); every measured client rect —
    // notehead and wrap alike — shrinks by it. The recovered layout point must
    // be what it will be once the animation lands on scale(1).
    const s = 0.985;
    const rect = { left: 100, top: 50, width: 800 * s, height: 600 * s };
    const pt = clientPointToWrapSpace(100 + 200 * s, 50 + 200 * s, rect, wrap);
    expect(pt.left).toBeCloseTo(200, 6);
    expect(pt.top).toBeCloseTo(200, 6);
  });

  it("adds the wrap's own scroll offsets so arrows ride the sheet", () => {
    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const scrolled = { ...wrap, scrollLeft: 40, scrollTop: 90 };
    expect(clientPointToWrapSpace(10, 20, rect, scrolled)).toEqual({ left: 50, top: 110 });
  });

  it("falls back to scale 1 while the wrap has no layout size yet", () => {
    const rect = { left: 0, top: 0, width: 0, height: 0 };
    const unsized = { offsetWidth: 0, offsetHeight: 0, scrollLeft: 0, scrollTop: 0 };
    expect(clientPointToWrapSpace(25, 30, rect, unsized)).toEqual({ left: 25, top: 30 });
  });
});

// --- Double stops: each notehead wears ITS OWN pitch's verdict ----------------

/** A graded pitch within a chord (server PitchResult). */
function pitch(name: string, hz: number, grade: string, cents: number | null): PitchResult {
  return {
    pitch_name: name,
    target_hz: hz,
    detected_hz: cents == null ? null : hz * Math.pow(2, cents / 1200),
    cents_off: cents,
    grade: grade as PitchResult["grade"],
  };
}

/** A double-stop result: chord-level roll-up + per-pitch breakdown. */
function chordRes(beat: number, pitches: PitchResult[]): NoteResult {
  return {
    ...res(beat, pitches.map((p) => p.pitch_name).join("+"), "red"),
    cents_off: pitches.find((p) => p.cents_off != null)?.cents_off ?? null,
    chord_notes: pitches,
  };
}

// E4/B4 double stop: lower string 30¢ flat (red), upper in tune (green).
const E4_HZ = 329.63;
const B4_HZ = 493.88;
const doubleStop = () =>
  chordRes(0, [pitch("E4", E4_HZ, "red", -30), pitch("B4", B4_HZ, "green", 2)]);

describe("chordPitchAt", () => {
  it("returns null for single notes (no chord_notes)", () => {
    expect(chordPitchAt(res(0), 440)).toBeNull();
  });

  it("matches each notehead to its own chord pitch by frequency", () => {
    expect(chordPitchAt(doubleStop(), E4_HZ)?.pitch_name).toBe("E4");
    expect(chordPitchAt(doubleStop(), B4_HZ)?.pitch_name).toBe("B4");
  });

  it("tolerates enharmonic-spelling drift but not a different pitch", () => {
    expect(chordPitchAt(doubleStop(), E4_HZ * Math.pow(2, 10 / 1200))?.pitch_name).toBe("E4");
    expect(chordPitchAt(doubleStop(), 392)).toBeNull(); // G4 — matches neither
    expect(chordPitchAt(doubleStop(), null)).toBeNull();
  });
});

/** A fake OSMD source note colorNotes can walk. */
function fakeSrcNote(beat: number, hz: number) {
  return {
    isRest: () => false,
    getAbsoluteTimestamp: () => ({ RealValue: beat / 4 }),
    Pitch: { Frequency: hz },
    NoteheadColor: undefined as string | undefined,
  };
}

describe("colorNotes (per-pitch double-stop colours)", () => {
  it("paints each head of a double stop with its own grade, not the roll-up", () => {
    const lo = fakeSrcNote(0, E4_HZ);
    const hi = fakeSrcNote(0, B4_HZ);
    const osmd: any = {
      Sheet: { Instruments: [{ Voices: [{ VoiceEntries: [{ Notes: [lo, hi] }] }] }] },
    };
    colorNotes(osmd, [doubleStop()]);
    expect(lo.NoteheadColor).toBe(PITCH_COLOR.red);
    expect(hi.NoteheadColor).toBe(PITCH_COLOR.green);
  });

  it("falls back to the chord-level grade when a head matches no chord pitch", () => {
    const stray = fakeSrcNote(0, 392); // printed G4 — not in the graded chord
    const osmd: any = {
      Sheet: { Instruments: [{ Voices: [{ VoiceEntries: [{ Notes: [stray] }] }] }] },
    };
    colorNotes(osmd, [doubleStop()]);
    expect(stray.NoteheadColor).toBe(PITCH_COLOR.red); // roll-up grade
  });
});

describe("computeArrows (per-pitch double-stop arrows)", () => {
  const host: any = {
    offsetParent: null,
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 800,
    offsetHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
  };
  const gnote = (src: any) => ({
    sourceNote: src,
    PositionAndShape: { AbsolutePosition: { x: 1, y: 2 } },
  });
  const osmdFor = (...srcs: any[]): any => ({
    GraphicSheet: {
      MeasureList: [[{ staffEntries: [{ graphicalVoiceEntries: [{ notes: srcs.map(gnote) }] }] }]],
    },
    EngravingRules: { UnitInPixels: 10 },
    zoom: 1,
  });

  it("arrows only the off pitch of a double stop, with its own direction", () => {
    const arrows = computeArrows(
      osmdFor(fakeSrcNote(0, E4_HZ), fakeSrcNote(0, B4_HZ)),
      [doubleStop()],
      host,
    );
    expect(arrows).toHaveLength(1); // the in-tune B4 gets no arrow
    expect(arrows[0].dir).toBe("down");
    expect(arrows[0].label).toBe("E4 -30¢ flat");
    expect(arrows[0].color).toBe(PITCH_COLOR.red);
  });

  it("gives opposite heads opposite arrows and distinct keys", () => {
    const both = chordRes(0, [pitch("E4", E4_HZ, "red", -30), pitch("B4", B4_HZ, "yellow", 20)]);
    const arrows = computeArrows(
      osmdFor(fakeSrcNote(0, E4_HZ), fakeSrcNote(0, B4_HZ)),
      [both],
      host,
    );
    expect(arrows.map((a) => a.dir)).toEqual(["down", "up"]);
    expect(new Set(arrows.map((a) => a.key)).size).toBe(2);
    expect(arrows[1].grade).toBe("yellow");
  });

  it("keeps the chord-level arrow for single notes", () => {
    const single = { ...res(0, "A4", "yellow"), cents_off: 18 };
    const arrows = computeArrows(osmdFor(fakeSrcNote(0, 440)), [single], host);
    expect(arrows).toHaveLength(1);
    expect(arrows[0].dir).toBe("up");
    expect(arrows[0].label).toBe("A4 +18¢ sharp");
  });
});

// --- Multi-part scores: the report describes ONE part ------------------------

/** A graded result whose target really is the printed pitch (as the server sends it). */
function pitchedRes(
  beat: number,
  name: string,
  hz: number,
  grade = "green",
  cents: number | null = 4,
): NoteResult {
  return { ...res(beat, name, grade), target_hz: hz, detected_hz: hz, cents_off: cents };
}

/** One instrument's staff, plus its voice entries so their stems can be inspected. */
function part(notes: any[]) {
  const entries = notes.map((n) => ({ Notes: [n], StemColor: undefined as string | undefined }));
  return { instrument: { Voices: [{ VoiceEntries: entries }] }, entries };
}

const A4_HZ = 440;
const B4_HZ_ = 493.88;

describe("colorNotes / computeArrows (a report grades one part of the score)", () => {
  const host: any = {
    offsetParent: null,
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 800,
    offsetHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
  };
  const gnote = (src: any) => ({
    sourceNote: src,
    PositionAndShape: { AbsolutePosition: { x: 1, y: 2 } },
  });

  /** A violin+piano sonata: the graded violin line, and the piano's own notes on the
   *  very same beats (an octave below — a pitch the report never graded). */
  function sonata() {
    const violin = [fakeSrcNote(0, A4_HZ), fakeSrcNote(1, B4_HZ_)];
    const piano = [fakeSrcNote(0, A4_HZ / 2), fakeSrcNote(1, B4_HZ_ / 2)];
    const v = part(violin);
    const p = part(piano);
    const osmd: any = {
      Sheet: { Instruments: [v.instrument, p.instrument] },
      GraphicSheet: {
        MeasureList: [
          [{ staffEntries: [{ graphicalVoiceEntries: [{ notes: [...violin, ...piano].map(gnote) }] }] }],
        ],
      },
      EngravingRules: { UnitInPixels: 10 },
      zoom: 1,
    };
    return { osmd, violin, piano, v, p };
  }

  // The violin's own grades, the second note badly flat and dragging.
  const report = [
    pitchedRes(0, "A4", A4_HZ),
    { ...pitchedRes(1, "B4", B4_HZ_, "red", -38), timing_ms_off: 180 },
  ];

  it("colours the graded part's noteheads and leaves the other instrument's alone", () => {
    const { osmd, violin, piano } = sonata();
    colorNotes(osmd, report);
    expect(violin.map((n) => n.NoteheadColor)).toEqual([PITCH_COLOR.green, PITCH_COLOR.red]);
    expect(piano.map((n) => n.NoteheadColor)).toEqual([undefined, undefined]);
  });

  it("does not put the soloist's timing on the other instrument's stems", () => {
    const { osmd, v, p } = sonata();
    colorNotes(osmd, report);
    expect(v.entries[1].StemColor).toBe(DRAGGING_COLOR); // the violinist did drag
    expect(p.entries[1].StemColor).toBeUndefined();
  });

  it("arrows only the graded part — no advice on notes nobody played", () => {
    const { osmd } = sonata();
    const arrows = computeArrows(osmd, report, host);
    expect(arrows).toHaveLength(1);
    expect(arrows[0].label).toBe("B4 -38¢ flat");
  });

  it("still paints when the take was graded at a different A (a few cents off)", () => {
    // A=442: every target sits ~8 cents above what OSMD prints, which is the same
    // note, not a different one.
    const { osmd, violin } = sonata();
    const sharpA = report.map((r) => ({ ...r, target_hz: r.target_hz * Math.pow(2, 8 / 1200) }));
    colorNotes(osmd, sharpA);
    expect(violin[0].NoteheadColor).toBe(PITCH_COLOR.green);
  });

  it("falls back to beat matching when the sheet spells pitch differently", () => {
    // A transposing part (or a sheet whose pitches the server never resolves): nothing
    // agrees, so withholding every colour would strip the whole report off the page.
    const written = [fakeSrcNote(0, A4_HZ * Math.pow(2, 2 / 12)), fakeSrcNote(1, B4_HZ_ * Math.pow(2, 2 / 12))];
    const w = part(written);
    const osmd: any = { Sheet: { Instruments: [w.instrument] } };
    colorNotes(osmd, report);
    expect(written.map((n) => n.NoteheadColor)).toEqual([PITCH_COLOR.green, PITCH_COLOR.red]);
  });
});

describe("pitchColors (colorblind-safe palette)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the default hues when html[data-cb] is absent", () => {
    expect(pitchColors()).toBe(PITCH_COLOR); // the node test env has no document
  });

  it("swaps to the Okabe–Ito palette when html[data-cb] is set", () => {
    vi.stubGlobal("document", {
      documentElement: { hasAttribute: (n: string) => n === "data-cb" },
    });
    expect(pitchColors()).toBe(PITCH_COLOR_CB);
    expect(pitchColors().green).toBe("#0072b2"); // "in tune" becomes blue
  });
});
