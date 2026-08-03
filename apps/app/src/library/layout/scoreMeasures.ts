/**
 * The musical facts `pageBreaks.heuristicBreaks` needs, read off OSMD's already-parsed sheet.
 *
 * WHY OSMD AND NOT THE XML: `pageBreaks.ts` is deliberately not an XML parser — it scans for
 * four constructs and nothing else — but the heuristic it implements needs durations, trailing
 * rests, barline styles and rehearsal marks, which is most of a MusicXML reader. We already
 * pay for one: `osmd.load(xml)` builds a fully-parsed `MusicSheet` before anything is drawn.
 * Reading the answer out of that model costs a walk over the measure list, versus writing (and
 * being wrong about) a second parser. The cost is that this runs AFTER the first load, which is
 * why `ScoreView` computes breaks post-load and re-renders only if they change anything.
 *
 * WHY IT DEGRADES INSTEAD OF FAILING: every field below is optional in practice — OSMD renames
 * things between minor versions, and a score may genuinely have no rehearsal marks or no double
 * barlines. A missing field yields the neutral value (0 rest beats, no bonus), and the heuristic
 * then reduces to pure capacity filling, which is exactly what it should do when there is no
 * musical evidence to prefer one break over another. Throwing here, by contrast, would take
 * down pagination on a score that renders perfectly well.
 */
import type { MeasureInfo } from "./pageBreaks.ts";
import { printedMeasureNumber } from "./printedNumber.ts";

type Dict = Record<string, unknown>;

const dict = (v: unknown): Dict | null =>
  typeof v === "object" && v !== null ? (v as Dict) : null;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function pick(o: Dict | null, ...keys: string[]): unknown {
  if (!o) return undefined;
  for (const k of keys) {
    const v = o[k];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

/**
 * Quarter-note beats in an OSMD `Fraction`.
 *
 * OSMD measures time in WHOLE notes (`RealValue`), the same convention `placeCursorAtBeat`
 * converts with — a 4/4 bar is RealValue 1. The scoring timeline, `pageBreaks`, and every
 * user-facing tempo in this app are in quarter notes, so the *4 belongs here, once.
 */
const BEATS_PER_WHOLE = 4;

function beatsOf(fraction: unknown): number {
  const real = num(pick(dict(fraction), "RealValue", "realValue"));
  return real === null ? 0 : real * BEATS_PER_WHOLE;
}

/**
 * MusicXML's `bar-style` values that read as a section end.
 *
 * A double barline or a final barline is the composer saying "a section ends here" — the
 * `SECTION_END_BONUS` in `pageBreaks.ts` exists to prefer turning the page where the music
 * already breathes. A repeat barline is deliberately NOT in this set: the player often has to
 * jump BACK across it, so a page turn there is the worst possible place, not the best.
 */
const SECTION_END_BAR_STYLES = new Set(["double", "light-light", "light-heavy", "final", "end"]);

function isSectionEnd(measure: Dict | null): boolean {
  const style = pick(measure, "endingBarStyleXml", "EndingBarStyleXml", "endingBarStyle");
  if (typeof style === "string" && SECTION_END_BAR_STYLES.has(style.toLowerCase())) return true;
  // OSMD also exposes the enum form; 1..3 are its double/heavy variants in every version that
  // has the field. Treated as evidence only when the string form said nothing.
  const enumValue = num(pick(measure, "endingBarStyleEnum", "EndingBarStyleEnum"));
  return enumValue !== null && enumValue >= 1 && enumValue <= 3;
}

function hasRehearsalMark(measure: Dict | null): boolean {
  if (pick(measure, "rehearsalExpression", "RehearsalExpression") !== undefined) return true;
  for (const container of list(pick(measure, "TempoExpressions", "tempoExpressions"))) {
    if (dict(container)) return true;
  }
  return false;
}

/**
 * Trailing rest in the played part, in beats — the page-turn opportunity itself.
 *
 * Measured on the FIRST staff only. This app renders single-line parts (a violin part, a
 * generated scale), and where a score does have several staves the player is reading one of
 * them; averaging across staves would report "no rest" for a bar where the violin is tacet
 * simply because the piano is playing, which would suppress exactly the breaks the heuristic
 * exists to find.
 *
 * Walked from the END backwards and stopped at the first sounding note, because a rest in the
 * middle of a bar buys the player nothing — only a rest that runs to the barline gives them a
 * free hand at the moment the page has to move.
 */
function trailingRestBeats(measure: Dict | null): number {
  const containers = list(
    pick(measure, "VerticalSourceStaffEntryContainers", "verticalSourceStaffEntryContainers"),
  );
  let rest = 0;
  for (let i = containers.length - 1; i >= 0; i--) {
    const entries = list(pick(dict(containers[i]), "StaffEntries", "staffEntries"));
    const entry = dict(entries[0]);
    if (!entry) continue;
    let sounding = false;
    let restBeats = 0;
    for (const ve of list(pick(entry, "VoiceEntries", "voiceEntries"))) {
      for (const note of list(pick(dict(ve), "Notes", "notes"))) {
        const n = dict(note);
        const isRest = pick(n, "isRest", "IsRest");
        const dur = beatsOf(pick(n, "Length", "length", "Duration", "duration"));
        if (isRest === true || (typeof isRest === "function" && (isRest as () => boolean).call(n))) {
          restBeats = Math.max(restBeats, dur);
        } else {
          sounding = true;
        }
      }
    }
    if (sounding) break;
    rest += restBeats;
  }
  return rest;
}

export interface SheetFacts {
  measures: MeasureInfo[];
  /** Beats per minute for the turn calculation; the score's own marking when it has one. */
  tempoBpm: number;
}

/**
 * Fallback tempo when the score carries no marking, in BPM.
 *
 * The heuristic converts rest BEATS into free SECONDS to price a page turn, so it needs some
 * tempo. 100 is a plainly-moderate default; being wrong by a factor of 1.5 shifts which of two
 * candidate breaks wins occasionally, and never produces an invalid layout — `heuristicBreaks`
 * guarantees its structural properties (no one-measure page, ascending, in-range) regardless.
 */
export const DEFAULT_TEMPO_BPM = 100;

/** Read the measure list. An unreadable sheet yields an empty list, and the caller then simply
 *  leaves OSMD's own capacity-based pagination alone — which is a perfectly good layout. */
export function readSheetFacts(sheet: unknown): SheetFacts {
  const s = dict(sheet);
  const sources = list(pick(s, "SourceMeasures", "sourceMeasures"));
  const measures: MeasureInfo[] = [];
  for (const raw of sources) {
    const m = dict(raw);
    const number = num(pick(m, "MeasureNumber", "measureNumber"));
    if (number === null) continue;
    const xml = num(pick(m, "MeasureNumberXML", "measureNumberXML"));
    measures.push({
      number,
      printed: printedMeasureNumber(number, xml),
      beats: beatsOf(pick(m, "Duration", "duration")),
      restBeatsAtEnd: trailingRestBeats(m),
      isSectionEnd: isSectionEnd(m),
      hasRehearsalMark: hasRehearsalMark(m),
    });
  }
  const bpm = num(pick(s, "DefaultStartTempoInBpm", "defaultStartTempoInBpm"));
  return { measures, tempoBpm: bpm !== null && bpm > 0 ? bpm : DEFAULT_TEMPO_BPM };
}
