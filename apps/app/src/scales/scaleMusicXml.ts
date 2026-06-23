/**
 * Render a built scale (`ScaleNote[]`) to MusicXML — used both to display the
 * notation (OSMD) and to score a recorded take (the server `/analyze` endpoint
 * parses it with music21). One quarter note per scale degree, 4/4, with the
 * chosen tempo as a metronome mark so rhythm scoring lines up. The last measure
 * is padded with rests so every bar is complete. The key signature (`fifths`)
 * lets diatonic scales print their sharps/flats once, up front, instead of on
 * every note.
 */
import type { ScaleNote } from "./scales.ts";

// MusicXML accidental names by <alter>. Only used when a note opts in via
// `showAccidental` (a cautionary glyph the key signature would otherwise hide).
const ACCIDENTAL_NAMES: Record<number, string> = {
  [-2]: "flat-flat",
  [-1]: "flat",
  0: "natural",
  1: "sharp",
  2: "double-sharp",
};

function noteXml(n: ScaleNote): string {
  const alter = n.alter !== 0 ? `<alter>${n.alter}</alter>` : "";
  // The <accidental> is display-only (music21 reads <alter> for the pitch); it
  // belongs after <type> in the MusicXML note order.
  const accidental = n.showAccidental
    ? `<accidental>${ACCIDENTAL_NAMES[n.alter] ?? "natural"}</accidental>`
    : "";
  return (
    `<note><pitch><step>${n.step}</step>${alter}<octave>${n.octave}</octave></pitch>` +
    `<duration>1</duration><type>quarter</type>${accidental}</note>`
  );
}

const REST_XML = "<note><rest/><duration>1</duration><type>quarter</type></note>";

export function scaleToMusicXml(
  notes: ScaleNote[],
  bpm: number,
  title: string,
  // Key signature as a circle-of-fifths count (+sharps / −flats); 0 = none. The
  // notes still carry their exact <alter>, so a renderer suppresses the accidentals
  // the signature already implies and draws only the out-of-key ones, and music21
  // scores the same pitches regardless. See scales.ts `keyFifths`.
  fifths = 0,
  withTempo = true,
): string {
  const tempo = Math.round(bpm);
  const padded = notes.length % 4 === 0 ? 0 : 4 - (notes.length % 4);
  const cells: string[] = [...notes.map(noteXml), ...Array(padded).fill(REST_XML)];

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
    measures.push(`<measure number="${number}">${attrs}${cells.slice(i, i + 4).join("")}</measure>`);
  }

  const safeTitle = title.replace(/[<>&]/g, "");
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" ' +
    '"http://www.musicxml.org/dtds/partwise.dtd">' +
    '<score-partwise version="3.1">' +
    `<work><work-title>${safeTitle}</work-title></work>` +
    '<part-list><score-part id="P1"><part-name>Scale</part-name></score-part></part-list>' +
    `<part id="P1">${measures.join("")}</part>` +
    "</score-partwise>"
  );
}
