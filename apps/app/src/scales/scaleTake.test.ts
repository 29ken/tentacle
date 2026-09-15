import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scaleTakeRecord, shouldLogTake, takeContext, type TakeSnapshot } from "./scaleTake.ts";
import { buildExercise, exerciseLabel, exerciseSpecKey, type ExerciseParams } from "./exercises.ts";
import { keyFifths, rootByName, scaleTypeById } from "./scales.ts";
import { exerciseToMusicXml } from "./scaleMusicXml.ts";
import { exerciseToTimeline } from "../live/timeline.ts";
import type { LiveNoteState } from "../live/useLiveScore.ts";

const MAJOR = scaleTypeById("ionian");

function snapshot(rootName: string, bpm = 80): TakeSnapshot {
  const root = rootByName(rootName);
  const params: ExerciseParams = {
    root,
    type: MAJOR,
    startOctave: 4,
    octaves: 1,
    direction: "updown",
  };
  const label = exerciseLabel("scales", params);
  const slots = buildExercise("scales", params);
  const fifths = keyFifths(root, MAJOR);
  return {
    bpm,
    gradedXml: exerciseToMusicXml(slots, bpm, label, fifths, true),
    displayXml: exerciseToMusicXml(slots, bpm, label, fifths, false),
    label,
    fifths,
    sheetKey: `scale:${exerciseSpecKey("scales", params)}`,
    timeline: exerciseToTimeline(label, bpm, slots),
  };
}

function played(n: number, total: number): LiveNoteState[] {
  return Array.from({ length: total }, (_, i) => ({
    note: "A4",
    isRest: false,
    // null = never reached, exactly what a stopped-early take leaves behind.
    grade: i < n ? ("green" as const) : null,
    cents: i < n ? 2 : null,
    extentCents: null,
  }));
}

describe("shouldLogTake", () => {
  it("logs a take that ran to the end", () => {
    expect(shouldLogTake({ phase: "done", overall: 91, partial: false })).toBe(true);
  });

  it("never logs a take stopped early: it was graded on the notes reached only", () => {
    expect(shouldLogTake({ phase: "done", overall: 100, partial: true })).toBe(false);
  });

  it("logs nothing before the take is done or scored", () => {
    expect(shouldLogTake({ phase: "playing", overall: null, partial: false })).toBe(false);
    expect(shouldLogTake({ phase: "done", overall: null, partial: false })).toBe(false);
  });
});

describe("scaleTakeRecord", () => {
  const take = snapshot("A");
  const total = take.timeline.notes.length;

  it("returns no row for a stopped-early take, however well the reached notes scored", () => {
    const rec = scaleTakeRecord(
      take,
      { phase: "done", overall: 100, partial: true, notes: played(3, total) },
      440,
      false,
      "2026-09-13T10:00:00.000Z",
    );
    expect(rec).toBeNull();
  });

  it("files a full take under the take's own label, tempo and sheet slot", () => {
    const rec = scaleTakeRecord(
      take,
      { phase: "done", overall: 88, partial: false, notes: played(total, total) },
      440,
      false,
      "2026-09-13T10:00:00.000Z",
    );
    expect(rec).not.toBeNull();
    expect(rec!.run.key).toBe(`scale:${take.label}`);
    expect(rec!.run.title).toBe(take.label);
    expect(rec!.run.kind).toBe("live");
    expect(rec!.run.bpm).toBe(80);
    expect(rec!.run.overall).toBe(88);
    expect(rec!.run.grades.green).toBe(total);
    expect(rec!.run.detail?.sheetKey).toBe(take.sheetKey);
    expect(rec!.sheet).toEqual({ key: take.sheetKey, xml: take.displayXml });
    expect(rec!.run.detail?.notes).toHaveLength(total);
  });
});

describe("takeContext", () => {
  it("describes a live take by what was on the stand at Play, not the controls now", () => {
    const atPlay = snapshot("A", 60);
    const now = snapshot("D", 100);
    for (const phase of ["countin", "playing", "done"]) {
      expect(takeContext(atPlay, now, phase)).toBe(atPlay);
    }
    const ctx = takeContext(atPlay, now, "done");
    expect(ctx.label).toBe(atPlay.label);
    expect(ctx.fifths).toBe(3);
    expect(ctx.bpm).toBe(60);
    expect(ctx.displayXml).toBe(atPlay.displayXml);
    expect(ctx.gradedXml).toBe(atPlay.gradedXml);
    expect(ctx.sheetKey).toBe(atPlay.sheetKey);
  });

  it("falls back to the controls for a take that predates any snapshot (an upload)", () => {
    const now = snapshot("D", 100);
    expect(takeContext(null, now, "idle")).toBe(now);
    expect(takeContext(null, now, "done")).toBe(now);
  });

  it("describes the controls again once a take is abandoned", () => {
    // Reset drops the run and returns to idle with nothing of it on screen; the
    // snapshot is still set until the next Play, and must not head the next scale.
    const atPlay = snapshot("A", 60);
    const now = snapshot("D", 100);
    expect(takeContext(atPlay, now, "idle")).toBe(now);
  });

  // Nothing here renders, so what the screen does with the context is checked in
  // its source: the two readers that once took the controls instead. The report,
  // the annotated sheet and the history row already read the frozen take; the
  // heading over them and the name "Hear your take" exports had not, so tapping
  // the next routine chip before reading the result put the score under the new
  // scale's name and saved the recording under it too.
  const SCREEN = readFileSync(new URL("./ScalePractice.tsx", import.meta.url), "utf8");

  /** The opening tags of every `<Name` element, props included. */
  function elements(name: string): string[] {
    const out: string[] = [];
    for (const m of SCREEN.matchAll(new RegExp(`<${name}\\s`, "g"))) {
      const at = m.index;
      let depth = 0;
      for (let i = at; i < SCREEN.length; i++) {
        if (SCREEN[i] === "{") depth++;
        else if (SCREEN[i] === "}") depth--;
        else if (SCREEN[i] === ">" && depth === 0) {
          out.push(SCREEN.slice(at, i));
          break;
        }
      }
    }
    expect(out, `${name} is gone`).not.toHaveLength(0);
    return out;
  }

  it("heads the live panel for the take it shows", () => {
    expect(elements("LivePlayView")[0]).toMatch(/\btitle=\{take\.label\}/);
  });

  it("names the take's recording by the take", () => {
    const player = elements("RecordingPlayer").find((el) => el.includes('label="Hear your take"'));
    expect(player).toMatch(/\bexportName=\{take\.label\}/);
  });
});
