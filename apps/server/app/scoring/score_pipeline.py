"""Score pipeline (Phase 4): MusicXML -> list[ExpectedNote] + tempo.

The "what should have been played" half. Pure music21; never touches audio.
Adapted from https://github.com/29ken/main-tentacles (engine/score_pipeline.py).

Run standalone:  python -m app.scoring.score_pipeline scores/twinkle.musicxml
"""

from __future__ import annotations

from music21 import converter, note, tempo

from .contract import ExpectedNote


def parse_score(musicxml_path: str) -> list[ExpectedNote]:
    """Read a MusicXML file and return the ordered list of expected notes."""
    score = converter.parse(musicxml_path)
    flat = score.flatten()  # notes/rests in time order across all measures

    expected: list[ExpectedNote] = []
    idx = 0
    for element in flat.notesAndRests:
        beat_start = float(element.offset)
        duration_beats = float(element.quarterLength)

        if isinstance(element, note.Note):
            expected.append(
                ExpectedNote(
                    index=idx,
                    pitch_name=element.nameWithOctave,
                    target_hz=round(element.pitch.frequency, 3),
                    beat_start=beat_start,
                    duration_beats=duration_beats,
                    is_rest=False,
                )
            )
            idx += 1
        elif isinstance(element, note.Rest):
            expected.append(
                ExpectedNote(
                    index=idx,
                    pitch_name="rest",
                    target_hz=0.0,
                    beat_start=beat_start,
                    duration_beats=duration_beats,
                    is_rest=True,
                )
            )
            idx += 1
        # Chords are ignored for now — single-line string melodies only.

    return expected


def get_tempo_bpm(musicxml_path: str, default_bpm: float = 120.0) -> float:
    """Read the tempo marking from the score, or fall back to a default."""
    score = converter.parse(musicxml_path)
    marks = score.flatten().getElementsByClass(tempo.MetronomeMark)
    if marks:
        return float(marks[0].number)
    return default_bpm


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "scores/twinkle.musicxml"
    bpm = get_tempo_bpm(path)
    notes = parse_score(path)
    print(f"Tempo: {bpm} BPM")
    print(f"Parsed {len(notes)} elements:\n")
    for n in notes:
        if n.is_rest:
            print(f"  [{n.index:2}] REST            beat {n.beat_start:5.2f}  dur {n.duration_beats}")
        else:
            print(
                f"  [{n.index:2}] {n.pitch_name:4} {n.target_hz:8.2f} Hz  "
                f"beat {n.beat_start:5.2f}  dur {n.duration_beats}"
            )
