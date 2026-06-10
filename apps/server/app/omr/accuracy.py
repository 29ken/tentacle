"""Note-level OMR accuracy harness (Phase 1 measurement).

This is what makes the "99%" target *measurable*: given a ground-truth
MusicXML and a predicted MusicXML, align their note streams and report
precision / recall / F1 plus a single headline ``note_accuracy``.

Matching model (suited to monophonic single-staff string music):

  * Notes are matched by **onset** within a tolerance (default 1/4 of a
    quarter note) and then by **pitch**.
  * Onset matches + pitch matches            => correct hit.
  * Onset matches + pitch differs            => substitution (wrong pitch).
  * Ground-truth note with no onset match    => deletion (missed note).
  * Predicted note with no onset match       => insertion (extra note).

Rests are ignored for the note-accuracy figure (a missing rest doesn't change
which pitches the player performs) but the matcher is rest-aware so onsets line
up correctly.

``note_accuracy = correct / total_ground_truth_notes`` — the fraction of the
real notes that were transcribed at the right time *and* pitch. F1 additionally
penalizes spurious extra notes.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .musicxml import NoteEvent, extract_notes, load_score


@dataclass
class AccuracyReport:
    total_ground_truth: int
    total_predicted: int
    correct: int
    wrong_pitch: int
    missed: int
    extra: int
    # (gt_index, pred_index, "ok"|"wrong_pitch") for inspection / UI.
    matches: list[tuple[int, int, str]] = field(default_factory=list)

    @property
    def note_accuracy(self) -> float:
        if self.total_ground_truth == 0:
            return 1.0 if self.total_predicted == 0 else 0.0
        return self.correct / self.total_ground_truth

    @property
    def precision(self) -> float:
        if self.total_predicted == 0:
            return 1.0 if self.total_ground_truth == 0 else 0.0
        return self.correct / self.total_predicted

    @property
    def recall(self) -> float:
        if self.total_ground_truth == 0:
            return 1.0
        return self.correct / self.total_ground_truth

    @property
    def f1(self) -> float:
        p, r = self.precision, self.recall
        return 0.0 if (p + r) == 0 else 2 * p * r / (p + r)

    def summary(self) -> dict[str, float | int]:
        return {
            "note_accuracy": round(self.note_accuracy, 4),
            "precision": round(self.precision, 4),
            "recall": round(self.recall, 4),
            "f1": round(self.f1, 4),
            "correct": self.correct,
            "wrong_pitch": self.wrong_pitch,
            "missed": self.missed,
            "extra": self.extra,
            "total_ground_truth": self.total_ground_truth,
            "total_predicted": self.total_predicted,
        }


def _pitched(events: list[NoteEvent]) -> list[NoteEvent]:
    return [e for e in events if not e.is_rest]


def compare_notes(
    ground_truth: list[NoteEvent],
    predicted: list[NoteEvent],
    onset_tol_ql: float = 0.25,
) -> AccuracyReport:
    """Greedy onset-then-pitch alignment of two pitched note streams."""
    gt = _pitched(ground_truth)
    pred = _pitched(predicted)
    used_pred: set[int] = set()
    matches: list[tuple[int, int, str]] = []
    correct = wrong_pitch = 0

    for gi, g in enumerate(gt):
        # Find the closest unused predicted note within the onset tolerance,
        # preferring one with a matching pitch when several are in range.
        best: tuple[float, int, bool] | None = None  # (onset_dist, pi, pitch_ok)
        for pi, p in enumerate(pred):
            if pi in used_pred:
                continue
            dist = abs(p.onset_ql - g.onset_ql)
            if dist > onset_tol_ql:
                continue
            pitch_ok = p.midi == g.midi
            cand = (dist, pi, pitch_ok)
            if best is None:
                best = cand
            else:
                # Prefer pitch match; then smaller onset distance.
                if (pitch_ok, -dist) > (best[2], -best[0]):
                    best = cand
        if best is None:
            continue
        _, pi, pitch_ok = best
        used_pred.add(pi)
        if pitch_ok:
            correct += 1
            matches.append((gi, pi, "ok"))
        else:
            wrong_pitch += 1
            matches.append((gi, pi, "wrong_pitch"))

    matched_pred = len(used_pred)
    missed = len(gt) - len([m for m in matches])  # gt notes with no match at all
    extra = len(pred) - matched_pred

    return AccuracyReport(
        total_ground_truth=len(gt),
        total_predicted=len(pred),
        correct=correct,
        wrong_pitch=wrong_pitch,
        missed=missed,
        extra=extra,
        matches=matches,
    )


def compare_musicxml(
    ground_truth_xml: str, predicted_xml: str, onset_tol_ql: float = 0.25
) -> AccuracyReport:
    """Convenience wrapper: parse both MusicXML sources, then compare notes."""
    gt = extract_notes(load_score(ground_truth_xml))
    pred = extract_notes(load_score(predicted_xml))
    return compare_notes(gt, pred, onset_tol_ql=onset_tol_ql)
