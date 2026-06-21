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


def _pitch_set(e: NoteEvent) -> set[int]:
    """All MIDI pitches sounding at this event (a double stop -> two pitches).

    Falls back to the single ``midi`` for events built before ``pitches`` existed.
    """
    return set(e.pitches) if e.pitches else ({e.midi} if e.midi is not None else set())


def compare_notes(
    ground_truth: list[NoteEvent],
    predicted: list[NoteEvent],
    onset_tol_ql: float = 0.25,
) -> AccuracyReport:
    """Greedy onset alignment of two note streams, scored at the *pitch* level.

    Notes are matched by onset (within tolerance); at a matched onset the two
    pitch sets are compared so a double stop is right only when *both* pitches
    are right. For monophonic music every set has one pitch, so this reduces
    exactly to the old note-level metric. Counts (correct/wrong/missed/extra) are
    pitch-granular: a half-read double stop is one correct + one missed, not a
    free pass for getting the top note.
    """
    gt = _pitched(ground_truth)
    pred = _pitched(predicted)
    gt_sets = [_pitch_set(e) for e in gt]
    pred_sets = [_pitch_set(e) for e in pred]
    used_pred: set[int] = set()
    matches: list[tuple[int, int, str]] = []
    correct = wrong_pitch = missed = 0

    for gi, g in enumerate(gt):
        gset = gt_sets[gi]
        # Closest unused predicted onset within tolerance, preferring the one whose
        # pitch set overlaps the ground truth most (the right chord over a near one).
        best: tuple[int, float, int] | None = None  # (overlap, -dist, pi)
        for pi, p in enumerate(pred):
            if pi in used_pred:
                continue
            dist = abs(p.onset_ql - g.onset_ql)
            if dist > onset_tol_ql:
                continue
            overlap = len(gset & pred_sets[pi])
            cand = (overlap, -dist, pi)
            if best is None or cand > best:
                best = cand
        if best is None:
            missed += len(gset)  # no predicted note at this onset at all
            continue
        pi = best[2]
        used_pred.add(pi)
        pset = pred_sets[pi]
        inter = gset & pset
        gt_only = gset - pset      # printed pitches the engine missed here
        pred_only = pset - gset    # pitches the engine invented here
        subs = min(len(gt_only), len(pred_only))  # count as wrong-pitch substitutions
        correct += len(inter)
        wrong_pitch += subs
        missed += len(gt_only) - subs
        matches.append((gi, pi, "ok" if gset == pset else "wrong_pitch"))

    # Extra = every predicted pitch that wasn't matched to a ground-truth pitch:
    # the surplus pitches inside matched chords plus all pitches of unmatched notes.
    total_pred = sum(len(s) for s in pred_sets)
    extra = total_pred - (correct + wrong_pitch)

    return AccuracyReport(
        total_ground_truth=sum(len(s) for s in gt_sets),
        total_predicted=total_pred,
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
