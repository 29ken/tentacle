from app.omr.musicxml import load_score
from app.omr.validators import (
    check_measure_durations,
    check_pitch_range,
    flagged_measures,
    validate,
)


def test_clean_score_has_no_issues(truth_xml):
    issues = validate(load_score(truth_xml), instrument="violin")
    assert issues == []
    assert flagged_measures(issues) == []


def test_underfull_measure_is_flagged(errors_xml):
    issues = validate(load_score(errors_xml), instrument="violin")
    flagged = flagged_measures(issues)
    assert 2 in flagged
    dur_issues = check_measure_durations(load_score(errors_xml))
    assert any(i.rule == "measure_duration" and i.severity == "error" for i in dur_issues)


def test_pitch_range_flags_out_of_range_note():
    # A note two octaves below the violin's low G should be flagged.
    xml = """<?xml version="1.0"?>
    <score-partwise version="4.0">
      <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
      <part id="P1"><measure number="1">
        <attributes><divisions>1</divisions>
          <time><beats>1</beats><beat-type>4</beat-type></time>
          <clef><sign>G</sign><line>2</line></clef>
        </attributes>
        <note><pitch><step>G</step><octave>1</octave></pitch><duration>1</duration><type>quarter</type></note>
      </measure></part>
    </score-partwise>"""
    issues = check_pitch_range(load_score(xml), instrument="violin")
    assert any(i.rule == "pitch_range" for i in issues)


def test_clean_score_passes_pitch_range(truth_xml):
    assert check_pitch_range(load_score(truth_xml), instrument="violin") == []
