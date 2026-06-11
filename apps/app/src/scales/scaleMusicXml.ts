/**
 * Render a built scale (`ScaleNote[]`) to MusicXML — used both to display the
 * notation (OSMD) and to score a recorded take (the server `/analyze` endpoint
 * parses it with music21). One quarter note per scale degree, 4/4, with the
 * chosen tempo as a metronome mark so rhythm scoring lines up. The last measure
 * is padded with rests so every bar is complete.
 */
import type { ScaleNote } from "./scales.ts";

function noteXml(n: ScaleNote): string {
  const alter = n.alter !== 0 ? `<alter>${n.alter}</alter>` : "";
  return (
    `<note><pitch><step>${n.step}</step>${alter}<octave>${n.octave}</octave></pitch>` +
    `<duration>1</duration><type>quarter</type></note>`
  );
}

const REST_XML = "<note><rest/><duration>1</duration><type>quarter</type></note>";

export function scaleToMusicXml(
  notes: ScaleNote[],
  bpm: number,
  title: string,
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
        ? "<attributes><divisions>1</divisions><key><fifths>0</fifths></key>" +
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
