from app.omr.musicxml import extract_measures, extract_notes, load_score, normalize


def test_extract_notes_flattens_to_absolute_timing(truth_xml):
    notes = extract_notes(load_score(truth_xml))
    pitched = [n for n in notes if not n.is_rest]
    assert [n.midi for n in pitched] == [60, 62, 64, 65, 67, 69, 71, 72]
    assert [n.onset_ql for n in pitched] == [0, 1, 2, 3, 4, 5, 6, 7]
    assert all(n.duration_ql == 1.0 for n in pitched)
    # Two measures, four notes each.
    assert {n.measure for n in pitched} == {1, 2}


def test_extract_measures_marks_complete_4_4(truth_xml):
    measures = extract_measures(load_score(truth_xml))
    assert len(measures) == 2
    assert all(m.expected_ql == 4.0 for m in measures)
    assert all(m.actual_ql == 4.0 for m in measures)
    assert all(m.is_complete for m in measures)


def test_errored_fixture_has_underfull_final_measure(errors_xml):
    measures = extract_measures(load_score(errors_xml))
    last = measures[-1]
    assert last.actual_ql == 3.0
    assert last.expected_ql == 4.0
    assert not last.is_complete


def test_normalize_is_idempotent_on_notes(truth_xml):
    once = normalize(load_score(truth_xml))
    twice = normalize(load_score(once))
    assert extract_notes(load_score(once)) == extract_notes(load_score(twice))
