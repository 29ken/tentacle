"""Generate the OMR ground-truth test fixtures (run to regenerate).

    python testdata/omr/_generate.py

Produces, next to this file:
  * scale_c_major.musicxml        — ground truth: one-octave C major, 4/4,
                                    eight quarter notes across two full measures.
  * scale_c_major_errors.musicxml — a deliberately wrong "prediction": one
                                    substituted pitch (E4->F4) and one dropped
                                    note (measure 2 left underfull).

These let the accuracy harness and the deterministic validators be tested
against a known answer, so Phase 1's 99% target is measurable.
"""

from __future__ import annotations

from pathlib import Path

from music21 import meter, note, stream

HERE = Path(__file__).parent

C_MAJOR_OCTAVE = [60, 62, 64, 65, 67, 69, 71, 72]  # C4 D4 E4 F4 G4 A4 B4 C5


def _score(midis_per_measure: list[list[int]], title: str) -> stream.Score:
    score = stream.Score()
    part = stream.Part()
    part.partName = "Violin"
    for i, midis in enumerate(midis_per_measure):
        m = stream.Measure(number=i + 1)
        if i == 0:
            m.append(meter.TimeSignature("4/4"))
        for midi in midis:
            n = note.Note()
            n.pitch.midi = midi
            n.quarterLength = 1.0
            m.append(n)
        part.append(m)
    score.append(part)
    score.metadata = None
    return score


def main() -> None:
    # makeNotation=False so we write exactly the notes given (no auto-padding),
    # matching how the pipeline normalizes — see musicxml.normalize().
    truth = _score([C_MAJOR_OCTAVE[:4], C_MAJOR_OCTAVE[4:]], "C major scale")
    truth.write("musicxml", fp=str(HERE / "scale_c_major.musicxml"), makeNotation=False)

    # Prediction with errors:
    #   measure 1: E4 (64) mis-read as F4 (65)  -> substitution
    #   measure 2: drop the last note (C5)       -> underfull measure + missed note
    m1 = [60, 62, 65, 65]
    m2 = [67, 69, 71]
    errs = _score([m1, m2], "C major scale (with errors)")
    errs.write(
        "musicxml", fp=str(HERE / "scale_c_major_errors.musicxml"), makeNotation=False
    )

    print("wrote scale_c_major.musicxml and scale_c_major_errors.musicxml")


if __name__ == "__main__":
    main()
