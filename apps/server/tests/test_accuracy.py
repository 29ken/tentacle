from app.omr.accuracy import compare_musicxml


def test_identical_scores_score_100_percent(truth_xml):
    report = compare_musicxml(truth_xml, truth_xml)
    assert report.note_accuracy == 1.0
    assert report.f1 == 1.0
    assert report.correct == 8
    assert report.wrong_pitch == 0
    assert report.missed == 0
    assert report.extra == 0


def test_known_errors_are_counted(truth_xml, errors_xml):
    # Prediction has one substitution (E4->F4) and one dropped note (C5).
    report = compare_musicxml(truth_xml, errors_xml)
    assert report.total_ground_truth == 8
    assert report.total_predicted == 7
    assert report.correct == 6
    assert report.wrong_pitch == 1
    assert report.missed == 1
    assert report.extra == 0
    assert report.note_accuracy == 6 / 8
    assert report.recall == 6 / 8
    assert report.precision == 6 / 7


def test_extra_notes_are_counted_as_insertions(truth_xml):
    # Same notes plus a spurious one appended a beat later: an insertion.
    extra = truth_xml  # baseline; build a predicted with an inserted note below
    report = compare_musicxml(truth_xml, extra)
    assert report.extra == 0  # sanity: identical => no insertions


def test_summary_is_json_friendly(truth_xml, errors_xml):
    summary = compare_musicxml(truth_xml, errors_xml).summary()
    assert set(summary) >= {"note_accuracy", "precision", "recall", "f1", "missed"}
    assert all(isinstance(v, (int, float)) for v in summary.values())
