/**
 * Render a built scale (`ScaleNote[]`) to MusicXML — used both to display the
 * notation (OSMD) and to score a recorded take (the server `/analyze` endpoint
 * parses it with music21). One quarter note per scale degree, 4/4, with the
 * chosen tempo as a metronome mark so rhythm scoring lines up. The last measure
 * is padded with rests so every bar is complete, and closed with a final
 * (thin-thick) barline so the exercise reads as ended. The key signature (`fifths`)
 * lets diatonic scales print their sharps/flats once, up front, instead of on
 * every note.
 */
import type { ScaleNote } from "./scales.ts";
import type { ExerciseSlot } from "./exercises.ts";

// MusicXML accidental names by <alter>. Only used when a note opts in via
// `showAccidental` (a cautionary glyph the key signature would otherwise hide).
const ACCIDENTAL_NAMES: Record<number, string> = {
  [-2]: "flat-flat",
  [-1]: "flat",
  0: "natural",
  1: "sharp",
  2: "double-sharp",
};

// A single pitch. `chord` marks the 2nd+ pitch of a double stop / chord: MusicXML
// puts `<chord/>` first inside the note so it stacks on the previous one's beat
// instead of advancing time.
function noteXml(n: ScaleNote, chord = false): string {
  const alter = n.alter !== 0 ? `<alter>${n.alter}</alter>` : "";
  // The <accidental> is display-only (music21 reads <alter> for the pitch); it
  // belongs after <type> in the MusicXML note order.
  const accidental = n.showAccidental
    ? `<accidental>${ACCIDENTAL_NAMES[n.alter] ?? "natural"}</accidental>`
    : "";
  return (
    `<note>${chord ? "<chord/>" : ""}<pitch><step>${n.step}</step>${alter}<octave>${n.octave}</octave></pitch>` +
    `<duration>1</duration><type>quarter</type>${accidental}</note>`
  );
}

// One beat's worth of notes: a single note, or a double stop / chord where every
// pitch after the first carries <chord/> so they sound together on one beat.
function slotXml(slot: ExerciseSlot): string {
  return slot.pitches.map((n, i) => noteXml(n, i > 0)).join("");
}

const REST_XML = "<note><rest/><duration>1</duration><type>quarter</type></note>";

/** Strip the three characters that would break the document. Titles are player-supplied. */
const esc = (s: string): string => s.replace(/[<>&]/g, "");

/** How many rest beats pad a run of slots out to a whole 4/4 bar (0 when it already fills one). */
export function sectionPadding(slotCount: number): number {
  return (4 - (slotCount % 4)) % 4;
}

/** The `<direction>` that prints a section's name over its first bar. */
function sectionWords(title: string): string {
  return (
    '<direction placement="above"><direction-type>' +
    `<words font-weight="bold">${esc(title)}</words>` +
    "</direction-type></direction>"
  );
}

/** The document shell every builder here shares. */
function scoreXml(title: string, partName: string, measures: string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" ' +
    '"http://www.musicxml.org/dtds/partwise.dtd">' +
    '<score-partwise version="3.1">' +
    `<work><work-title>${esc(title)}</work-title></work>` +
    `<part-list><score-part id="P1"><part-name>${esc(partName)}</part-name></score-part></part-list>` +
    `<part id="P1">${measures.join("")}</part>` +
    "</score-partwise>"
  );
}

/**
 * One titled block of a fundamentals sheet: its own key signature over its own run
 * of beat slots. Several of these are what makes a generated sheet a PAGE — scale,
 * then its arpeggio, then broken thirds — instead of a lone four-bar drill.
 */
export interface SheetSection {
  title: string;
  slots: ExerciseSlot[];
  fifths: number;
}

/**
 * Render a multi-section fundamentals sheet: one part, each section opening with its
 * name over the bar and its key signature (printed only where it CHANGES, as an
 * engraver would), and closed by a double barline — the last by a final one.
 *
 * Every section is padded out to a whole bar, so a section always starts on a downbeat.
 * That padding is deliberately mirrored beat-for-beat by `sheetToTimeline`: the printed
 * page and the played timeline share one beat space, which is what lets the playback
 * cursor sit on the right note and the grader line up with what's on the paper.
 */
export function sheetToMusicXml(sections: SheetSection[], bpm: number, title: string): string {
  const live = sections.filter((s) => s.slots.length > 0);
  if (live.length === 0) return scoreXml(title, "Fundamentals", []);

  const tempo = Math.round(bpm);
  const tempoXml =
    `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>` +
    `<per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`;

  const measures: string[] = [];
  let number = 0;
  let printedFifths: number | null = null;

  live.forEach((section, si) => {
    const cells = [
      ...section.slots.map(slotXml),
      ...Array(sectionPadding(section.slots.length)).fill(REST_XML),
    ];
    for (let i = 0; i < cells.length; i += 4) {
      number += 1;
      const opening = i === 0;
      const closing = i + 4 >= cells.length;
      let head = "";
      if (number === 1) {
        head =
          `<attributes><divisions>1</divisions><key><fifths>${section.fifths}</fifths></key>` +
          "<time><beats>4</beats><beat-type>4</beat-type></time>" +
          "<clef><sign>G</sign><line>2</line></clef></attributes>" +
          tempoXml;
      } else if (opening && section.fifths !== printedFifths) {
        head = `<attributes><key><fifths>${section.fifths}</fifths></key></attributes>`;
      }
      const bar = closing
        ? `<barline location="right"><bar-style>${
            si === live.length - 1 ? "light-heavy" : "light-light"
          }</bar-style></barline>`
        : "";
      measures.push(
        `<measure number="${number}">${head}${opening ? sectionWords(section.title) : ""}` +
          `${cells.slice(i, i + 4).join("")}${bar}</measure>`,
      );
    }
    printedFifths = section.fifths;
  });

  return scoreXml(title, "Fundamentals", measures);
}

// The thin-then-thick line that says "the music ends here". It closes the last
// measure so a generated exercise looks finished rather than cut off mid-page.
const FINAL_BARLINE_XML = '<barline location="right"><bar-style>light-heavy</bar-style></barline>';

/**
 * Render an exercise (`ExerciseSlot[]`) to MusicXML — one beat per slot, so a
 * double stop's pitches stack on one beat via `<chord/>`. This is the general
 * form; `scaleToMusicXml` is the single-note special case.
 */
export function exerciseToMusicXml(
  slots: ExerciseSlot[],
  bpm: number,
  title: string,
  fifths = 0,
  withTempo = true,
): string {
  const tempo = Math.round(bpm);
  const cells: string[] = [
    ...slots.map(slotXml),
    ...Array(sectionPadding(slots.length)).fill(REST_XML),
  ];

  const tempoXml = withTempo
    ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>` +
      `<per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`
    : "";

  const measures: string[] = [];
  for (let i = 0; i < cells.length; i += 4) {
    const number = i / 4 + 1;
    const attrs =
      number === 1
        ? `<attributes><divisions>1</divisions><key><fifths>${fifths}</fifths></key>` +
          "<time><beats>4</beats><beat-type>4</beat-type></time>" +
          "<clef><sign>G</sign><line>2</line></clef></attributes>" +
          tempoXml
        : "";
    // A `<barline>` belongs after the notes it follows, so the final one closes
    // the last measure only.
    const end = i + 4 >= cells.length ? FINAL_BARLINE_XML : "";
    measures.push(
      `<measure number="${number}">${attrs}${cells.slice(i, i + 4).join("")}${end}</measure>`,
    );
  }

  return scoreXml(title, "Scale", measures);
}

/**
 * Render a plain scale/arpeggio (one note per beat) — the single-note special case
 * of `exerciseToMusicXml`. `fifths` is the key signature (see scales.ts `keyFifths`):
 * the notes still carry their exact <alter>, so a renderer hides the accidentals the
 * signature implies and music21 scores the same pitches regardless.
 */
export function scaleToMusicXml(
  notes: ScaleNote[],
  bpm: number,
  title: string,
  fifths = 0,
  withTempo = true,
): string {
  return exerciseToMusicXml(
    notes.map((n) => ({ pitches: [n] })),
    bpm,
    title,
    fifths,
    withTempo,
  );
}
