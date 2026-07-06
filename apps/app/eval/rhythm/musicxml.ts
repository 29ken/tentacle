/**
 * Minimal MusicXML → note grid parser for the rhythm harness. Handles the
 * subset our eval scores use (single part, divisions, rests, chords, ties,
 * grace notes, backup/forward); NOT a general MusicXML implementation — the
 * app gets real timelines from the server.
 */
import type { PlayTimeline, TimelineNote } from "../../src/live/timeline.ts";

export interface ScoreNote {
  /** Quarter-note beats from the top. */
  beatStart: number;
  durationBeats: number;
  midi: number | null; // null = rest
}

const STEP_SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`));
  return m ? m[1] : null;
}

export function parseScore(xml: string): { notes: ScoreNote[]; bpmHint: number | null } {
  let divisions = 1;
  let cursor = 0; // divisions units
  let prevAdvance = 0;
  const notes: ScoreNote[] = [];
  const bpmMatch = xml.match(/<sound[^>]*\btempo="([\d.]+)"/);
  const bpmHint = bpmMatch ? Number(bpmMatch[1]) : null;

  // Walk elements that move or emit time, in document order.
  const walker = /<divisions>(\d+)<\/divisions>|<backup>[\s\S]*?<\/backup>|<forward>[\s\S]*?<\/forward>|<note[\s>][\s\S]*?<\/note>/g;
  for (const m of xml.matchAll(walker)) {
    const block = m[0];
    if (m[1]) {
      divisions = Number(m[1]);
      continue;
    }
    const dur = Number(tag(block, "duration") ?? 0);
    if (block.startsWith("<backup>")) {
      cursor -= dur;
      continue;
    }
    if (block.startsWith("<forward>")) {
      cursor += dur;
      continue;
    }
    if (/<grace[\s/>]/.test(block)) continue; // no duration of its own
    const isChord = /<chord[\s/>]/.test(block);
    const start = isChord ? cursor - prevAdvance : cursor;
    if (!isChord) {
      cursor += dur;
      prevAdvance = dur;
    }
    const isRest = /<rest[\s/>]/.test(block);
    let midi: number | null = null;
    if (!isRest) {
      const step = tag(block, "step");
      const octave = tag(block, "octave");
      if (!step || octave == null) continue; // unpitched — skip
      midi =
        STEP_SEMITONE[step] + Number(tag(block, "alter") ?? 0) + (Number(octave) + 1) * 12;
    }
    const beatStart = start / divisions;
    const durationBeats = dur / divisions;
    // Tie continuation: extend the note this one is tied from instead of emitting.
    if (/<tie[^>]*type="stop"/.test(block) && !isRest) {
      const prev = [...notes]
        .reverse()
        .find((n) => n.midi === midi && Math.abs(n.beatStart + n.durationBeats - beatStart) < 1e-6);
      if (prev) {
        prev.durationBeats += durationBeats;
        continue;
      }
    }
    if (durationBeats > 0) notes.push({ beatStart, durationBeats, midi });
  }
  notes.sort((a, b) => a.beatStart - b.beatStart);
  return { notes, bpmHint };
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Wrap the parsed grid as the app's PlayTimeline so matchOnsetTimings runs on it. */
export function toTimeline(notes: readonly ScoreNote[], bpm: number, title = "eval"): PlayTimeline {
  const tlNotes: TimelineNote[] = notes.map((n) => {
    const name = n.midi == null ? "rest" : `${NAMES[n.midi % 12]}${Math.floor(n.midi / 12) - 1}`;
    return {
      name,
      display: n.midi == null ? "—" : name,
      beatStart: n.beatStart,
      durationBeats: n.durationBeats,
      isRest: n.midi == null,
      ...(n.midi != null ? { targetHz440: 440 * Math.pow(2, (n.midi - 69) / 12) } : {}),
    };
  });
  const totalBeats = notes.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0);
  return { title, bpm, notes: tlNotes, totalBeats, beatsPerMeasure: 3, pickupBeats: 0 };
}
