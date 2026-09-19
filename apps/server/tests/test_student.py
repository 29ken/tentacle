"""Student Model: domain round-trips, baseline engines, and the /student/* API."""

import math
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import main
from app.student.api import MAX_CLOCK_SKEW_HOURS, SessionIn
from app.student.baseline import (
    BaselineDiagnosisEngine,
    BaselineRecommendationEngine,
    BaselineUpdater,
    extract_observations,
    trend_per_week,
)
from app.student.model import (
    SCHEMA_VERSION,
    AnalysisRecord,
    PerformanceStatistics,
    PracticeSession,
    Recommendation,
    SkillEstimate,
    StudentModel,
    now_iso,
)


def analysis(payload, summary=None):
    return AnalysisRecord(id="ana_t", kind="performance_report",
                          created_at=now_iso(), summary=summary or {}, payload=payload)

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    # On top of conftest's pg_db (the throwaway schema, wiped between tests, and
    # the pooled connections given back before the wipe and after the test) —
    # this fixture only adds the student store to the same schema. Re-doing the
    # wipe here without conftest._close_pools dropped the schema under live pooled
    # connections and held every pool the file had touched open for the run.
    monkeypatch.setenv("TENTACLE_STUDENT_DB", pg_db)
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


def test_the_client_fixture_rides_on_pg_db(request, client):
    """conftest.pg_db is what gives the pooled connections back before the schema
    wipe and after the test. A fixture that re-did the wipe on its own dropped the
    schema under live pooled connections — the deadlock race the wipe's retry
    loop absorbs at up to ten seconds a collision — and held every pool the file
    had touched open for the rest of the run."""
    assert "pg_db" in request.fixturenames


def register(client, username="misha", birth_year=1995):
    r = client.post(
        "/community/register",
        json={"username": username, "email": f"{username}@example.com",
              "password": GOOD_PW, "birth_year": birth_year, "accepted_terms": True},
    )
    assert r.status_code == 200, r.text
    v = client.post("/community/verify-email",
                    json={"username": username, "code": r.json()["dev_code"]})
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


def report(pitch=55.0, rhythm=60.0, with_chords=True, cents=4.0):
    """A minimal but realistic /analyze-shaped payload. ``cents`` sets every
    single-note row's cents_off — the intonation observation reads those
    (100*(1-mean/60)), not pitch_score."""
    notes = [
        {"index": i, "pitch_name": "A4", "target_hz": 440.0, "detected_hz": 441.0,
         "cents_off": cents, "grade": "green", "timing_ms_off": 12.0, "chord_notes": []}
        for i in range(8)
    ]
    if with_chords:
        notes.append({
            "index": 8, "pitch_name": "D4", "target_hz": 293.66, "detected_hz": 290.0,
            "cents_off": -21.0, "grade": "red", "timing_ms_off": 30.0,
            "chord_notes": [
                {"pitch_name": "D4", "target_hz": 293.66, "detected_hz": 290.0,
                 "cents_off": -21.0, "grade": "red"},
                {"pitch_name": "A4", "target_hz": 440.0, "detected_hz": 439.0,
                 "cents_off": -4.0, "grade": "green"},
            ],
        })
    return {
        "overall_score": (pitch + rhythm) / 2, "pitch_score": pitch, "rhythm_score": rhythm,
        "notes": notes,
        "analysis": {"steadiness_cents": 8.0, "dynamic_range_db": 12.0,
                     "pitch_tendency_cents": -6.0},
    }


def session_body(minutes=20.0, **overrides):
    body = {
        "duration_minutes": minutes,
        "source": "karaoke",
        "piece": {"title": "Minuet in G"},
        "analyses": [{"kind": "performance_report", "payload": report()}],
    }
    body.update(overrides)
    return body


# --- Domain objects -----------------------------------------------------------


def test_model_roundtrip_and_forward_tolerance():
    est = SkillEstimate(skill_id="intonation", level=72.5, confidence=0.4,
                        observations=3, recent_observations=[70.0, 72.0, 75.0])
    assert SkillEstimate.from_dict(est.to_dict()) == est

    ses = PracticeSession(id="ses_x", user_id=1, started_at=now_iso(),
                          source="scales", piece={"title": "G major"})
    assert PracticeSession.from_dict(ses.to_dict()) == ses

    # Unknown keys (from a future schema) must be ignored, not fatal.
    data = est.to_dict() | {"a_field_from_the_future": 123}
    assert SkillEstimate.from_dict(data).skill_id == "intonation"


def test_presented_band_and_staleness_decay():
    """Presented estimates are honest: a level band, and confidence that decays
    with staleness — while the level itself never slides (we widen what we
    admit to not knowing; we don't invent unobserved regression)."""
    est = SkillEstimate(skill_id="intonation", level=70.0, confidence=0.8,
                        observations=6, consistency=80.0,
                        last_observed_at="2026-06-01T10:00:00.000Z",
                        recent_observations=[60.0, 70.0, 80.0])
    fresh = est.presented(now="2026-06-01T10:00:00.000Z")
    stale = est.presented(now="2026-07-16T10:00:00.000Z")  # 45 days = one tau

    assert fresh["confidence_now"] == pytest.approx(0.8, abs=0.01)
    assert stale["confidence_now"] == pytest.approx(0.8 * math.exp(-1), abs=0.01)
    assert stale["level"] == 70.0  # never silently lowered
    assert fresh["level_low"] < 70.0 < fresh["level_high"]
    fresh_width = fresh["level_high"] - fresh["level_low"]
    stale_width = stale["level_high"] - stale["level_low"]
    assert stale_width > fresh_width  # staleness widens the band

    # Presentation keys are read-time only — the stored form round-trips clean.
    assert SkillEstimate.from_dict(fresh) == est


def test_a_stored_stamp_with_no_offset_still_decays():
    """A stamp with no offset is perfectly good ISO, so it parses and only fails
    later, on the subtraction, with "can't subtract offset-naive and offset-aware
    datetimes" — a TypeError, which a guard written for ValueError walks straight
    past. presented() runs for every skill on GET /student/model and
    /student/skills, so one such row 500s both for that account on every request,
    and a rebuild only writes the same value back."""
    est = SkillEstimate(skill_id="intonation", level=70.0, confidence=0.8,
                        observations=6, consistency=80.0,
                        last_observed_at="2026-06-01T10:00:00",  # valid ISO, no offset
                        recent_observations=[60.0, 70.0, 80.0])
    stale = est.presented(now="2026-07-16T10:00:00.000Z")  # 45 days = one tau
    # Read as UTC, so the real decay is applied — not skipped by a swallowed error.
    assert stale["confidence_now"] == pytest.approx(0.8 * math.exp(-1), abs=0.01)


def test_the_effect_window_reads_an_offsetless_history_stamp_as_utc():
    """behavior._level_after carried the identical ValueError-only guard, on the
    path that judges whether a completed recommendation preceded a gain — and it
    compares a stored history stamp against another stored stamp, so either side
    can be the offsetless one."""
    from app.student.behavior import _level_after

    points = [("2026-06-08T10:00:00", 60.0)]  # valid ISO, no offset
    assert _level_after(points, "2026-06-01T10:00:00.000Z", 7.0) == 60.0
    assert _level_after(points, "2026-06-01T10:00:00", 7.0) == 60.0


def test_extract_observations_reads_report_fields():
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    ses.analyses = [analysis(report())]
    obs = extract_observations(ses)
    # Intonation = cents over the correctly-played single-note rows (8 notes at
    # 4c -> 100*(1-4/60)), NOT pitch_score — wrong notes are note_accuracy's
    # signal, and chord rows are assessed under double_stops.
    assert obs["intonation"][0] == pytest.approx(100.0 * (1.0 - 4.0 / 60.0), abs=0.05)
    assert obs["intonation"][1] == pytest.approx(8.0)
    assert obs["rhythm"][0] == 60.0
    assert obs["double_stops"][0] == 20.0                    # single red chord note
    assert obs["note_accuracy"][0] == pytest.approx(100.0)   # all 9 notes on the right pitch class
    assert obs["note_steadiness"][0] == pytest.approx(68.0)  # 100 - 4*8 (pitch wobble, not tone)
    # Tone-quality and dynamics are NOT graded from audio (blind spots) — the
    # steadiness signal is the honest strand; no dynamics observation is emitted.
    assert "tone" not in obs
    assert "dynamics" not in obs
    # Every observation carries its modality (provenance).
    assert obs["intonation"][2] == "graded_take"


def test_bow_report_feeds_bow_control():
    """The open-string bow warm-up posts one representative 0-100 score per take as
    a `bow_report` analysis. It feeds bow_control (and nothing else) under the
    `bow_take` modality, weighted by seconds of sounding audio — the EWMA in the
    updater turns the stream of takes into a running average."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    ses.analyses = [AnalysisRecord(id="b", kind="bow_report", created_at=now_iso(),
                                   summary={}, payload={"bow": 84.0, "sounding_seconds": 20.0})]
    obs = extract_observations(ses)
    assert obs["bow_control"][0] == pytest.approx(84.0)
    assert obs["bow_control"][1] == pytest.approx(20.0)   # weight = sounding seconds
    assert obs["bow_control"][2] == "bow_take"
    assert set(obs) == {"bow_control"}                    # a bow take touches nothing else


def test_bow_report_ignores_malformed_payload():
    """A bow_report with no usable score seeds nothing — never a crash, never a
    zero folded into the EWMA (a garbage take would poison weeks of history)."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    ses.analyses = [AnalysisRecord(id="b", kind="bow_report", created_at=now_iso(),
                                   summary={}, payload={"bow": None})]
    assert extract_observations(ses) == {}


def test_note_accuracy_counts_missed_and_wrong_notes():
    """Note accuracy = right pitch class per note: missed ("missing") and wrong
    (>=80c off — a one-semitone wrong note folds to exactly 100c) count against;
    a red-but-in-pitch note is still the right note (bad intonation, not a wrong
    note); rests are ignored."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    ses.analyses = [analysis({"notes": [
        {"target_hz": 440.0, "cents_off": 4.0, "grade": "green"},      # right note
        {"target_hz": 440.0, "cents_off": -30.0, "grade": "red"},      # right note, out of tune
        {"target_hz": 440.0, "cents_off": None, "grade": "missing"},   # missed -> wrong
        {"target_hz": 440.0, "cents_off": 100.0, "grade": "red"},      # semitone wrong note (exact fold)
        {"target_hz": 0.0, "cents_off": None, "grade": "missing"},     # rest -> ignored
    ]})]
    obs = extract_observations(ses)
    # 2 of 4 non-rest notes are the correct pitch class -> 50%.
    assert obs["note_accuracy"][0] == pytest.approx(50.0)
    assert obs["note_accuracy"][2] == "graded_take"


def test_note_accuracy_octave_window_and_chord_rows():
    """Two blind spots closed: (a) a note ~11.5 semitones off folds to ~-50c with
    octave_off flagged — wrong note, not a clean octave slip; a CLEAN octave slip
    (small residual) stays correct. (b) Chord parent rows are excluded (their
    grade folds analyzer abstentions to 'missing' — assessed under double_stops)."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    ses.analyses = [analysis({"notes": [
        {"target_hz": 440.0, "cents_off": 3.0, "grade": "green", "octave_off": 1},    # clean octave slip -> correct
        {"target_hz": 440.0, "cents_off": -50.0, "grade": "red", "octave_off": -1},   # 11.5 st wrong note -> wrong
        {"target_hz": 293.66, "cents_off": None, "grade": "missing",                  # chord parent (abstained voice)
         "chord_notes": [{"pitch_name": "D4", "detected_hz": 293.0, "grade": "green"},
                         {"pitch_name": "A4", "detected_hz": None, "grade": "missing"}]},
        {"target_hz": 440.0, "cents_off": 1.0, "grade": "green"},                     # right note
    ]})]
    obs = extract_observations(ses)
    # chord row excluded -> 3 rows; slip + right note correct, folded wrong note not -> 2/3.
    assert obs["note_accuracy"][0] == pytest.approx(100.0 * 2 / 3)
    assert obs["note_accuracy"][1] == pytest.approx(3.0)  # weight = single-note rows only


def test_alignment_slip_censors_note_accuracy_but_not_intonation():
    """Real-recording failure mode (2026-07-13): the player drops/adds one note
    (e.g. plays a scale's top note once instead of twice) and every later window
    grades a NEIGHBOUR's note — a run of consecutive huge cents errors. Note
    accuracy must be censored (the player didn't play wrong notes); intonation
    self-heals because the misgraded notes aren't 'correct' and are excluded."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    good = [{"target_hz": 440.0, "cents_off": c, "grade": "green"}
            for c in (4.0, -6.0, 8.0, 2.0)]
    slipped = [{"target_hz": 440.0, "cents_off": c, "grade": "red"}
               for c in (-196.0, -191.0, -203.0, -88.0, -198.0)]
    ses.analyses = [analysis({"notes": good + slipped})]
    obs = extract_observations(ses)
    assert "note_accuracy" not in obs
    assert obs["intonation"][0] == pytest.approx(100.0 * (1.0 - 5.0 / 60.0), abs=0.05)
    assert obs["intonation"][1] == pytest.approx(4.0)  # only the measured notes


def test_tempo_collapse_censors_note_accuracy():
    """Pulse-free playing shreds the grid: the auto-fitted tempo lands far from
    the marked one and scattered notes read 'wrong'. Even without a 4-run, the
    tempo misfit + wrong-note flood censors note accuracy."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    notes = []
    for i, c in enumerate((4.0, -291.0, 6.0, 419.0, -2.0, -103.0, 3.0, -595.0)):
        notes.append({"target_hz": 440.0, "cents_off": c,
                      "grade": "green" if abs(c) < 80 else "red"})
    ses.analyses = [analysis({"notes": notes, "score_bpm": 80.0, "tempo_bpm": 124.4})]
    obs = extract_observations(ses)
    assert "note_accuracy" not in obs
    # The four in-tune notes still measure intonation.
    assert obs["intonation"][1] == pytest.approx(4.0)


def test_scattered_wrong_notes_still_feed_note_accuracy():
    """The censors must NOT fire on honest wrong notes: scattered misses (the
    real-student pattern) keep feeding note_accuracy."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    notes = [{"target_hz": 440.0, "cents_off": c,
              "grade": "green" if abs(c) < 80 else "red"}
             for c in (4.0, 241.0, -6.0, 8.0, -102.0, 2.0, 5.0, -3.0)]
    ses.analyses = [analysis({"notes": notes})]
    obs = extract_observations(ses)
    assert obs["note_accuracy"][0] == pytest.approx(100.0 * 6 / 8)
    # Intonation measured over the six correct notes only.
    assert obs["intonation"][1] == pytest.approx(6.0)


def test_low_coverage_take_still_feeds_note_accuracy_at_reduced_weight():
    """The <60%-coverage warning used to censor the whole take — exactly the takes
    full of missed notes. Now: note_accuracy still emitted (half weight), every
    other skill stays suppressed; audio-quality warnings still censor everything."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    notes = ([{"target_hz": 440.0, "cents_off": 2.0, "grade": "green"}] * 4
             + [{"target_hz": 440.0, "cents_off": None, "grade": "missing"}] * 4)
    ses.analyses = [analysis({
        "pitch_score": 50.0, "rhythm_score": 50.0, "notes": notes,
        "warnings": ["Only 4 of 8 notes were detected — wrong piece, wrong tuning "
                     "reference, or a recording problem?"],
    })]
    obs = extract_observations(ses)
    assert obs["note_accuracy"][0] == pytest.approx(50.0)
    assert obs["note_accuracy"][1] == pytest.approx(4.0)  # 8 rows / 2 -> half weight
    assert "intonation" not in obs and "rhythm" not in obs

    # An audio-quality warning (clipping) still censors the entire take.
    ses2 = PracticeSession(id="s2", user_id=1, started_at=now_iso())
    ses2.analyses = [analysis({
        "pitch_score": 50.0, "notes": notes, "warnings": ["Recording is clipping."],
    })]
    assert extract_observations(ses2) == {}


def test_accidental_take_of_room_noise_teaches_nothing():
    """The case this gate exists for: record gets bumped, or the mic runs through a
    chat, and the grader still returns a report. Almost nothing is heard where the
    score's notes are, so the numbers describe silence — folding them would drag
    an EWMA that weeks of real practice built. Nothing is observed at all, and the
    session says why."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    notes = ([{"target_hz": 440.0, "detected_hz": None, "cents_off": None, "grade": "missing"}] * 9
             + [{"target_hz": 440.0, "detected_hz": 300.0, "cents_off": -640.0, "grade": "red"}])
    ses.analyses = [analysis({"pitch_score": 6.0, "rhythm_score": 4.0, "notes": notes})]
    assert extract_observations(ses) == {}

    upd = BaselineUpdater().update(StudentModel(user_id=1), ses)
    assert upd.skill_estimates == {}
    assert any("nothing played" in n for n in upd.notes)


def test_note_count_floor_rejects_an_empty_report_not_a_short_drill():
    """The row count is the SCORE's length (or the prefix a 'Stop & analyze' take
    was truncated to), so it can only reject a report with nothing in it to
    average — a real two-chord double-stop drill (val_ds_detune, val_ds_octave)
    must still be graded. Whether anyone actually played is coverage's job."""
    row = {"target_hz": 440.0, "detected_hz": 441.0, "cents_off": 2.0, "grade": "green"}

    def obs(n):
        ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
        ses.analyses = [analysis({"pitch_score": 99.0, "notes": [dict(row) for _ in range(n)]})]
        return extract_observations(ses)

    assert obs(0) == {}
    assert obs(1) == {}
    assert obs(2)["note_accuracy"][0] == pytest.approx(100.0)  # a two-note drill counts


def test_a_bad_but_real_take_is_never_censored():
    """The gate must not punish struggling. Half the notes missed and the rest
    scattered wrong is a real (bad) take: it still feeds note accuracy, because
    missed and wrong notes ARE that skill's signal."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    notes = ([{"target_hz": 440.0, "detected_hz": None, "cents_off": None, "grade": "missing"}] * 5
             + [{"target_hz": 440.0, "detected_hz": 415.0, "cents_off": c, "grade": "red"}
                for c in (-100.0, 210.0, -95.0)]
             + [{"target_hz": 440.0, "detected_hz": 441.0, "cents_off": 3.0, "grade": "green"}] * 2)
    ses.analyses = [analysis({"pitch_score": 30.0, "notes": notes})]
    obs = extract_observations(ses)
    assert obs["note_accuracy"][0] == pytest.approx(20.0)  # 2 of 10 right
    assert obs["note_accuracy"][1] == pytest.approx(10.0)  # full weight, not discounted


def test_broken_grid_censors_rhythm_and_tempo_stability_too():
    """A slipped grid makes every timing_ms_off measure the misalignment, not the
    player — so rhythm and tempo stability are censored with note accuracy.
    Intonation survives: misgraded notes aren't 'correct', so they self-exclude."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    good = [{"target_hz": 440.0, "detected_hz": 441.0, "cents_off": c, "grade": "green",
             "timing_ms_off": 10.0} for c in (4.0, -6.0, 8.0, 2.0)]
    slipped = [{"target_hz": 440.0, "detected_hz": 392.0, "cents_off": c, "grade": "red",
                "timing_ms_off": 240.0} for c in (-196.0, -191.0, -203.0, -88.0, -198.0)]
    ses.analyses = [analysis({"rhythm_score": 41.0, "notes": good + slipped})]
    obs = extract_observations(ses)
    assert "note_accuracy" not in obs
    assert "rhythm" not in obs
    assert "tempo_stability" not in obs
    assert obs["intonation"][1] == pytest.approx(4.0)


def test_short_bow_take_does_not_seed_bow_control():
    """A bow take has no score to disagree with, so length is the only thing
    separating a warm-up from a knock against the mic. Under the client's own
    3-second floor the server refuses it too; missing seconds still fold (older
    clients cleared that gate on-device)."""
    def bow(**payload):
        ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
        ses.analyses = [AnalysisRecord(id="b", kind="bow_report", created_at=now_iso(),
                                       summary={}, payload=payload)]
        return extract_observations(ses)

    assert bow(bow=40.0, sounding_seconds=0.6) == {}
    assert bow(bow=84.0, sounding_seconds=12.0)["bow_control"][0] == pytest.approx(84.0)
    assert bow(bow=84.0)["bow_control"][1] == pytest.approx(4.0)  # no seconds -> default weight


def test_censored_take_cannot_set_a_personal_best():
    """A take that taught the skill model nothing must not set the headline best
    score either, or the two disagree about which takes counted."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(), duration_minutes=1.0)
    ses.analyses = [analysis(
        {"overall_score": 97.0, "notes": [{"target_hz": 440.0, "detected_hz": None,
                                           "cents_off": None, "grade": "missing"}] * 8},
        summary={"overall": 97.0},
    )]
    stats = BaselineUpdater().update(StudentModel(user_id=1), ses).stats
    assert stats.best_overall_score is None
    assert stats.sessions_count == 1  # the session still happened; only the numbers are dropped


def test_double_stops_ignores_abstained_voice():
    """A chord where the analyzer heard one voice but ABSTAINED on the other
    (detected_hz None) must be graded on the heard voice, not hard-zeroed."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso())
    # Two chord rows, not one: a report with fewer has nothing to average and is
    # censored before any skill is read (see the accidental-take gate below).
    ses.analyses = [analysis({"notes": [
        {"index": i, "grade": "missing", "detected_hz": 293.0, "chord_notes": [
            {"pitch_name": "D4", "detected_hz": 293.0, "grade": "green"},
            {"pitch_name": "A4", "detected_hz": None, "grade": "missing"},
        ]} for i in range(2)
    ]})]
    assert extract_observations(ses)["double_stops"][0] == 100.0  # the one heard voice

    # But a chord with NO assessed voice produces no observation (not a 0).
    ses.analyses = [analysis({"notes": [
        {"index": i, "grade": "missing", "detected_hz": 293.0, "chord_notes": [
            {"detected_hz": None, "grade": "missing"},
            {"detected_hz": None, "grade": "missing"},
        ]} for i in range(2)
    ]})]
    assert "double_stops" not in extract_observations(ses)


def test_tempo_stability_jitter_and_scale_adherence():
    """tempo_stability = pulse steadiness (jitter) AND, for scales, playing at the
    student's intended tempo (catching uniform rush the onset-fit would hide)."""
    # Report-shaped rows (pitch target + a heard pitch): the accidental-take gate
    # reads those to tell an attempt from room noise before any skill is folded.
    notes = [{"index": i, "timing_ms_off": v, "target_hz": 440.0, "detected_hz": 441.0,
              "cents_off": 2.0, "grade": "green"}
             for i, v in enumerate([5, -5, 5, -5, 5, -5])]
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(), source="scales")

    ses.analyses = [analysis({"notes": notes, "score_bpm": 100.0, "tempo_bpm": 100.0})]
    assert extract_observations(ses)["tempo_stability"][0] > 90   # even + on-tempo

    ses.analyses = [analysis({"notes": notes, "score_bpm": 100.0, "tempo_bpm": 120.0})]
    assert extract_observations(ses)["tempo_stability"][0] < 60    # even but 20% rush

    # A non-scale source has no student-set target, so no adherence penalty.
    ses2 = PracticeSession(id="s", user_id=1, started_at=now_iso(), source="karaoke")
    ses2.analyses = [analysis({"notes": notes, "score_bpm": 100.0, "tempo_bpm": 120.0})]
    assert extract_observations(ses2)["tempo_stability"][0] > 90


def test_goal_boosts_and_cites_recommendation(client):
    auth = register(client, "goalist")
    g = client.post("/student/goals", headers=auth, json={
        "title": "Conservatoire audition", "kind": "skill",
        "target": {"skill_id": "intonation", "level": 85}}).json()
    assert g["id"]

    # Two weak-intonation takes -> a finding -> an intonation exercise rec.
    for _ in range(2):
        client.post("/student/sessions", headers=auth,
                    json=session_body(analyses=[{"payload": report(pitch=40.0)}]))

    recs = client.get("/student/model", headers=auth).json()["recommendations"]
    into = next(r for r in recs if "intonation" in r["target_skills"])
    assert "Conservatoire audition" in into["reason"]   # cites the goal
    assert into["priority"] >= 0.5                       # boosted above bare severity
    # Goal-aligned recommendation leads the list.
    assert recs[0]["target_skills"] and "intonation" in recs[0]["target_skills"]


def test_diagnosis_ranks_causes_by_typed_edge():
    """A weak prerequisite is a stronger suspect than a weak shared-mechanism
    skill, and an unobserved skill is never blamed."""
    m = StudentModel(user_id=1)
    # shifting (symptom) has intonation as a prerequisite; make both weak+evidenced.
    m.technical.skills["shifting"] = SkillEstimate(
        skill_id="shifting", level=45.0, confidence=0.7, observations=10)
    m.technical.skills["intonation"] = SkillEstimate(
        skill_id="intonation", level=40.0, confidence=0.7, observations=10)
    # rhythm (symptom) has tempo_stability as only a shared_mechanism.
    m.technical.skills["rhythm"] = SkillEstimate(
        skill_id="rhythm", level=50.0, confidence=0.7, observations=10)
    m.technical.skills["tempo_stability"] = SkillEstimate(
        skill_id="tempo_stability", level=45.0, confidence=0.7, observations=10)

    diag = BaselineDiagnosisEngine().diagnose(m, [])
    by_symptom = {f.symptom_skills[0]: f for f in diag.findings}

    shifting_cause = by_symptom["shifting"].causes[0]
    rhythm_cause = by_symptom["rhythm"].causes[0]
    assert shifting_cause.skill_id == "intonation"
    assert rhythm_cause.skill_id == "tempo_stability"
    # Prerequisite edge outranks shared-mechanism edge for equally-weak causes.
    assert shifting_cause.confidence > rhythm_cause.confidence
    assert "prerequisite of" in shifting_cause.evidence

    # double_stops symptom whose prerequisites are unobserved -> no causes blamed.
    m2 = StudentModel(user_id=1)
    m2.technical.skills["double_stops"] = SkillEstimate(
        skill_id="double_stops", level=40.0, confidence=0.7, observations=10)
    diag2 = BaselineDiagnosisEngine().diagnose(m2, [])
    assert diag2.findings[0].causes == []  # shifting/intonation never observed


def test_trend_per_week_velocity():
    # Steady +2/wk climb over 4 weekly points -> ~+14/wk (14 days -> +28? no:
    # 4 points a week apart rising 10 each -> slope 10/wk).
    pts = [(f"2026-06-{1 + 7 * i:02d}T10:00:00.000Z", 50.0 + 10.0 * i) for i in range(4)]
    assert trend_per_week(pts) == pytest.approx(10.0, abs=0.01)
    # Declining skill -> negative velocity.
    down = [(f"2026-06-{1 + 7 * i:02d}T10:00:00.000Z", 80.0 - 5.0 * i) for i in range(4)]
    assert trend_per_week(down) < 0
    # Too few points, or under a week of span -> no claim.
    assert trend_per_week(pts[:2]) is None
    assert trend_per_week([("2026-06-01T10:00:00.000Z", 50.0),
                           ("2026-06-02T10:00:00.000Z", 55.0),
                           ("2026-06-03T10:00:00.000Z", 60.0)]) is None
    # Dense sampling (many points per day) over 10 days still yields a trend —
    # windowed by time, not truncated to a fixed point count.
    dense = [(f"2026-06-{1 + i // 5:02d}T{8 + i % 5:02d}:00:00.000Z", 40.0 + i * 0.5)
             for i in range(50)]  # 5/day over 10 days
    assert trend_per_week(dense) is not None and trend_per_week(dense) > 0


def test_a_future_point_does_not_silence_the_trend():
    """One session from a device with a wrong clock used to cost the whole
    velocity: the trailing window is measured back from the newest point, so a
    stamp years ahead left every real point outside it and the trend read None
    until that date arrived. Future stamps are dropped before the window."""
    now = datetime.now(timezone.utc)
    real = [((now - timedelta(days=21 - 7 * i)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
             50.0 + 10.0 * i) for i in range(4)]
    assert trend_per_week(real) == pytest.approx(10.0, abs=0.01)
    ahead = (now + timedelta(days=400)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    assert trend_per_week(real + [(ahead, 60.0)]) == pytest.approx(10.0, abs=0.01)


def test_source_counts_and_trend_persist_through_ingest(client):
    auth = register(client, "prov")
    # Three graded days over two weeks, intonation climbing (24c -> 14c -> 4c off)
    # -> a positive trend and graded-take provenance recorded on the estimate. The
    # climb comes from `cents`: intonation is the cents ramp now, so obs_value is
    # 100*(1 - cents/60).
    for day, cents in ((1, 24.0), (8, 14.0), (15, 4.0)):
        client.post("/student/sessions", headers=auth, json={
            "started_at": f"2026-06-{day:02d}T10:00:00.000Z",
            "source": "karaoke", "duration_minutes": 15.0,
            "analyses": [{"kind": "performance_report", "payload": report(cents=cents)}],
        })
    # A passive studio session is still ingested, but reference-free ET distance is
    # NOT a skill signal on violin, so it must contribute no intonation observation
    # and no history point (its data is used only for the fatigue curve).
    client.post("/student/sessions", headers=auth, json={
        "started_at": "2026-06-16T10:00:00.000Z", "source": "studio",
        "duration_minutes": 30.0,
        "analyses": [{"kind": "studio_observation",
                      "payload": {"intonation": {"n": 3000, "mean_abs_cents": 14.0}}}],
    })
    est = client.get("/student/model", headers=auth).json()["technical"]["skills"]["intonation"]
    assert est["trend"] is not None and est["trend"] > 0        # learning velocity filled
    counts = est["extras"]["source_counts"]
    assert counts["graded_take"] == 3
    assert "passive_studio" not in counts                       # passive folds no skill

    hist = client.get("/student/skills/intonation/history", headers=auth).json()["points"]
    assert [p["source"] for p in hist] == ["graded_take", "graded_take", "graded_take"]
    assert hist[0]["obs_value"] == 60.0   # raw value preserved: 100*(1 - 24/60)


def test_flagged_takes_do_not_move_estimates():
    """A take the engine warned about (clipping, too quiet, wrong piece) must not
    touch any skill estimate or set a personal best — only count as a session."""
    bad = report(pitch=5.0)
    bad["warnings"] = ["Recording is clipping (too loud / distorted)"]
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(),
                          duration_minutes=10.0)
    ses.analyses = [analysis(bad, summary={"overall": 99.0})]

    assert extract_observations(ses) == {}
    delta = BaselineUpdater().update(StudentModel(user_id=1), ses)
    assert delta.skill_estimates == {}
    assert delta.stats.best_overall_score is None
    assert delta.stats.sessions_count == 1          # the session itself still counts
    assert any("audio quality" in n for n in delta.notes)  # audit trail says why


def test_passive_studio_observation_does_not_fold_intonation():
    """The passive Studio listener is reference-free: it can only score intonation
    as distance from equal temperament, which isn't a skill signal on violin
    (expressive/just intonation, shifts and double stops all read as error). So a
    passive observation must contribute NO intonation observation and must never
    move the skill estimate — its data is used only for the fatigue curve
    (behavior.py `_fatigue_curve`, which reads `intonation.by_minute`)."""
    ses = PracticeSession(id="s", user_id=1, started_at=now_iso(), source="studio")
    ses.analyses = [AnalysisRecord(
        id="a", kind="studio_observation", created_at=now_iso(),
        payload={"intonation": {"n": 5000, "mean_abs_cents": 12.0}})]
    assert extract_observations(ses) == {}   # nothing folded — not even intonation

    # A large passive sample must not move a strong graded estimate at all.
    model = StudentModel(user_id=1)
    model.technical.skills["intonation"] = SkillEstimate(
        skill_id="intonation", level=85.0, confidence=0.8, observations=10)
    ses.analyses[0].payload = {"intonation": {"n": 5000, "mean_abs_cents": 42.0}}
    delta = BaselineUpdater().update(model, ses)
    assert delta.skill_estimates == {}       # passive evidence never touches a skill


def test_updater_ewma_and_stats():
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    ses1 = PracticeSession(id="s1", user_id=1, started_at="2026-07-01T10:00:00.000Z",
                           duration_minutes=20.0, source="karaoke")
    ses1.analyses = [analysis(report(cents=30.0), summary={"overall": 55.0})]  # 100*(1-30/60)=50
    delta1 = upd.update(model, ses1)
    assert delta1.skill_estimates["intonation"].level == 50.0   # first obs defines level
    assert delta1.stats.sessions_count == 1
    assert delta1.stats.current_streak_days == 1

    model.technical.skills.update(delta1.skill_estimates)
    model.stats = delta1.stats
    ses2 = PracticeSession(id="s2", user_id=1, started_at="2026-07-02T10:00:00.000Z",
                           duration_minutes=10.0, source="karaoke")
    ses2.analyses = [analysis(report(cents=18.0), summary={"overall": 65.0})]  # -> 70
    delta2 = upd.update(model, ses2)
    intonation = delta2.skill_estimates["intonation"]
    assert 50.0 < intonation.level < 70.0          # moved toward, not to, the new obs
    assert intonation.observations == 2
    assert delta2.stats.current_streak_days == 2   # consecutive days
    assert delta2.stats.total_minutes == 30.0


def test_a_future_watermark_does_not_freeze_the_streak_for_ever():
    """A session stamped ahead by a wrong device clock used to pin
    `last_session_at` there: nothing real is ever `>=` it, so the watermark never
    moved and every later session read a negative gap and reset the streak to 1.
    The boundary refuses new ones; a row already stored heals on the next session."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    ahead = datetime.now(timezone.utc) + timedelta(days=400)
    model.stats.last_session_at = ahead.strftime("%Y-%m-%dT%H:%M:%S.000Z")

    today = datetime.now(timezone.utc)
    day1 = PracticeSession(id="s1", user_id=1, duration_minutes=10.0,
                           started_at=(today - timedelta(days=1)).strftime("%Y-%m-%dT10:00:00.000Z"))
    model.stats = upd.update(model, day1).stats
    assert model.stats.last_session_at == day1.started_at   # watermark re-seated

    day2 = PracticeSession(id="s2", user_id=1, duration_minutes=10.0,
                           started_at=today.strftime("%Y-%m-%dT10:00:00.000Z"))
    assert upd.update(model, day2).stats.current_streak_days == 2


def test_a_back_dated_session_does_not_reset_the_streak():
    """The client posts stamps out of order, and it is not a bug on its side: a
    studio session is posted when it ENDS, carrying the time it STARTED. Practise
    across midnight and Tuesday's take arrives first, Monday's studio session after
    it — a negative gap. Something that already happened cannot end a streak, but
    `gap == 1 else 1` reset it to 1 on exactly the night someone practised hardest."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)

    # Two consecutive days, in order: streak 2.
    for day, sid in (("2026-07-01", "s1"), ("2026-07-02", "s2")):
        ses = PracticeSession(id=sid, user_id=1, duration_minutes=20.0, source="karaoke",
                              started_at=f"{day}T23:40:00.000Z")
        model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 2
    watermark = model.stats.last_session_at

    # Now the studio session that STARTED on the 1st arrives late.
    late = PracticeSession(id="s3", user_id=1, duration_minutes=30.0, source="studio",
                           started_at="2026-07-01T22:00:00.000Z")
    stats = upd.update(model, late).stats
    assert stats.current_streak_days == 2, "a session that predates the watermark ended the streak"
    assert stats.last_session_at == watermark, "the watermark moved backwards"
    # It still counts as practice.
    assert stats.sessions_count == 3
    assert stats.total_minutes == 70.0


def test_the_streak_counts_the_students_days_not_utcs():
    """The stamp is normalised to UTC and the client stamps the moment it posts,
    so the fold's days were UTC's. Practising Monday 08:50 and Tuesday 09:10 in
    Seoul (UTC+9) is Sunday 23:50Z and Tuesday 00:10Z — a UTC gap of two, and
    the streak reset to 1 while Home showed two days. One evening in Los Angeles
    (UTC-7) at 16:00 and 17:30 straddles 00:00Z and counted as two streak days.
    The client sends the day on its own clock; the fold counts that."""
    upd = BaselineUpdater()

    # Seoul: two consecutive local days across a UTC gap of two.
    model = StudentModel(user_id=1)
    seoul = (("2026-07-05T23:50:00.000Z", "2026-07-06"),   # Mon 08:50 KST
             ("2026-07-07T00:10:00.000Z", "2026-07-07"))   # Tue 09:10 KST
    for i, (stamp, day) in enumerate(seoul):
        ses = PracticeSession(id=f"kr{i}", user_id=1, duration_minutes=20.0,
                              started_at=stamp, local_day=day)
        model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 2, "a UTC day gap broke a real streak"
    assert model.stats.last_session_day == "2026-07-07"

    # Los Angeles: one local evening across UTC midnight is ONE day.
    model = StudentModel(user_id=2)
    la = (("2026-07-06T23:00:00.000Z", "2026-07-06"),      # 16:00 PDT
          ("2026-07-07T00:30:00.000Z", "2026-07-06"))      # 17:30 PDT, same evening
    for i, (stamp, day) in enumerate(la):
        ses = PracticeSession(id=f"la{i}", user_id=2, duration_minutes=20.0,
                              started_at=stamp, local_day=day)
        model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 1, "one evening counted as two streak days"
    # The next local day still advances it.
    model.stats = upd.update(model, PracticeSession(
        id="la2", user_id=2, duration_minutes=20.0,
        started_at="2026-07-08T02:00:00.000Z", local_day="2026-07-07")).stats
    assert model.stats.current_streak_days == 2


def test_a_session_without_a_local_day_still_folds_on_the_stamps_day():
    """Older clients and the rows already in the log have no local day; the fold
    keeps the day it always had for them, and a mix of the two kinds joins up
    where their days agree rather than restarting the count."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    old = PracticeSession(id="s1", user_id=1, duration_minutes=20.0,
                          started_at="2026-07-01T10:00:00.000Z")
    model.stats = upd.update(model, old).stats
    assert model.stats.last_session_day == "2026-07-01"
    new = PracticeSession(id="s2", user_id=1, duration_minutes=20.0,
                          started_at="2026-07-01T23:30:00.000Z", local_day="2026-07-02")
    model.stats = upd.update(model, new).stats
    assert model.stats.current_streak_days == 2


def test_a_tokyo_evening_counts_on_the_local_day_and_names_its_clock():
    """23:30 in Tokyo is 14:30Z the same day, but the evening after — 00:10 on
    the 7th — is 15:10Z on the 6th. A UTC fold sees the 5th and the 6th, two
    consecutive days; the student sees Sunday and Tuesday, a day missed. The
    zone rides with the day so the stats can say which clock those days are
    days on."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    evenings = (("2026-07-05T14:30:00.000Z", "2026-07-05"),   # Sun 23:30 JST
                ("2026-07-06T15:10:00.000Z", "2026-07-07"))   # Tue 00:10 JST
    for i, (stamp, day) in enumerate(evenings):
        ses = PracticeSession(id=f"jp{i}", user_id=1, duration_minutes=20.0,
                              started_at=stamp, local_day=day, tz="Asia/Tokyo")
        model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 1, "the UTC clock joined Sunday to Tuesday"
    assert model.stats.last_session_day == "2026-07-07"
    assert model.stats.streak_tz == "Asia/Tokyo"

    # The zone is the newest one named; a session without one leaves it alone.
    ses = PracticeSession(id="jp2", user_id=1, duration_minutes=20.0,
                          started_at="2026-07-07T15:10:00.000Z", local_day="2026-07-08")
    model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 2
    assert model.stats.streak_tz == "Asia/Tokyo"
    ses = PracticeSession(id="jp3", user_id=1, duration_minutes=20.0,
                          started_at="2026-07-09T02:00:00.000Z", local_day="2026-07-09",
                          tz="Europe/Paris")
    model.stats = upd.update(model, ses).stats
    assert model.stats.streak_tz == "Europe/Paris"


def test_a_stored_session_reads_back_in_both_schema_shapes():
    """The log outlives every build. A v1 row has neither day nor zone; a v2 row
    has both. One reader takes both: the v1 row folds on its stamp's UTC day
    with no zone, the v2 row on the day it names — and each keeps the version
    it was written with, since the reader does not rewrite."""
    v1 = {"id": "ses_v1", "user_id": 1, "started_at": "2026-07-01T23:30:00.000Z",
          "duration_minutes": 20.0, "source": "studio", "schema_version": 1}
    old = PracticeSession.from_dict(v1)
    assert (old.local_day, old.tz, old.schema_version) == ("", "", 1)
    assert old.day_key() == "2026-07-01"

    new = PracticeSession(id="ses_v2", user_id=1, started_at="2026-07-01T23:30:00.000Z",
                          duration_minutes=20.0, local_day="2026-07-02", tz="Asia/Tokyo")
    assert new.schema_version == SCHEMA_VERSION == 2
    again = PracticeSession.from_dict(new.to_dict())
    assert (again.local_day, again.tz, again.schema_version) == ("2026-07-02", "Asia/Tokyo", 2)
    assert again.day_key() == "2026-07-02"

    # ...and the stats row the fold writes reads back with a zone, or without one.
    assert PerformanceStatistics.from_dict({"sessions_count": 3}).streak_tz == ""
    assert PerformanceStatistics.from_dict(
        {"sessions_count": 3, "streak_tz": "Asia/Tokyo"}).streak_tz == "Asia/Tokyo"


def test_a_local_day_ahead_of_utc_is_not_a_future_watermark():
    """East of the date line the student's day is UTC's tomorrow every morning.
    The guard that drops a wrong-clock watermark must not drop that — it used to
    drop anything past UTC's today, which would reset the streak on every session
    for anyone whose day starts fourteen hours before Greenwich's."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    now = datetime.now(timezone.utc)
    # 10:30Z today is 00:30 tomorrow in Kiribati (UTC+14).
    stamp = now.replace(hour=10, minute=30).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    tomorrow = (now + timedelta(days=1)).strftime("%Y-%m-%d")
    yesterday_local = now.strftime("%Y-%m-%d")   # their yesterday is UTC's today
    model.stats = upd.update(model, PracticeSession(
        id="s1", user_id=1, duration_minutes=10.0,
        started_at=(now - timedelta(days=1)).strftime("%Y-%m-%dT10:30:00.000Z"),
        local_day=yesterday_local)).stats
    model.stats = upd.update(model, PracticeSession(
        id="s2", user_id=1, duration_minutes=10.0, started_at=stamp, local_day=tomorrow)).stats
    assert model.stats.current_streak_days == 2
    # A third session the same local day: the watermark (UTC's tomorrow) stands.
    model.stats = upd.update(model, PracticeSession(
        id="s3", user_id=1, duration_minutes=10.0, started_at=stamp, local_day=tomorrow)).stats
    assert model.stats.current_streak_days == 2
    assert model.stats.last_session_day == tomorrow


def test_a_real_missed_day_still_breaks_the_streak():
    """The guard above must not swallow the genuine case."""
    upd = BaselineUpdater()
    model = StudentModel(user_id=1)
    for day, sid in (("2026-07-01", "s1"), ("2026-07-02", "s2")):
        ses = PracticeSession(id=sid, user_id=1, duration_minutes=20.0, source="karaoke",
                              started_at=f"{day}T10:00:00.000Z")
        model.stats = upd.update(model, ses).stats
    assert model.stats.current_streak_days == 2

    gap = PracticeSession(id="s3", user_id=1, duration_minutes=20.0, source="karaoke",
                          started_at="2026-07-05T10:00:00.000Z")
    assert upd.update(model, gap).stats.current_streak_days == 1


def test_the_local_day_rides_through_the_api(client):
    """The whole path: the client's day is accepted at the boundary, stored on the
    session, and the streak the Account tab reads is folded on it."""
    from app.student import store

    auth = register(client, "seoul")
    for stamp, day in (("2026-07-05T23:50:00.000Z", "2026-07-06"),
                       ("2026-07-07T00:10:00.000Z", "2026-07-07")):
        r = client.post("/student/sessions", headers=auth, json={
            "started_at": stamp, "local_day": day, "duration_minutes": 20, "source": "studio",
        })
        assert r.status_code == 201, r.text
    stats = client.get("/student/model", headers=auth).json()["stats"]
    assert stats["current_streak_days"] == 2
    assert stats["last_session_day"] == "2026-07-07"
    conn = store.connect()
    try:
        uid = conn.execute("SELECT user_id FROM student_sessions LIMIT 1").fetchone()[0]
        days = sorted(s.local_day for s in store.list_sessions(conn, uid))
    finally:
        conn.close()
    assert days == ["2026-07-06", "2026-07-07"]
    # ...and a replay folds the same days again.
    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    _poll_rebuild(client, r.json()["job_id"], auth)
    assert client.get("/student/model", headers=auth).json()["stats"]["current_streak_days"] == 2


def test_the_zone_rides_through_the_api_and_the_stats_name_it(client):
    """The client sends the zone beside the day; it is stored on the session,
    the stats the Account tab reads say which zone the streak is counted in,
    and a row from before clients sent days (schema 1) replays alongside the
    new ones, on the only day it has, without a zone of its own."""
    import json

    from app.student import store

    auth = register(client, "tokyo")
    r = client.post("/student/sessions", headers=auth, json={
        "started_at": "2026-07-06T15:10:00.000Z", "local_day": "2026-07-07",
        "tz": "Asia/Tokyo", "duration_minutes": 20, "source": "studio",
    })
    assert r.status_code == 201, r.text
    assert r.json()["session"]["tz"] == "Asia/Tokyo"
    assert r.json()["session"]["schema_version"] == SCHEMA_VERSION
    stats = client.get("/student/model", headers=auth).json()["stats"]
    assert stats["streak_tz"] == "Asia/Tokyo"
    assert stats["current_streak_days"] == 1

    conn = store.connect()
    try:
        uid = conn.execute("SELECT user_id FROM student_sessions LIMIT 1").fetchone()[0]
        row = conn.execute(
            "SELECT payload, schema_version FROM student_sessions WHERE user_id = ?", (uid,)
        ).fetchone()
        assert row["schema_version"] == SCHEMA_VERSION
        assert json.loads(row["payload"])["tz"] == "Asia/Tokyo"
        # A row an older build wrote: no day, no zone, schema 1. On the stamp's
        # UTC clock — the only clock it has — it sits two days before.
        legacy = {"id": "ses_legacy", "user_id": uid, "started_at": "2026-07-05T14:30:00.000Z",
                  "duration_minutes": 20.0, "source": "studio", "schema_version": 1}
        conn.execute(
            "INSERT INTO student_sessions (id, user_id, started_at, payload, schema_version)"
            " VALUES (?, ?, ?, ?, ?)",
            ("ses_legacy", uid, legacy["started_at"], json.dumps(legacy), 1),
        )
        conn.commit()
        shapes = {s.id: (s.local_day, s.tz, s.schema_version)
                  for s in store.list_sessions(conn, uid)}
    finally:
        conn.close()
    assert shapes["ses_legacy"] == ("", "", 1)
    assert len(shapes) == 2

    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    assert _poll_rebuild(client, r.json()["job_id"], auth)["result"]["replayed_sessions"] == 2
    stats = client.get("/student/model", headers=auth).json()["stats"]
    # The legacy row's UTC day (the 5th) and the new row's local day (the 7th):
    # the mixed log folds, and the zone named is the one that was named.
    assert stats["sessions_count"] == 2
    assert stats["last_session_day"] == "2026-07-07"
    assert stats["streak_tz"] == "Asia/Tokyo"


def test_a_zone_that_is_not_a_zone_name_is_refused(client):
    """Folded verbatim into the stats row every model read parses, so it is
    bounded and shaped like a zone name — and nothing more, since the server's
    tzdata is not the device's and the take matters more than its label."""
    auth = register(client, "zoned")
    body = {"started_at": "2026-07-05T23:50:00.000Z", "local_day": "2026-07-06",
            "duration_minutes": 20}
    for bad in ("", "Asia/", "/Tokyo", "Asia//Tokyo", "a zone", "x" * 65, "<b>"):
        r = client.post("/student/sessions", headers=auth, json=body | {"tz": bad})
        assert r.status_code == 422, (bad, r.text)
    for fine in ("Asia/Tokyo", "America/Argentina/Buenos_Aires", "Etc/GMT+9", "UTC",
                 "America/Port-au-Prince"):
        r = client.post("/student/sessions", headers=auth, json=body | {"tz": fine})
        assert r.status_code == 201, (fine, r.text)
    # No zone at all is an older client, and still lands.
    assert client.post("/student/sessions", headers=auth, json=body).status_code == 201


def test_one_progress_snapshot_per_day_is_the_students_day(client):
    """The daily snapshot is deduped against the newest one's day. On the stamp's
    UTC day a Los Angeles evening at 16:00 and 17:30 (23:00Z, 00:30Z) took two
    snapshots for one sitting, and a Seoul student practising Monday 23:30 and
    Tuesday 08:50 (14:30Z and 23:50Z, one UTC day) got no snapshot for Tuesday.
    One per day means one per day the student would name — on ingest and again
    on replay, which rebuilds the series from the same sessions."""
    from app.student import store

    def post(auth, stamp, day):
        r = client.post("/student/sessions", headers=auth, json={
            "started_at": stamp, "local_day": day, "duration_minutes": 20, "source": "studio",
        })
        assert r.status_code == 201, r.text

    def snapshot_days(auth):
        # Read as a chart would read a mixed series: the snapshot's own day, else
        # the stamp's — so a wrong count fails here on the count, not on a key.
        snaps = client.get("/student/model", headers=auth).json()["progress"]
        return [p.get("day") or p["taken_at"][:10] for p in snaps]

    la = register(client, "losangeles")
    post(la, "2026-07-06T23:00:00.000Z", "2026-07-06")      # 16:00 PDT
    post(la, "2026-07-07T00:30:00.000Z", "2026-07-06")      # 17:30 PDT, the same evening
    assert snapshot_days(la) == ["2026-07-06"], "one evening took two snapshots"

    seoul = register(client, "seoul")
    post(seoul, "2026-07-06T14:30:00.000Z", "2026-07-06")   # Mon 23:30 KST
    post(seoul, "2026-07-06T23:50:00.000Z", "2026-07-07")   # Tue 08:50 KST
    assert snapshot_days(seoul) == ["2026-07-07", "2026-07-06"], "Tuesday's snapshot was skipped"

    for auth, days in ((la, ["2026-07-06"]), (seoul, ["2026-07-07", "2026-07-06"])):
        r = client.post("/student/rebuild", headers=auth)
        assert r.status_code == 202, r.text
        _poll_rebuild(client, r.json()["job_id"], auth)
        assert snapshot_days(auth) == days
        # ...and each one names its day, so the next ingest dedupes against it.
        assert [p["day"] for p in client.get("/student/model", headers=auth).json()["progress"]] == days

    # A snapshot written before sessions carried a day still dedupes on the only
    # day it has — the stamp's — rather than taking one more on every session.
    conn = store.connect()
    try:
        uid = conn.execute("SELECT user_id FROM student_sessions ORDER BY user_id LIMIT 1").fetchone()[0]
        store.clear_projections(conn, uid)
        conn.execute(
            "INSERT INTO student_progress_snapshots (id, user_id, taken_at, payload) VALUES (?, ?, ?, ?)",
            ("snap_legacy", uid, "2026-07-01T10:00:00.000Z",
             '{"id": "snap_legacy", "taken_at": "2026-07-01T10:00:00.000Z"}'))
        conn.commit()
        assert store.latest_snapshot_day(conn, uid) == "2026-07-01"
    finally:
        conn.close()


def test_a_local_day_the_stamp_cannot_fall_on_is_refused(client):
    """Stored verbatim and read by every later fold, like the stamp — so a day no
    clock on Earth puts that stamp on is a client bug to refuse, not a streak to
    write down. One day either side is honest (UTC-12 to UTC+14)."""
    auth = register(client, "skewed")
    body = {"started_at": "2026-07-05T23:50:00.000Z", "duration_minutes": 20}
    for bad in ("2026-07-08", "2026-07-03", "2026-13-45", "yesterday"):
        r = client.post("/student/sessions", headers=auth, json=body | {"local_day": bad})
        assert r.status_code == 422, (bad, r.text)
    for fine in ("2026-07-04", "2026-07-05", "2026-07-06"):
        r = client.post("/student/sessions", headers=auth, json=body | {"local_day": fine})
        assert r.status_code == 201, (fine, r.text)
    # No day at all is an older client, and still lands.
    assert client.post("/student/sessions", headers=auth, json=body).status_code == 201


def test_a_future_started_at_is_refused_at_the_door():
    """Format was checked, range was not — and a future stamp is stored verbatim
    and then read for ever, freezing the streak and the trend with no way back
    through the API. Ordinary clock skew still passes."""
    ok = datetime.now(timezone.utc) + timedelta(hours=MAX_CLOCK_SKEW_HOURS - 1)
    assert SessionIn(started_at=ok.isoformat()).started_at.endswith("Z")
    for bad in (datetime.now(timezone.utc) + timedelta(days=400), datetime(1999, 12, 31,
                                                                          tzinfo=timezone.utc)):
        with pytest.raises(ValidationError) as e:
            SessionIn(started_at=bad.isoformat())
        assert "clock" in str(e.value)


# --- API flow -------------------------------------------------------------------


def test_requires_auth(client):
    assert client.get("/student/model").status_code == 401
    assert client.post("/student/sessions", json=session_body()).status_code == 401


def test_sight_read_take_is_ingested_not_a_500(client):
    """A take flagged as a first read must ingest, and observe sight_reading.

    This path referenced `pitch` — a name left dangling when intonation moved to
    the cents ramp and the `pitch = report["pitch_score"]` binding was deleted. It
    was a NameError waiting for the first client to set metadata.sight_read, and
    there is no try/except on the ingest path: the 500 would have taken the whole
    session with it, not just this one skill. Nothing sets the flag today, which
    is the only reason nobody has hit it.
    """
    auth = register(client, "reader")
    r = client.post(
        "/student/sessions",
        headers=auth,
        json=session_body(metadata={"sight_read": True}),
    )
    assert r.status_code == 201, r.text
    assert "sight_reading" in r.json()["updated_skills"]

    skills = client.get("/student/model", headers=auth).json()["technical"]["skills"]
    # Blended from the cents-derived intonation (93.33) and rhythm_score (60.0).
    assert skills["sight_reading"]["level"] == pytest.approx(76.67, abs=0.01)


def test_under_13_cannot_ingest_a_session(client):
    """COPPA: a practice session embeds an /analyze report — audio-derived data
    about the child. An account awaiting parental consent must be blocked from the
    collecting writes, same as the community ones."""
    auth = register(client, "kid", birth_year=2019)  # → 'pending'
    for method, path, body in [
        ("post", "/student/sessions", session_body()),
        ("put", "/student/learning-profile", {"instrument": "violin", "level": "beginner"}),
        ("post", "/student/goals", {"title": "vibrato", "kind": "skill"}),
        ("post", "/student/notes", {"text": "worked on shifting"}),
    ]:
        r = getattr(client, method)(path, json=body, headers=auth)
        assert r.status_code == 403, f"{method.upper()} {path} not consent-gated: {r.status_code}"
        assert r.headers["X-Consent-Required"] == "parental_consent_required"
    # A read is still fine — it collects nothing.
    assert client.get("/student/model", headers=auth).status_code == 200


def test_ingest_updates_model_and_recommends(client):
    auth = register(client)

    r = client.post("/student/sessions", json=session_body(), headers=auth)
    assert r.status_code == 201, r.text
    out = r.json()
    assert "intonation" in out["updated_skills"]
    assert "double_stops" in out["updated_skills"]

    model = client.get("/student/model", headers=auth).json()
    assert model["stats"]["sessions_count"] == 1
    # report()'s default cents=4.0 -> 100*(1 - 4/60) = 93.33. (Was 55.0, i.e.
    # report()'s pitch_score — which intonation no longer reads.)
    assert model["technical"]["skills"]["intonation"]["level"] == 93.33
    assert model["technical"]["skills"]["intonation"]["observations"] == 1

    # One observation -> low confidence -> no findings yet (the engine must not
    # diagnose from thin evidence). A second session crosses the threshold.
    assert client.get("/student/diagnosis", headers=auth).json()["findings"] == []
    client.post("/student/sessions", json=session_body(), headers=auth)
    diagnosis = client.get("/student/diagnosis", headers=auth).json()
    assert diagnosis["findings"], "weak skills with evidence should produce findings"
    assert all(f["summary"] for f in diagnosis["findings"])

    recs = client.get("/student/model", headers=auth).json()["recommendations"]
    assert recs and all(r_["reason"] for r_ in recs)

    skills = client.get("/student/skills", headers=auth).json()["skills"]
    by_id = {s["def"]["id"]: s for s in skills}
    assert by_id["intonation"]["estimate"]["observations"] == 2
    assert by_id["shifting"]["estimate"]["level"] is None   # never observed

    history = client.get("/student/skills/intonation/history", headers=auth).json()
    assert len(history["points"]) == 2
    # Scoped in SQL, not filtered in Python — the route used to read every skill's
    # whole series and keep one. A skill with no observations still answers empty.
    assert client.get("/student/skills/shifting/history", headers=auth).json()["points"] == []


def test_skill_history_is_a_bounded_page_of_the_newest_points(client):
    """student_skill_history gets a row per skill per observation and is never
    pruned, so the only ceiling on this series is a lifetime of practice under
    MAX_SESSIONS_PER_USER — and the one client caller passes no bound. Unbounded,
    a long-lived account's series was built whole in memory on a 2 GB task, and
    held one of six pooled connections while it was, to draw a sparkline."""
    auth = register(client, "longseries")
    for i in range(5):
        assert client.post(
            "/student/sessions", headers=auth,
            json=session_body(started_at=f"2026-06-0{i + 1}T10:00:00.000Z"),
        ).status_code == 201

    all_points = client.get("/student/skills/intonation/history", headers=auth).json()["points"]
    assert len(all_points) == 5

    page = client.get("/student/skills/intonation/history?limit=2",
                      headers=auth).json()["points"]
    # The NEWEST two, still oldest-first: a trend is read off the recent end.
    assert page == all_points[-2:]

    # And the ceiling is the server's, not the caller's.
    assert client.get("/student/skills/intonation/history?limit=99999",
                      headers=auth).status_code == 422

    since = client.get("/student/skills/intonation/history?since=2026-06-04",
                       headers=auth).json()["points"]
    assert [p["at"] for p in since] == [p["at"] for p in all_points[-2:]]


def test_the_session_ingest_has_a_per_account_brake(client, monkeypatch):
    """Every ingest re-derives the behavioral hypotheses from the whole log, so the
    cost of one POST grows with the log behind it and filling a log is quadratic.
    MAX_SESSIONS_PER_USER only stops that at 20,000 — thousands of requests after
    each one became expensive, and six such loops hold all six pooled connections."""
    from app.student import api as student_api

    auth = register(client, "floody")
    monkeypatch.setattr(student_api, "SESSION_BURST_PER_MIN", 2)

    for _ in range(2):
        assert client.post("/student/sessions", headers=auth,
                           json=session_body()).status_code == 201
    r = client.post("/student/sessions", headers=auth, json=session_body())
    assert r.status_code == 429
    assert r.headers.get("Retry-After")

    # Keyed on the account, not the address — a classroom shares one address.
    other = register(client, "innocent")
    assert client.post("/student/sessions", headers=other,
                       json=session_body()).status_code == 201


def test_a_probe_tag_that_is_not_a_string_is_still_ordinary_practice(client):
    """`metadata` is free-form, so `diagnostic_probe` is whatever a client put
    there. A list landed in a dict lookup as a key and raised "unhashable type"
    from inside extract_observations — which ingest catches, so the take was stored
    with its whole fold silently discarded: no skill update, no recommendation, and
    no way to tell from the 201."""
    auth = register(client, "badprobe")
    r = client.post("/student/sessions", headers=auth,
                    json=session_body(metadata={"diagnostic_probe": ["scale_intonation"]}))
    assert r.status_code == 201, r.text
    assert "intonation" in r.json()["updated_skills"]

    # ...and the read side survives it too.
    diag = client.get("/student/diagnostic", headers=auth).json()
    assert diag["completed_probe_ids"] == []


def test_duration_only_studio_session_counts_time_not_skills(client):
    """The Studio posts duration-only sessions (no analyses) on leave: they must
    make total_minutes/streak honest without inventing skill observations."""
    auth = register(client, "studioist")

    r = client.post("/student/sessions", headers=auth, json={
        "started_at": "2026-07-04T10:00:00+00:00",
        "duration_minutes": 42.5,
        "source": "studio",
        "metadata": {"tools": ["tuner", "metronome"]},
    })
    assert r.status_code == 201, r.text
    assert r.json()["updated_skills"] == []

    model = client.get("/student/model", headers=auth).json()
    assert model["stats"]["sessions_count"] == 1
    assert model["stats"]["total_minutes"] == 42.5
    assert model["stats"]["current_streak_days"] == 1
    assert all(s["level"] is None for s in model["technical"]["skills"].values())

    # A graded take alongside keeps the studio minutes and adds the skills.
    client.post("/student/sessions", json=session_body(minutes=None), headers=auth)
    model = client.get("/student/model", headers=auth).json()
    assert model["stats"]["sessions_count"] == 2
    assert model["stats"]["total_minutes"] == 42.5
    assert model["technical"]["skills"]["intonation"]["level"] is not None


def test_model_reports_bands_and_unknowns(client):
    """The API presents estimates as bands with current confidence, and states
    which skills it cannot see plus the modality that would let it."""
    auth = register(client, "honest")
    client.post("/student/sessions", json=session_body(), headers=auth)

    model = client.get("/student/model", headers=auth).json()
    intonation = model["technical"]["skills"]["intonation"]
    assert intonation["level_low"] <= intonation["level"] <= intonation["level_high"]
    assert 0 < intonation["confidence_now"] <= intonation["confidence"]

    needs = {u["skill_id"]: u["needs"] for u in model["unknowns"]}
    assert "intonation" not in needs                 # observed -> not unknown
    assert "bow_take" in needs["bow_control"]         # now measured by the bow warm-up
    assert "vision" in needs["shifting"]              # still a genuine blind spot

    skills = client.get("/student/skills", headers=auth).json()["skills"]
    by_id = {s["def"]["id"]: s for s in skills}
    assert by_id["bow_control"]["def"]["observable_via"] == ["bow_take", "teacher"]
    assert "confidence_now" in by_id["intonation"]["estimate"]


def test_plan_fills_requested_minutes(client):
    auth = register(client, "planner")
    client.post("/student/sessions", json=session_body(), headers=auth)
    client.post("/student/sessions", json=session_body(), headers=auth)

    plan = client.get("/student/plan", params={"minutes": 30}, headers=auth).json()
    assert plan["total_minutes"] == 30
    assert sum(s["minutes"] for s in plan["segments"]) == 30
    assert plan["segments"][0]["activity"] == "warmup"
    assert all(s["why"] for s in plan["segments"])


def test_stats_sources_keeps_a_bounded_key_set():
    """`sources` is keyed on the client's `source` tag and lives in the one stats
    row every model load parses. The tag is short now, but a never-seen tag per
    session would still add a key per ingest for the life of the log."""
    from app.student.baseline import MAX_SOURCE_KEYS, OTHER_SOURCE
    from app.student.model import PerformanceStatistics

    stats = PerformanceStatistics()
    for i in range(MAX_SOURCE_KEYS * 3):
        session = PracticeSession(id=f"ses_{i}", user_id=1, started_at=now_iso(),
                                  duration_minutes=5.0, source=f"tool-{i}")
        stats = BaselineUpdater._fold_stats(stats, session)
    assert len(stats.sources) == MAX_SOURCE_KEYS + 1          # the ceiling, plus the bucket
    assert stats.sources[OTHER_SOURCE] == MAX_SOURCE_KEYS * 2
    # A tag that already has a key keeps counting under its own name.
    stats = BaselineUpdater._fold_stats(stats, PracticeSession(
        id="ses_again", user_id=1, started_at=now_iso(), duration_minutes=5.0, source="tool-0"))
    assert stats.sources["tool-0"] == 2


def test_goals_notes_and_rec_status(client):
    auth = register(client, "goals")

    g = client.post("/student/goals",
                    json={"title": "Learn Meditation", "kind": "piece"}, headers=auth)
    assert g.status_code == 201
    goal_id = g.json()["id"]
    assert client.patch(f"/student/goals/{goal_id}",
                        json={"status": "done"}, headers=auth).json()["status"] == "done"
    assert client.patch(f"/student/goals/{goal_id}",
                        json={"status": "nope"}, headers=auth).status_code == 422

    n = client.post("/student/notes", json={"text": "Watch the bow arm."}, headers=auth)
    assert n.status_code == 201
    assert n.json()["author_name"] == "goals"

    client.post("/student/sessions", json=session_body(), headers=auth)
    client.post("/student/sessions", json=session_body(), headers=auth)
    recs = client.get("/student/model", headers=auth).json()["recommendations"]
    assert recs
    rec_id = recs[0]["id"]
    patched = client.patch(f"/student/recommendations/{rec_id}",
                           json={"status": "dismissed"}, headers=auth)
    assert patched.json()["status"] == "dismissed"
    still_open = client.get("/student/model", headers=auth).json()["recommendations"]
    assert rec_id not in [r_["id"] for r_ in still_open]


def _poll_rebuild(client, job_id, auth, tries=100):
    """Poll the async rebuild job until it leaves the queued/running state."""
    import time

    for _ in range(tries):
        status = client.get(f"/student/rebuild/{job_id}", headers=auth).json()
        if status["status"] in ("done", "error"):
            return status
        time.sleep(0.05)
    raise AssertionError(f"rebuild job {job_id} did not finish: {status}")


def test_a_rebuild_job_is_not_readable_by_another_account(client):
    """The rebuild status guard mirrors the lesson one ('not yours = not found') and
    had nothing pinning it either — a refactor that dropped the ownership half would
    hand any signed-in caller another student's replay job."""
    mine = register(client, "rebuildowner")
    theirs = register(client, "rebuildstranger")

    job_id = client.post("/student/rebuild", headers=mine).json()["job_id"]
    assert client.get(f"/student/rebuild/{job_id}", headers=theirs).status_code == 404
    assert client.get(f"/student/rebuild/{job_id}", headers=mine).status_code == 200


def test_rebuild_replays_to_same_state(client):
    auth = register(client, "rebuild")
    client.post("/student/sessions", json=session_body(), headers=auth)
    client.post("/student/sessions",
                json=session_body(analyses=[{"payload": report(pitch=75.0)}]), headers=auth)

    before = client.get("/student/model", headers=auth).json()

    # Rebuild is async now: the POST returns 202 + a job id immediately, the
    # replay runs in a background thread, and the client polls for the result.
    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202
    job_id = r.json()["job_id"]

    status = _poll_rebuild(client, job_id, auth)
    assert status["status"] == "done", status
    # Same count the old synchronous endpoint returned inline.
    assert status["result"]["replayed_sessions"] == 2

    after = client.get("/student/model", headers=auth).json()

    assert after["technical"]["skills"]["intonation"]["level"] == \
        before["technical"]["skills"]["intonation"]["level"]
    assert after["stats"]["sessions_count"] == before["stats"]["sessions_count"]
    # Raw sessions are untouched by a rebuild.
    assert len(client.get("/student/sessions", headers=auth).json()["sessions"]) == 2


def test_a_rebuild_keeps_the_fields_this_build_does_not_know(client):
    """The log is the source of truth and reads of it are tolerant: from_dict
    drops keys the running build's dataclasses do not declare. A rebuild is a
    WRITE — it folds every row and writes its summary back — and writing the
    dataclass back over the row stripped those keys from the log for good. That
    is exactly the state a rollback leaves the server in: the previous image
    against rows the newer one wrote, with a rebuild the first thing an operator
    reaches for."""
    import json

    from app.student import store

    auth = register(client, "rollback")
    assert client.post("/student/sessions", headers=auth,
                       json=session_body()).status_code == 201
    conn = store.connect()
    try:
        uid = conn.execute("SELECT user_id FROM student_sessions LIMIT 1").fetchone()[0]
        # A row a newer build wrote: a field on the session and one on its
        # analysis that this build has never heard of.
        future = PracticeSession(id="ses_future", user_id=uid, started_at=now_iso(),
                                 duration_minutes=12.0, source="karaoke",
                                 analyses=[analysis(report())]).to_dict()
        future["click_bpm"] = 92
        future["schema_version"] = SCHEMA_VERSION + 1
        future["analyses"][0]["engine_detail"] = {"warp": "dtw-2"}
        conn.execute(
            "INSERT INTO student_sessions (id, user_id, started_at, payload, schema_version)"
            " VALUES (?, ?, ?, ?, ?)",
            ("ses_future", uid, future["started_at"], json.dumps(future), SCHEMA_VERSION + 1),
        )
        conn.commit()
    finally:
        conn.close()

    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    assert _poll_rebuild(client, r.json()["job_id"], auth)["result"]["replayed_sessions"] == 2

    conn = store.connect()
    try:
        row = conn.execute(
            "SELECT payload FROM student_sessions WHERE id = ?", ("ses_future",)
        ).fetchone()
    finally:
        conn.close()
    payload = json.loads(row["payload"])
    assert payload["click_bpm"] == 92, "the replay trimmed the log"
    assert payload["analyses"][0]["engine_detail"] == {"warp": "dtw-2"}
    # ...while the derived fields were re-derived, as a replay is for.
    assert payload["summary"]["engine"]
    assert payload["schema_version"] == SCHEMA_VERSION + 1


def test_the_rebuild_has_a_per_account_brake(client, monkeypatch):
    """The third door to the whole-log recompute, and the heaviest: a rebuild
    re-folds every session in the log on a pooled connection held for the whole
    replay. Coalescing only stops two from overlapping — a loop that polls to
    done and posts again kept a connection and a core busy indefinitely."""
    from app.student import api as student_api

    auth = register(client, "rebuilder")
    client.post("/student/sessions", json=session_body(), headers=auth)
    monkeypatch.setattr(student_api, "REBUILD_BURST_PER_MIN", 2)

    for _ in range(2):
        r = client.post("/student/rebuild", headers=auth)
        assert r.status_code == 202, r.text
        _poll_rebuild(client, r.json()["job_id"], auth)
    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 429, r.text
    assert r.headers.get("Retry-After")

    # Keyed on the account, on its own counter — another account is unaffected.
    other = register(client, "bystander")
    assert client.post("/student/rebuild", headers=other).status_code == 202


def test_two_simultaneous_rebuild_posts_share_one_job(client, monkeypatch):
    """Check-then-create across two connections left a gap between the SELECT
    and the INSERT's commit; two posts inside it both started a replay, and the
    two cleared and re-folded the same rows underneath each other. The window
    is widened here so the race is a certainty rather than a coin toss."""
    import threading
    import time

    from app.student import jobs

    auth = register(client, "doubletap")
    client.post("/student/sessions", json=session_body(), headers=auth)

    real = jobs._active_row

    def slow_check(conn, user_id):
        found = real(conn, user_id)
        time.sleep(0.4)           # the other post lands in here
        return found

    monkeypatch.setattr(jobs, "_active_row", slow_check)

    job_ids: list[str] = []

    def post() -> None:
        r = client.post("/student/rebuild", headers=auth)
        assert r.status_code == 202, r.text
        job_ids.append(r.json()["job_id"])

    threads = [threading.Thread(target=post) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert len(job_ids) == 2
    assert job_ids[0] == job_ids[1], "two replays were started for one account"
    _poll_rebuild(client, job_ids[0], auth)


def test_a_rebuild_that_cannot_write_its_status_does_not_kill_the_thread(monkeypatch):
    """Every jobs.update takes a pooled connection of its own, so any of them can
    fail on a pool timeout or a transient database error. The first one used to sit
    outside the try: it raised, the daemon thread died, and the row stayed 'queued'
    — which active_for hands back on every later POST, so that account could never
    rebuild again."""
    from app.student import api as student_api
    from app.student import jobs

    def no_database(*a, **k):
        raise RuntimeError("connection pool exhausted")

    monkeypatch.setattr(jobs, "update", no_database)
    student_api._run_rebuild("job_dead", 7)      # must return, not raise


def test_the_replay_connection_is_released_before_the_terminal_status_write(monkeypatch):
    """The replay's connection is one of six, and jobs.update wants a second — so
    writing DONE while the first was still held made every rebuild thread hold two
    at once, and a handful of concurrent rebuilds waited each other out on a pool
    that cannot grow."""
    from app.student import api as student_api
    from app.student import jobs, store

    closed: list[bool] = []
    writes: list[tuple[str, bool]] = []

    class FakeConn:
        def close(self):
            closed.append(True)

    monkeypatch.setattr(store, "connect", lambda: FakeConn())
    monkeypatch.setattr(student_api.StudentModelService, "rebuild", lambda self, uid: 3)
    monkeypatch.setattr(jobs, "update",
                        lambda job_id, **f: writes.append((f.get("status"), bool(closed))))

    student_api._run_rebuild("job_ok", 7)
    assert writes == [(jobs.RUNNING, False), (jobs.DONE, True)]


def test_a_rebuild_job_that_stopped_moving_stops_blocking_that_account(client):
    """reclaim_orphans only runs at boot. A job whose worker died in a way it could
    not write down — the database being what failed — was therefore handed back by
    active_for on every later POST, and that account could not rebuild again until
    the container restarted."""
    from datetime import datetime, timedelta, timezone

    from app.student import jobs, store

    uid = 987_654  # no row needed in community: the job table only carries the id
    job = jobs.create(user_id=uid)
    assert jobs.active_for(uid) is not None      # one that just started still coalesces

    stale = datetime.now(timezone.utc) - timedelta(minutes=jobs.STALE_AFTER_MINUTES + 5)
    conn = store.connect()
    try:
        conn.execute(
            "UPDATE student_rebuild_jobs SET status = ?, updated_at = ? WHERE id = ?",
            (jobs.RUNNING, stale.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z", job.id),
        )
        conn.commit()
    finally:
        conn.close()

    assert jobs.active_for(uid) is None


def _age_job(job_id: str, minutes: float) -> None:
    """Backdate a job row's updated_at, the way a long-running replay would."""
    from app.student import store

    stale = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    conn = store.connect()
    try:
        conn.execute(
            "UPDATE student_rebuild_jobs SET updated_at = ? WHERE id = ?",
            (stale.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z", job_id),
        )
        conn.commit()
    finally:
        conn.close()


def test_a_replay_that_outruns_the_staleness_window_still_coalesces(client):
    """The staleness window has to be a LIVENESS check, not a deadline.

    A rebuild writes its status twice — picked up, then finished — so with nothing
    beating in between, a replay that ran longer than STALE_AFTER_MINUTES stopped
    being seen by active_for. The next POST would then start a SECOND replay, and
    rebuild opens with clear_projections: the two clear and replay the same rows
    underneath each other, and since student_skill_history has no unique key and
    each replay commits only at the end, both sets land and every point on that
    account is duplicated. A working replay says so."""
    import time

    from app.student import jobs

    uid = 987_655
    job = jobs.create(user_id=uid)
    jobs.update(job.id, status=jobs.RUNNING)
    _age_job(job.id, jobs.STALE_AFTER_MINUTES + 5)
    assert jobs.active_for(uid) is None          # an untouched row is not believed

    with jobs.heartbeat(job.id, every_s=0.01):
        for _ in range(200):
            if jobs.active_for(uid) is not None:
                break
            time.sleep(0.01)
    assert jobs.active_for(uid) is not None, (
        "a live replay stopped coalescing, so the next POST would clear-and-replay "
        "its rows underneath it"
    )

    # And the beat cannot resurrect a job that has finished.
    jobs.update(job.id, status=jobs.DONE)
    jobs.touch(job.id)
    assert jobs.active_for(uid) is None


def test_a_failing_close_does_not_replace_the_rebuild_error(monkeypatch, caplog):
    """The log is the only place a background replay's failure is written down.
    close() runs in a finally around the replay, so a raise there would REPLACE
    the exception on its way out and the record would name the close error
    instead of the cause."""
    from app.student import api as student_api
    from app.student import jobs, store

    class FakeConn:
        def close(self):
            raise RuntimeError("connection already returned to the pool")

    def blow_up(self, uid):
        raise ValueError("engine blew up mid-replay")

    writes: list[dict] = []
    monkeypatch.setattr(store, "connect", lambda: FakeConn())
    monkeypatch.setattr(student_api.StudentModelService, "rebuild", blow_up)
    monkeypatch.setattr(jobs, "update", lambda job_id, **f: writes.append(f))

    with caplog.at_level("ERROR", logger="tentacle"):
        student_api._run_rebuild("job_masked", 7)
    assert writes[-1]["status"] == jobs.ERROR
    failures = [r for r in caplog.records if "job_masked" in r.getMessage() and "failed" in r.getMessage()]
    assert failures and failures[-1].exc_info is not None
    assert "engine blew up mid-replay" in str(failures[-1].exc_info[1]), failures[-1]


def test_a_rebuild_failure_does_not_hand_the_exception_text_to_the_poller(monkeypatch):
    """Job.public() returns `error` verbatim to whoever polls the job, and the
    likeliest failure here is a psycopg one whose message names the database host,
    its private IP and its port. The cause belongs in the log, not on a phone."""
    from app.student import api as student_api
    from app.student import jobs, store

    def refuse_connect():
        raise RuntimeError(
            'connection to server at "tentacle-db.cluster-abc.rds.amazonaws.com" '
            '(10.0.3.7), port 5432 failed'
        )

    writes: list[dict] = []
    monkeypatch.setattr(store, "connect", refuse_connect)
    monkeypatch.setattr(jobs, "update", lambda job_id, **f: writes.append(f))

    student_api._run_rebuild("job_leaky", 7)
    last = writes[-1]
    assert last["status"] == jobs.ERROR and last["error_kind"] == "failed"
    for secret in ("10.0.3.7", "rds.amazonaws.com", "5432"):
        assert secret not in last["error"], last
    assert last["error"]     # still tells the poller something went wrong


def test_history_paging_is_a_page_of_one_series(client):
    """The LIMIT lands on the whole result set, so an all-skills page would hand
    back each skill's series truncated to an arbitrary fraction of itself, with
    the quiet skills missing entirely — and it could no longer use the
    (user_id, skill_id, observed_at) index to order it."""
    from app.student import store

    auth = register(client, "pager")
    for i in range(3):
        assert client.post(
            "/student/sessions", headers=auth,
            json=session_body(started_at=f"2026-06-0{i + 1}T10:00:00.000Z"),
        ).status_code == 201

    uid = client.get("/student/model", headers=auth).json()["user_id"]
    conn = store.connect()
    try:
        whole = store.skill_history(conn, uid)
        assert len(whole) > 1, "need more than one skill's series to page across"
        with pytest.raises(ValueError):
            store.skill_history(conn, uid, limit=2)
        page = store.skill_history(conn, uid, skill_id="intonation", limit=2)
        assert [p["at"] for p in page["intonation"]] == \
            [p["at"] for p in whole["intonation"][-2:]]
    finally:
        conn.close()


def test_a_repeat_status_patch_does_not_replay_the_whole_log(client, monkeypatch):
    """set_recommendation_status runs the same whole-log _refresh_hypotheses an
    ingest does. Re-sending the status a card already has — a double tap, a retry
    after a dropped response — changes nothing the refresh reads, so it must not
    cost a walk of the account's entire session log (or extend the cool-down
    clock, which a repeat is not a reason to do)."""
    from app.student import service as student_service

    auth = register(client, "repeater")
    for _ in range(2):
        client.post("/student/sessions", json=session_body(), headers=auth)
    rec_id = client.get("/student/model", headers=auth).json()["recommendations"][0]["id"]

    walks: list[int] = []
    real = student_service.StudentModelService._refresh_hypotheses

    def counted(self, user_id):
        walks.append(user_id)
        return real(self, user_id)

    monkeypatch.setattr(student_service.StudentModelService, "_refresh_hypotheses", counted)

    first = client.patch(f"/student/recommendations/{rec_id}",
                         json={"status": "dismissed"}, headers=auth)
    assert first.status_code == 200 and first.json()["status"] == "dismissed"
    assert len(walks) == 1

    again = client.patch(f"/student/recommendations/{rec_id}",
                         json={"status": "dismissed"}, headers=auth)
    assert again.status_code == 200
    assert len(walks) == 1, "a no-op status change replayed the whole log"
    assert again.json()["closed_at"] == first.json()["closed_at"]


def test_the_recommendation_patch_carries_the_same_brake_as_the_ingest(client, monkeypatch):
    """The ingest brake alone did not close the loop it was written for: the same
    whole-log _refresh_hypotheses runs from set_recommendation_status, and one
    ingest hands the caller a rec id it can then PATCH as fast as the network
    allows, with the ingest budget fully intact."""
    from app.student import api as student_api

    auth = register(client, "recflood")
    for _ in range(2):
        client.post("/student/sessions", json=session_body(), headers=auth)
    rec_id = client.get("/student/model", headers=auth).json()["recommendations"][0]["id"]

    monkeypatch.setattr(student_api, "REC_BURST_PER_MIN", 2)
    for status in ("done", "dismissed"):
        assert client.patch(f"/student/recommendations/{rec_id}",
                            json={"status": status}, headers=auth).status_code == 200
    r = client.patch(f"/student/recommendations/{rec_id}",
                     json={"status": "open"}, headers=auth)
    assert r.status_code == 429, r.text
    assert r.headers.get("Retry-After")

    # Keyed on the account, and on its own counter — the ingest's budget is untouched.
    assert client.post("/student/sessions", json=session_body(),
                       headers=auth).status_code == 201


def test_a_cool_down_stamp_with_no_offset_does_not_wedge_the_plan():
    """The third read of a stored timestamp, and the one on the hottest path: the
    cool-down clock is consulted from _apply's recommendation step on every single
    ingest. A row written before the boundary normalised stamps is naive, which
    parses fine and then raises TypeError on the subtraction — past a guard
    written for ValueError."""
    from app.student.baseline import _cooling_refs

    dismissed = Recommendation(id="r1", kind="exercise", ref="ex:detache",
                               title="Détaché", reason="because",
                               status="dismissed", closed_at="2026-06-01T10:00:00")
    old = Recommendation(id="r2", kind="exercise", ref="ex:scales",
                         title="Scales", reason="because",
                         status="dismissed", closed_at="2026-01-01T10:00:00")
    cooling = _cooling_refs([dismissed, old], now="2026-06-02T10:00:00Z")
    assert cooling == {"ex:detache"}   # one day into a fourteen-day cool-down


def test_exercise_generator_matches_spec(client):
    auth = register(client, "exgen")
    ex = client.post("/student/exercise",
                     json={"target_skills": ["shifting"], "difficulty": 50}, headers=auth).json()
    assert "shifting" in ex["target_skills"]
    assert ex["catalog_ref"] or ex["musicxml"]
    assert ex["instructions"]


def test_delete_data_erases_everything(client):
    auth = register(client, "eraser")
    client.post("/student/sessions", json=session_body(), headers=auth)
    assert client.delete("/student/data", headers=auth).json()["deleted"] is True

    model = client.get("/student/model", headers=auth).json()
    assert model["technical"]["skills"] == {}
    assert model["stats"]["sessions_count"] == 0
    assert client.get("/student/sessions", headers=auth).json()["sessions"] == []


# --- dated events ------------------------------------------------------------


def test_event_crud_and_model_exposure(client):
    auth = register(client, "planner")

    r = client.post("/student/events", headers=auth, json={
        "kind": "commitment", "title": "Tuesday lesson",
        "starts_on": "2026-07-21", "weekday": 1})
    assert r.status_code == 201, r.text
    event_id = r.json()["id"]
    assert r.json()["weekday"] == 1

    listed = client.get("/student/events", headers=auth).json()["events"]
    assert [e["id"] for e in listed] == [event_id]

    # Active events ride along on the model the client already fetches.
    assert [e["id"] for e in client.get("/student/model", headers=auth).json()["events"]] == [event_id]

    # Filters
    assert client.get("/student/events?kind=milestone", headers=auth).json()["events"] == []

    done = client.patch(f"/student/events/{event_id}", headers=auth, json={"status": "done"})
    assert done.json()["status"] == "done"
    # ...and a non-active event drops off the model.
    assert client.get("/student/model", headers=auth).json()["events"] == []
    assert client.patch("/student/events/nope", headers=auth,
                        json={"status": "done"}).status_code == 404


def test_event_input_is_validated(client):
    auth = register(client, "validator")

    def post(**kw):
        body = {"kind": "milestone", "title": "Audition", "starts_on": "2026-09-01"}
        body.update(kw)
        return client.post("/student/events", headers=auth, json=body)

    assert post(kind="party").status_code == 422              # unknown kind
    assert post(starts_on="01-09-2026").status_code == 422    # not YYYY-MM-DD
    assert post(weekday=9).status_code == 422                 # outside 0-6
    assert post(title="").status_code == 422                  # empty title
    assert post(ends_on="2026-08-01").status_code == 422      # ends before it starts
    assert post().status_code == 201


def test_milestone_reshapes_the_practice_plan(client):
    auth = register(client, "tapering")
    for _ in range(2):
        client.post("/student/sessions", headers=auth,
                    json=session_body(analyses=[{"payload": report(pitch=40.0)}]))

    before = client.get("/student/plan?minutes=60", headers=auth).json()
    ex_before = sum(s["minutes"] for s in before["segments"] if s["activity"] == "exercise")

    today = now_iso()[:10]
    assert client.post("/student/events", headers=auth, json={
        "kind": "milestone", "title": "Conservatoire audition",
        "starts_on": today}).status_code == 201

    after = client.get("/student/plan?minutes=60", headers=auth).json()
    ex_after = sum(s["minutes"] for s in after["segments"] if s["activity"] == "exercise")
    rep = next(s for s in after["segments"] if s["activity"] == "repertoire")

    assert ex_after < ex_before                       # technique yields to the piece
    assert "Conservatoire audition" in rep["why"]     # and the plan says why


def test_delete_data_erases_events(client):
    auth = register(client, "eventeraser")
    client.post("/student/events", headers=auth,
                json={"kind": "milestone", "title": "Recital", "starts_on": "2026-12-01"})
    assert client.delete("/student/data", headers=auth).json()["deleted"] is True
    assert client.get("/student/events", headers=auth).json()["events"] == []


# --- Closed-recommendation cool-down -------------------------------------------


def _iso_days_ago(days: float) -> str:
    from datetime import datetime, timedelta, timezone

    at = datetime.now(timezone.utc) - timedelta(days=days)
    return at.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _closed_rec(ref, status="dismissed", days_ago=1.0, kind="exercise"):
    return Recommendation(id="rec_c", kind=kind, ref=ref, title="t", reason="",
                          status=status, closed_at=_iso_days_ago(days_ago))


def _weak_intonation_model():
    m = StudentModel(user_id=1)
    m.technical.skills["intonation"] = SkillEstimate(
        skill_id="intonation", level=40.0, confidence=0.7, observations=10)
    return m


def _recommend(recently_closed):
    m = _weak_intonation_model()
    diag = BaselineDiagnosisEngine().diagnose(m, [])
    return BaselineRecommendationEngine().recommend(m, diag, recently_closed=recently_closed)


def test_dismissed_ref_cools_down_next_best_is_minted():
    """A ref dismissed yesterday is not re-minted; the engine falls through to
    the next catalog exercise serving the same skill."""
    refs = [r.ref for r in _recommend([_closed_rec("ex_scale_long_tones")])]
    assert "ex_scale_long_tones" not in refs
    assert "ex_octave_frame" in refs        # next intonation exercise in the catalog


def test_dismissal_cooldown_expires():
    refs = [r.ref for r in _recommend([_closed_rec("ex_scale_long_tones", days_ago=30.0)])]
    assert "ex_scale_long_tones" in refs


def test_done_ref_cools_briefly_then_returns():
    fresh = [r.ref for r in _recommend([_closed_rec("ex_scale_long_tones", status="done",
                                                    days_ago=1.0)])]
    assert "ex_scale_long_tones" not in fresh
    later = [r.ref for r in _recommend([_closed_rec("ex_scale_long_tones", status="done",
                                                    days_ago=5.0)])]
    assert "ex_scale_long_tones" in later


def test_legacy_closed_rec_without_stamp_gets_no_cooldown():
    """Pre-closed_at rows have no usable timestamp: resurfacing beats blocking
    a ref forever on unknown age."""
    legacy = Recommendation(id="rec_l", kind="exercise", ref="ex_scale_long_tones",
                            title="t", reason="", status="dismissed")
    assert "ex_scale_long_tones" in [r.ref for r in _recommend([legacy])]


def test_cooling_repertoire_is_skipped_not_downgraded():
    """When the level-matched repertoire pick is cooling, no repertoire rec is
    minted at all — an outgrown rung would read as a demotion."""
    recs = _recommend([_closed_rec("builtin:minuet_g", kind="repertoire")])
    assert not any(r.kind == "repertoire" for r in recs)
    # Control: without the dismissal the ladder pick appears.
    assert any(r.kind == "repertoire" and r.ref == "builtin:minuet_g"
               for r in _recommend([]))


def test_dismissed_recommendation_does_not_resurface_on_next_ingest(client):
    """End-to-end regression: dismiss a rec, post another session, and the same
    ref must NOT come back while its cool-down runs."""
    auth = register(client, "dismisser")
    for _ in range(2):
        client.post("/student/sessions", json=session_body(), headers=auth)
    recs = client.get("/student/model", headers=auth).json()["recommendations"]
    assert recs
    victim = recs[0]
    patched = client.patch(f"/student/recommendations/{victim['id']}",
                           json={"status": "dismissed"}, headers=auth).json()
    assert patched["closed_at"]             # the cool-down clock is stamped
    client.post("/student/sessions", json=session_body(), headers=auth)
    after = client.get("/student/model", headers=auth).json()["recommendations"]
    assert victim["ref"] not in [r["ref"] for r in after]



def test_ingest_resolves_piece_difficulty_from_the_library(client, monkeypatch):
    """The updater folds the library-graded difficulty (an easy piece shifts the
    take's value DOWN), while the stored session keeps exactly what the client
    sent — rebuilds re-resolve with current grades."""
    from app.student import service as student_service

    monkeypatch.setattr(student_service, "_library_difficulty",
                        lambda uid: 10.0 if uid == "muse:1" else None)
    auth = register(client, "difficulty")
    client.post("/student/sessions", headers=auth, json=session_body(
        piece={"key": "muse:1", "title": "Easy piece"},
        analyses=[{"kind": "performance_report", "payload": report()}]))

    skills = client.get("/student/model", headers=auth).json()["technical"]["skills"]
    # First observation defines the level: 100*(1-4/60) = 93.33 shifted by
    # DIFF_BONUS*(10-50)/100 = -12 for the easy piece.
    assert skills["intonation"]["level"] == pytest.approx(81.33, abs=0.05)
    stored = client.get("/student/sessions", headers=auth).json()["sessions"][0]
    assert "difficulty" not in stored["piece"]   # event log = what the client sent


def test_a_non_iso_started_at_is_refused_at_the_door(client):
    """A timestamp is only written once and read for ever after.

    ``started_at`` was a free string, so a client bug could store something no
    later read could parse — and every later read is where it blew up: the streak
    fold, the trend fit, the cadence hypothesis. That's a permanent 500 on ingest,
    progress and hypotheses for that account, with a rebuild re-reading the same
    row and crashing again, i.e. no way out short of DELETE /student/data.
    """
    auth = register(client, "clockless")
    for bad in ("yesterday", "2026-13-45T99:99:99Z", "10:30", "not a date"):
        r = client.post("/student/sessions", headers=auth, json=session_body(started_at=bad))
        assert r.status_code == 422, f"{bad} was accepted: {r.text}"
    # …and nothing was written.
    assert client.get("/student/sessions", headers=auth).json()["sessions"] == []

    # The shapes a client legitimately sends still pass, and are stored in the one
    # format the model itself writes — a naive stamp is read as UTC rather than left
    # to blow up later against a timezone-aware server one.
    for good, stored in (
        ("2026-06-01T10:00:00.000Z", "2026-06-01T10:00:00.000Z"),
        ("2026-06-01T12:00:00+02:00", "2026-06-01T10:00:00.000Z"),
        ("2026-06-01T10:00:00", "2026-06-01T10:00:00.000Z"),
        ("2026-06-01", "2026-06-01T00:00:00.000Z"),
    ):
        r = client.post("/student/sessions", headers=auth, json=session_body(started_at=good))
        assert r.status_code == 201, f"{good} was refused: {r.text}"
        assert r.json()["session"]["started_at"] == stored
    # …and omitting it still means "now".
    assert client.post("/student/sessions", headers=auth,
                       json=session_body(started_at=None)).status_code == 201


def test_a_stored_bad_timestamp_does_not_wedge_the_account(client):
    """The other half: rows written BEFORE the validator existed must not keep
    crashing every read. An unreadable day drops out of the arithmetic instead."""
    from app.student import store

    auth = register(client, "wedged")
    # Ingest normally, then corrupt the stored row the way an old client could have.
    assert client.post("/student/sessions", headers=auth,
                       json=session_body(started_at="2026-06-01T10:00:00.000Z")).status_code == 201
    conn = store.connect()
    try:
        conn.execute("UPDATE student_sessions SET started_at = ?", ("yesterday",))
        conn.commit()
    finally:
        conn.close()

    # Every read that parses a timestamp still answers…
    assert client.get("/student/model", headers=auth).status_code == 200
    assert client.get("/student/progress", headers=auth).status_code == 200
    assert client.get("/student/plan", headers=auth).status_code == 200
    # …and a fresh ingest still lands, so the account is not stuck.
    assert client.post("/student/sessions", headers=auth,
                       json=session_body(started_at="2026-06-02T10:00:00.000Z")).status_code == 201


def test_a_skill_row_stamped_without_an_offset_does_not_wedge_the_account(client):
    """The durable half of the same trap. The boundary normalises incoming stamps
    now, but a projection row written before it did is still on disk, a rebuild
    re-derives it from the same stored session and writes it back unchanged, and
    the only other way out erases the practice log — so the read side has to
    tolerate one rather than 500 every model fetch for that account."""
    import json

    from app.student import store

    auth = register(client, "offsetless")
    assert client.post("/student/sessions", headers=auth,
                       json=session_body(started_at="2026-06-01T10:00:00.000Z")).status_code == 201

    conn = store.connect()
    try:
        rows = conn.execute(
            "SELECT user_id, skill_id, payload FROM student_skill_state").fetchall()
        assert rows, "the ingest wrote no skill state, so this proves nothing"
        for r in rows:
            payload = json.loads(r["payload"])
            payload["last_observed_at"] = "2026-06-01T10:00:00"  # valid ISO, no offset
            conn.execute(
                "UPDATE student_skill_state SET payload = ? WHERE user_id = ? AND skill_id = ?",
                (json.dumps(payload), r["user_id"], r["skill_id"]),
            )
        conn.commit()
    finally:
        conn.close()

    assert client.get("/student/model", headers=auth).status_code == 200
    assert client.get("/student/skills", headers=auth).status_code == 200


def test_session_log_walk_pages_without_losing_rows(client):
    """`iter_sessions_oldest_first` reads the log a page at a time — holding the
    whole of it is what took the task down — so the paging must not drop, repeat
    or reorder a session, including ones sharing a `started_at`."""
    from app.student import store

    conn = store.connect()
    try:
        written = []
        for i in range(store._SESSION_PAGE * 2 + 3):
            # Two sessions per timestamp: the keyset has to break the tie on id,
            # or a page boundary landing mid-tie would skip or repeat one.
            ses = PracticeSession(id=f"ses_page_{i:03d}", user_id=4242,
                                  started_at=f"2026-06-{i // 2 + 1:02d}T10:00:00.000Z")
            store.insert_session(conn, ses)
            written.append(ses.id)
        conn.commit()
        walked = [s.id for s in store.iter_sessions_oldest_first(conn, 4242)]
    finally:
        conn.close()
    assert len(written) > store._SESSION_PAGE  # more than one page, or this proves nothing
    assert walked == written                   # every row, once, in replay order


def test_the_session_log_is_capped_per_account(client, monkeypatch):
    """MAX_SESSION_BYTES bounds ONE session; nothing bounded how many an account
    could stack up, and every ingest re-reads all of them."""
    from app.student import api as student_api

    auth = register(client, "runaway")
    monkeypatch.setattr(student_api, "MAX_SESSIONS_PER_USER", 2)
    for _ in range(2):
        assert client.post("/student/sessions", headers=auth,
                           json=session_body()).status_code == 201
    r = client.post("/student/sessions", headers=auth, json=session_body())
    assert r.status_code == 409
    assert "full" in r.json()["detail"]
    # Erasing the practice data is the way back under it — the account isn't bricked.
    assert client.delete("/student/data", headers=auth).status_code == 200
    assert client.post("/student/sessions", headers=auth,
                       json=session_body()).status_code == 201


@pytest.mark.parametrize("route, body, kind", [
    ("/student/goals", {"title": "Learn Meditation"}, "goals"),
    ("/student/events", {"title": "Lesson", "starts_on": "2026-09-14"}, "events"),
    ("/student/notes", {"text": "Watch the bow arm."}, "notes"),
])
def test_documents_are_capped_per_account(client, monkeypatch, route, body, kind):
    """MAX_DOCUMENT_BYTES bounds ONE goal/event/note; nothing bounded how many an
    account could post, and goals and events are read on every model load."""
    from app.student import api as student_api

    auth = register(client, "hoarder")
    monkeypatch.setattr(student_api, "MAX_DOCUMENTS_PER_USER", 2)
    for _ in range(2):
        assert client.post(route, headers=auth, json=body).status_code == 201
    r = client.post(route, headers=auth, json=body)
    assert r.status_code == 409
    assert kind in r.json()["detail"]
    # Erasing the practice data is the way back under it — the account isn't bricked.
    assert client.delete("/student/data", headers=auth).status_code == 200
    assert client.post(route, headers=auth, json=body).status_code == 201


def test_goal_and_event_reads_are_clamped(client):
    """The model load parses every active goal and event an account holds, so the
    read has a ceiling of its own — whatever the count cap lets the table reach."""
    from app.student import store

    auth = register(client, "listy")
    for i in range(3):
        assert client.post("/student/goals", headers=auth,
                           json={"title": f"goal {i}"}).status_code == 201
        assert client.post("/student/events", headers=auth,
                           json={"title": f"event {i}", "starts_on": f"2026-09-1{i}"}
                           ).status_code == 201
    conn = store.connect()
    try:
        uid = conn.execute("SELECT user_id FROM student_goals LIMIT 1").fetchone()[0]
        assert len(store.list_goals(conn, uid, limit=2)) == 2
        assert len(store.list_events(conn, uid, limit=2)) == 2
        # Asking for more than the ceiling gets the ceiling, not the table.
        assert len(store.list_goals(conn, uid, limit=10_000)) == 3
        assert store._MAX_DOCUMENTS < 10_000
    finally:
        conn.close()


def test_diagnostic_completion_survives_ordinary_practice(client):
    """Completion is a fact about the whole log, not about recent sessions.

    It used to be read off the newest 50 sessions. A student who sits the placement
    probes and then just practises posts a session per graded take, per studio
    session and per bow warm-up — so within a couple of weeks the probe sessions fall
    out of that window, completion reverts to zero, and onboarding asks them to sit
    the placement test again while their answers are still in the database.
    """
    auth = register(client, "placed")
    core = client.get("/student/diagnostic", headers=auth).json()["core_probe_ids"]
    assert core, "the core sequence should not be empty"

    for i, probe in enumerate(core):
        assert client.post(
            "/student/sessions",
            headers=auth,
            json=session_body(
                started_at=f"2026-06-01T{i:02d}:00:00.000Z",
                metadata={"diagnostic_probe": probe},
            ),
        ).status_code == 201

    done = client.get("/student/diagnostic", headers=auth).json()
    assert sorted(done["completed_probe_ids"]) == sorted(core)
    assert done["is_complete"] is True

    # Now practise. Sixty ordinary sessions, none of them probes — comfortably more
    # than the 50-row page completion used to be derived from.
    for day in range(60):
        assert client.post(
            "/student/sessions",
            headers=auth,
            json=session_body(started_at=f"2026-07-{day % 28 + 1:02d}T12:{day:02d}:00.000Z"),
        ).status_code == 201

    still = client.get("/student/diagnostic", headers=auth).json()
    assert sorted(still["completed_probe_ids"]) == sorted(core), (
        "practising must not un-complete the placement probes"
    )
    assert still["is_complete"] is True


def test_an_engine_failure_does_not_destroy_the_practice_record(client, monkeypatch):
    """The session log is the append-only source of truth; the skill estimates are a
    projection `rebuild` can re-derive from it. Folding both in one transaction
    inverted that — one engine exception took the student's take down with the
    projection, because the request dependency rolls back on the way out, and a
    rebuild could not recover it because the row was never committed."""
    from app.student import service as svc_mod

    auth = register(client, "enginefail")

    def boom(self, *a, **k):
        raise RuntimeError("a new extractor blew up on this take")

    monkeypatch.setattr(svc_mod.StudentModelService, "_apply", boom)

    r = client.post("/student/sessions", headers=auth, json=session_body(minutes=25.0))
    assert r.status_code == 201, r.text

    # The take survived, even though nothing was derived from it.
    sessions = client.get("/student/sessions", headers=auth).json()["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["duration_minutes"] == 25.0


def test_the_behavior_recompute_says_how_long_it_took(client, caplog, monkeypatch):
    """The recompute walks the whole session log on every ingest and nothing bounds
    it — Ken's ruling was to leave that and WATCH it (audit b3#59). So every run logs
    sessions walked and milliseconds, and one over budget is a warning: the signal to
    make it incremental, arriving before the account that needs it does."""
    import logging

    from app.student import service as svc

    auth = register(client)
    with caplog.at_level(logging.INFO, logger="tentacle"):
        assert client.post("/student/sessions", json=session_body(), headers=auth).status_code == 201
    lines = [r for r in caplog.records if "student behavior recompute" in r.getMessage()]
    assert lines, "no timing line — the cliff would arrive unannounced"
    assert lines[-1].levelno == logging.INFO
    assert "sessions=1" in lines[-1].getMessage() and "ms" in lines[-1].getMessage()

    # Over budget → a warning, worded as the instruction it is.
    monkeypatch.setattr(svc, "RECOMPUTE_WARN_MS", 0.0)
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="tentacle"):
        assert client.post("/student/sessions", json=session_body(), headers=auth).status_code == 201
    lines = [r for r in caplog.records if "student behavior recompute" in r.getMessage()]
    assert lines and lines[-1].levelno == logging.WARNING
    assert "make this incremental" in lines[-1].getMessage()
    assert "sessions=2" in lines[-1].getMessage()
