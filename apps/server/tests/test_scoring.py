"""Tests for the score-based scoring engine (adapted from 29ken/main-tentacles).

Covers the octave-invariant cents math, the MusicXML score pipeline, and a full
end-to-end round-trip: synthesize a clean recording from a library score, run it
back through the audio pipeline + scoring, and confirm it grades well.
"""

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from app.scoring import (
    ExpectedNote,
    PitchPoint,
    analyze_audio,
    build_report,
    cents_between,
    detect_onsets,
    effective_abs_cents,
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    get_title,
    parse_score,
)

SCORES = Path(__file__).resolve().parent.parent / "scores"
SR = 22050


def _synth(expected, bpm, sr=SR, cents_errors=None) -> np.ndarray:
    """Render expected notes to a simple harmonic tone signal (for testing)."""
    cents_errors = cents_errors or {}
    spb = 60.0 / bpm
    chunks = []
    for i, n in enumerate(expected):
        ns = int(n.duration_beats * spb * sr)
        if n.is_rest:
            chunks.append(np.zeros(ns, dtype=np.float64))
            continue
        hz = n.target_hz * (2 ** (cents_errors.get(i, 0.0) / 1200.0))
        t = np.arange(ns) / sr
        wave = np.sin(2 * np.pi * hz * t) + 0.3 * np.sin(2 * np.pi * 2 * hz * t)
        env = np.ones(ns)
        fade = int(0.01 * sr)
        if ns > 2 * fade:
            env[:fade] = np.linspace(0, 1, fade)
            env[-fade:] = np.linspace(1, 0, fade)
        chunks.append(wave * env * 0.3)
    return np.concatenate(chunks).astype(np.float32)


def _prepend_count_in(audio, bpm, beats=4, sr=SR):
    """Glue a one-bar metronome count-in onto the front of a take, the way the live
    play-along records it (the mic hears the speaker click before the first note).
    Returns (audio_with_lead, lead_ms)."""
    spb = 60.0 / bpm
    lead = np.zeros(int(beats * spb * sr), dtype=np.float32)
    for b in range(beats):
        c = int(b * spb * sr)
        t = np.arange(int(0.04 * sr)) / sr
        click = (np.sin(2 * np.pi * 2000 * t) * np.exp(-t * 60)).astype(np.float32)
        lead[c:c + len(click)] += 0.6 * click
    return np.concatenate([lead, audio]).astype(np.float32), beats * spb * 1000.0


def test_cents_is_octave_invariant():
    assert abs(cents_between(440.0, 440.0)) < 1e-6
    assert abs(cents_between(466.1638, 440.0) - 100.0) < 1.0  # one semitone up
    # An exact octave folds to 0 — intonation is octave-independent.
    assert abs(cents_between(880.0, 440.0)) < 1e-6
    assert abs(cents_between(220.0, 440.0)) < 1e-6


def test_score_pipeline_parses_twinkle():
    notes = [n for n in parse_score(str(SCORES / "twinkle.musicxml")) if not n.is_rest]
    assert len(notes) == 7
    assert notes[0].pitch_name == "C4"
    assert abs(notes[0].target_hz - 261.626) < 0.1
    assert get_tempo_bpm(str(SCORES / "twinkle.musicxml")) == 120


def test_a_parse_leaves_no_pickle_behind(tmp_path):
    """music21 freezes every parse to a gzipped pickle in its scratch dir and thaws
    it straight back, unless told not to. Every upload is a unique temp path, so
    the pickle is never found again and never deleted: one orphan per request for
    the life of the container, plus a freeze+thaw that costs about as much as the
    parse it was meant to save."""
    from music21 import environment

    scratch = Path(environment.Environment().getRootTempDir())
    before = set(scratch.iterdir())
    fresh = tmp_path / "fresh.musicxml"
    fresh.write_bytes((SCORES / "twinkle.musicxml").read_bytes())
    assert len([n for n in parse_score(str(fresh)) if not n.is_rest]) == 7
    assert set(scratch.iterdir()) - before == set()


@pytest.fixture(scope="module")
def twinkle_clean_wav(tmp_path_factory) -> str:
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    audio = _synth(expected, bpm)
    path = tmp_path_factory.mktemp("audio") / "twinkle_clean.wav"
    sf.write(str(path), audio, SR)
    return str(path)


def test_audio_pipeline_detects_pitch(twinkle_clean_wav):
    points = analyze_audio(twinkle_clean_wav)
    assert len(points) > 30
    assert all(0 < p.detected_hz < 5000 for p in points)


def test_clean_performance_scores_high(twinkle_clean_wav):
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    points = analyze_audio(twinkle_clean_wav)
    onsets = detect_onsets(twinkle_clean_wav)
    report = build_report(expected, bpm, points, onsets)
    # A clean, in-tune synthetic take should score well and be mostly green.
    assert report.pitch_score > 85
    greens = [r for r in report.notes if r.grade == "green"]
    assert len(greens) >= 5


def test_scores_and_analyze_http(twinkle_clean_wav):
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        scores = client.get("/scores").json()["scores"]
        ids = {s["id"] for s in scores}
        assert "twinkle" in ids and "scale" in ids

        with open(twinkle_clean_wav, "rb") as f:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", f, "audio/wav")},
                data={"score_id": "twinkle", "tuning_a": "440"},
            )
        assert resp.status_code == 200, resp.text
        report = resp.json()
        assert 0 <= report["overall_score"] <= 100
        assert report["pitch_score"] > 80
        assert len(report["notes"]) >= 7


def test_write_lead_trimmed_drops_the_front(tmp_path):
    """The lead trimmer removes exactly the requested ms off the front of a take."""
    import os

    from app.scoring import write_lead_trimmed

    # 1 s of silence then 1 s of full-scale tone; drop the first second.
    y = np.concatenate([np.zeros(SR, dtype=np.float32), np.ones(SR, dtype=np.float32)])
    src = tmp_path / "lead.wav"
    sf.write(str(src), y, SR)
    out = write_lead_trimmed(str(src), 1000.0)
    try:
        kept, sr = sf.read(out, dtype="float32")
        assert sr == SR
        assert len(kept) == pytest.approx(SR, abs=2)  # one second remains
        assert float(np.mean(kept)) > 0.9             # ...and it's the tone, not silence
    finally:
        os.remove(out)


def test_count_in_lead_is_skipped_for_live_take(tmp_path):
    """A live "Get full report" take opens with the metronome count-in (the mic
    records before the count-in). lead_ms tells the grader where the music starts.

    Since the alignment became a DTW PITCH-warp, the count-in no longer collapses the
    grade: the clicks are unvoiced, so the score's pitch contour warps straight onto
    the real notes and PITCH stays robust without lead_ms (the old t=0 count-in
    anchoring is gone). lead_ms still earns its keep — the clicks bleed into the ONSET
    timing, so trimming them lifts the rhythm/overall score."""
    from fastapi.testclient import TestClient

    from app import main

    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    with_lead, lead_ms = _prepend_count_in(_synth(expected, bpm), bpm)
    path = tmp_path / "twinkle_countin.wav"
    sf.write(str(path), with_lead, SR)

    def grade(client, extra):
        with open(path, "rb") as f:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", f, "audio/wav")},
                data={"score_id": "twinkle", "tuning_a": "440", "auto_tempo": "true", **extra},
            )
        assert resp.status_code == 200, resp.text
        return resp.json()

    with TestClient(main.app) as client:
        bug = grade(client, {})                            # count-in left in the audio
        fixed = grade(client, {"lead_ms": str(lead_ms)})   # count-in skipped

    assert fixed["pitch_score"] > 85, "skipping the count-in should give a clean score"
    # The DTW warp aligns past the count-in on its own, so pitch survives without lead_ms.
    assert bug["pitch_score"] > 80, "the pitch-warp should align past the count-in"
    # ...but lead_ms still lifts the overall score (the count-in fouls onset timing).
    assert fixed["overall_score"] > bug["overall_score"] + 5


def _click_track(n_beats, bpm, sr=SR):
    """n_beats of bare metronome clicks over silence — the speaker-safe metronome
    bleed the mic keeps hearing after the player stops, before "Stop & analyze"."""
    spb = 60.0 / bpm
    out = np.zeros(int(n_beats * spb * sr), dtype=np.float32)
    for b in range(n_beats):
        c = int(b * spb * sr)
        t = np.arange(int(0.04 * sr)) / sr
        clk = (np.sin(2 * np.pi * 2000 * t) * np.exp(-t * 60)).astype(np.float32)
        out[c:c + len(clk)] += 0.6 * clk
    return out


def test_partial_take_grades_only_the_notes_reached(tmp_path):
    """A "Stop & analyze" take sounds only the first part of the piece, then the
    metronome keeps clicking until the tap. Without graded_notes the server lays the
    whole score grid: the unplayed tail is graded against the click bleed (notes
    annotated that were never played) and counted as missing, tanking the score far
    below the live report. graded_notes makes it grade ONLY the notes reached."""
    from fastapi.testclient import TestClient

    from app import main

    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    real_idx = [i for i, n in enumerate(expected) if not n.is_rest]
    half = len(real_idx) // 2
    cut = real_idx[half]  # first expected index NOT played

    played = _synth(expected[:cut], bpm)              # first half, in tune
    with_lead, lead_ms = _prepend_count_in(played, bpm)
    take = np.concatenate([with_lead, _click_track(4, bpm)]).astype(np.float32)  # + click tail
    path = tmp_path / "partial.wav"
    sf.write(str(path), take, SR)

    def grade(client, extra):
        with open(path, "rb") as f:
            resp = client.post(
                "/analyze",
                files={"audio": ("take.wav", f, "audio/wav")},
                data={"score_id": "twinkle", "tuning_a": "440",
                      "auto_tempo": "true", "lead_ms": str(lead_ms), **extra},
            )
        assert resp.status_code == 200, resp.text
        return resp.json()

    with TestClient(main.app) as client:
        whole = grade(client, {})                              # grades the whole grid
        partial = grade(client, {"graded_notes": str(half)})  # grades only what was played

    # Whole-grid grading still drags the score down with the unplayed tail...
    assert whole["overall_score"] < partial["overall_score"] - 15
    # ...and grading only the reached notes recovers the (in-tune) score.
    assert partial["pitch_score"] > 85
    # ...and the report covers ONLY the notes played — no unplayed tail annotated.
    assert len(partial["notes"]) == half
    assert all(n["grade"] != "missing" for n in partial["notes"])


def test_score_notes_endpoint_returns_timeline():
    """The live play-along timeline endpoint (Phase 4): tempo + ExpectedNote[]."""
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client:
        resp = client.get("/scores/twinkle/notes")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["tempo_bpm"] > 0
        assert len(data["notes"]) >= 7
        first = next(n for n in data["notes"] if not n["is_rest"])
        # Shape the frontend timeline relies on for live, on-device scoring.
        assert {"pitch_name", "target_hz", "beat_start", "duration_beats", "is_rest"} <= first.keys()
        assert first["target_hz"] > 0
        # Meter info the metronome uses to accent each bar's downbeat.
        assert data["beats_per_measure"] == 4.0
        assert data["pickup_beats"] == 0.0

        assert client.get("/scores/does-not-exist/notes").status_code == 404


# --- Meter / metronome downbeats (time signature + pickup) ---

PICKUP_MUSICXML = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN"
 "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1">
    <measure number="0" implicit="yes">
      <attributes><divisions>1</divisions>
        <time><beats>3</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
    <measure number="1">
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>"""


def test_get_meter_simple_four_four():
    # A plain 4/4 piece with no pickup: 4 beats per bar, first downbeat at beat 0.
    assert get_meter(str(SCORES / "twinkle.musicxml")) == (4.0, 0.0)
    assert get_meter(str(SCORES / "double_stops.musicxml")) == (4.0, 0.0)


def test_get_meter_reads_time_signature_and_pickup(tmp_path):
    # 3/4 with a one-beat pickup: bar length 3, first downbeat one beat in.
    path = tmp_path / "pickup.musicxml"
    path.write_text(PICKUP_MUSICXML)
    assert get_meter(str(path)) == (3.0, 1.0)


_TEMPO_XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <direction placement="above"><direction-type><metronome>{mark}</metronome></direction-type></direction>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>
</score-partwise>"""


def test_get_tempo_survives_text_only_metronome_mark(tmp_path):
    # Real-world scores carry marks like "quarter = ca. 60" — music21 parses them
    # to number=None. That must fall back to the default, not crash (the bug that
    # 500'd /library/{...}/notes).
    path = tmp_path / "ca60.musicxml"
    path.write_text(_TEMPO_XML.format(
        mark="<beat-unit>quarter</beat-unit><per-minute>ca. 60</per-minute>"))
    assert get_tempo_bpm(str(path)) == 120.0  # default


def test_get_tempo_converts_beat_unit_to_quarter_bpm(tmp_path):
    # "half = 60" means 120 quarter-note bpm — the unit every beat in the engine
    # uses. Returning the raw 60 would run playback/scoring at half speed.
    path = tmp_path / "half60.musicxml"
    path.write_text(_TEMPO_XML.format(
        mark="<beat-unit>half</beat-unit><per-minute>60</per-minute>"))
    assert get_tempo_bpm(str(path)) == 120.0


# A 4/4 piece with a tempo of 120 at bar 1 and a ritardando-style 60 at bar 3
# (beat 8). One whole note per bar keeps the beat offsets obvious.
_MULTI_TEMPO_XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="3">
      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type></direction>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>"""


def test_get_tempo_map_captures_mid_piece_change(tmp_path):
    # The fix: every metronome mark with its beat offset, so the Listen preview can
    # vary tempo mid-piece instead of dragging the whole thing at the opening speed.
    path = tmp_path / "multi.musicxml"
    path.write_text(_MULTI_TEMPO_XML)
    assert get_tempo_map(str(path)) == [[0.0, 120.0], [8.0, 60.0]]


def test_get_tempo_map_empty_when_single_tempo(tmp_path):
    # A lone opening mark is coalesced to one entry; the client treats <2 as "one
    # tempo throughout" and uses the slider's single value.
    path = tmp_path / "one.musicxml"
    path.write_text(_TEMPO_XML.format(
        mark="<beat-unit>quarter</beat-unit><per-minute>96</per-minute>"))
    assert get_tempo_map(str(path)) == [[0.0, 96.0]]


def test_builtin_minuet_in_g_is_playable():
    # The famous Minuet in G (Petzold, BWV Anh. 114) ships as a built-in piece:
    # a single violin-range melody line, 3/4, opening on the iconic D5.
    path = SCORES / "minuet_g.musicxml"
    assert path.exists()
    assert get_title(str(path)) == "Minuet in G (BWV Anh. 114)"
    assert get_meter(str(path)) == (3.0, 0.0)
    notes = [n for n in parse_score(str(path)) if not n.is_rest]
    assert len(notes) > 100
    assert notes[0].pitch_name == "D5"


def _four_bar_part():
    """A bare 4/4 part of four whole-note bars (C D E F), numbered 1-4."""
    from music21 import meter, note, stream

    part = stream.Part()
    part.append(meter.TimeSignature("4/4"))
    for i, name in enumerate(["C4", "D4", "E4", "F4"], start=1):
        m = stream.Measure(number=i)
        m.append(note.Note(name, quarterLength=4))
        part.append(m)
    return part


def test_repeat_segments_honors_da_capo_al_fine(tmp_path):
    # Regression: a "D.C. al Fine" plays 1-2-3-4 then returns to the top and stops
    # at the Fine (bar 2) — performance order [0,16) then [0,8). music21's
    # expandRepeats() RENUMBERS the returned bars (1,2 come back as 5,6), so the
    # old printed-number mapping dropped them and the piece played straight through,
    # ignoring the repeat. The derivation-origin mapping recovers them.
    from music21 import repeat, stream

    part = _four_bar_part()
    bars = list(part.getElementsByClass(stream.Measure))
    bars[1].append(repeat.Fine())          # Fine on bar 2
    bars[3].append(repeat.DaCapoAlFine())  # D.C. al Fine at the end
    score = stream.Score()
    score.append(part)
    path = tmp_path / "dc_al_fine.musicxml"
    score.write("musicxml", fp=str(path))

    assert get_repeat_segments(str(path)) == [[0.0, 16.0], [0.0, 8.0]]


def test_repeat_segments_handles_a_plain_repeat_barline(tmp_path):
    # |: 1 2 :| 3 4  ->  play 1,2 twice then 3,4: [0,8) replayed, then on to the end.
    from music21 import bar, stream

    part = _four_bar_part()
    bars = list(part.getElementsByClass(stream.Measure))
    bars[0].leftBarline = bar.Repeat(direction="start")
    bars[1].rightBarline = bar.Repeat(direction="end")
    score = stream.Score()
    score.append(part)
    path = tmp_path / "plain_repeat.musicxml"
    score.write("musicxml", fp=str(path))

    # First pass 1-2 (coalesced into the run that continues to the end on the second
    # pass), then the replayed 1-2: [0,8) then [0,16).
    assert get_repeat_segments(str(path)) == [[0.0, 8.0], [0.0, 16.0]]


def test_repeat_segments_empty_when_no_repeats(tmp_path):
    from music21 import stream

    score = stream.Score()
    score.append(_four_bar_part())
    path = tmp_path / "no_repeats.musicxml"
    score.write("musicxml", fp=str(path))

    assert get_repeat_segments(str(path)) == []


def test_repeat_segments_ignores_a_plain_double_barline(tmp_path):
    # A plain section double bar (||) is not a repeat: play straight through. Guards
    # the report that a double bar was being mistaken for a repeat and replayed.
    from music21 import bar, stream

    part = _four_bar_part()
    bars = list(part.getElementsByClass(stream.Measure))
    bars[1].rightBarline = bar.Barline("double")  # section divider after bar 2
    bars[3].rightBarline = bar.Barline("final")   # end of piece
    score = stream.Score()
    score.append(part)
    path = tmp_path / "double_bar.musicxml"
    score.write("musicxml", fp=str(path))

    assert get_repeat_segments(str(path)) == []


def test_lone_backward_repeats_repeat_each_section_not_the_whole_top(tmp_path):
    # A B :| folk layout: section A = bars 1-2, section B = bars 3-4, each strain
    # ending with a bare backward repeat and no forward (|:) sign. It must sound as
    # A A B B. music21's expandRepeats() sends an unbalanced :| back to the very TOP
    # of the piece (so the second :| replayed A+B), which we correct by anchoring it
    # to the section start.
    from music21 import bar, stream

    part = _four_bar_part()
    bars = list(part.getElementsByClass(stream.Measure))
    bars[1].rightBarline = bar.Repeat(direction="end")  # end of A (beat 8)
    bars[3].rightBarline = bar.Repeat(direction="end")  # end of B (beat 16)
    score = stream.Score()
    score.append(part)
    path = tmp_path / "aabb_lone.musicxml"
    score.write("musicxml", fp=str(path))

    # A | A B | B on the performance clock: the played notes are 1,2,1,2,3,4,3,4
    # (32 beats), i.e. each section doubled rather than the whole top replayed.
    segments = get_repeat_segments(str(path))
    assert segments == [[0.0, 8.0], [0.0, 16.0], [8.0, 16.0]]
    assert sum(end - start for start, end in segments) == 32.0


def test_lone_backward_repeat_after_double_bar_repeats_only_its_section(tmp_path):
    # A || B :| — section B (after a plain double bar) ends with a lone backward
    # repeat. Only B repeats; the piece is NOT replayed from the top.
    from music21 import bar, stream

    part = _four_bar_part()
    bars = list(part.getElementsByClass(stream.Measure))
    bars[1].rightBarline = bar.Barline("double")        # A || (section divider)
    bars[3].rightBarline = bar.Repeat(direction="end")  # B :| (beat 16)
    score = stream.Score()
    score.append(part)
    path = tmp_path / "section_repeat.musicxml"
    score.write("musicxml", fp=str(path))

    # Straight through (0-16), then B replayed from the divider (beat 8), not 0.
    assert get_repeat_segments(str(path)) == [[0.0, 16.0], [8.0, 16.0]]


def test_builtin_minuet_in_g_repeats_both_sections():
    # |: A :| |: B :| — the two repeated sections sound as A A B B; the spans sum to
    # the doubled length (96 written beats -> 192 played).
    segments = get_repeat_segments(str(SCORES / "minuet_g.musicxml"))
    assert segments  # not played straight through
    assert sum(end - start for start, end in segments) == 192.0


def _anacrusis_repeat_xml(final_beats: int) -> str:
    """A 4/4 tune opening on a 1-beat anacrusis (measure 0), then two full bars and a
    final bar of ``final_beats`` quarter notes, the whole thing wrapped in a repeat
    (lone backward barline). final_beats=4 is a FULL final bar; 3 makes pickup+final
    add up to one bar straddling the repeat."""
    note = lambda s, o: (
        f'<note><pitch><step>{s}</step><octave>{o}</octave></pitch>'
        f'<duration>1</duration><type>quarter</type></note>'
    )
    tail = "".join(note("B", 5) for _ in range(final_beats))
    return f"""<?xml version="1.0"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1">
    <measure number="0" implicit="yes">
      <attributes><divisions>1</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef></attributes>
      {note("G", 4)}
    </measure>
    <measure number="1">{note("A", 4)}{note("B", 4)}{note("C", 5)}{note("D", 5)}</measure>
    <measure number="2">{note("E", 5)}{note("F", 5)}{note("G", 5)}{note("A", 5)}</measure>
    <measure number="3">{tail}
      <barline location="right"><repeat direction="backward"/></barline>
    </measure>
  </part>
</score-partwise>"""


def test_repeat_does_not_replay_anacrusis_when_final_bar_is_full(tmp_path):
    # A piece that opens on a 1-beat upbeat, then three FULL 4/4 bars, repeated.
    # music21 sends the repeat to the physical top (offset 0 = the pickup), so it used
    # to replay the pickup and wedge a 5th beat into the seam bar — the "auftakt makes
    # the repeat play an extra beat" report. The last bar being full means the pickup
    # must NOT sound again: the second pass starts on the first downbeat (beat 1).
    path = tmp_path / "anacrusis_full.musicxml"
    path.write_text(_anacrusis_repeat_xml(final_beats=4))
    assert get_meter(str(path)) == (4.0, 1.0)
    assert get_repeat_segments(str(path)) == [[0.0, 13.0], [1.0, 13.0]]


def test_repeat_replays_anacrusis_when_final_bar_completes_it(tmp_path):
    # The correctly-engraved counterpart: the final bar is SHORTENED to 3 beats so it
    # plus the 1-beat pickup make one bar spanning the repeat. Here the pickup DOES
    # belong to the repeat and must sound again — both passes start at the top (beat 0).
    path = tmp_path / "anacrusis_partial.musicxml"
    path.write_text(_anacrusis_repeat_xml(final_beats=3))
    assert get_meter(str(path)) == (4.0, 1.0)
    assert get_repeat_segments(str(path)) == [[0.0, 12.0], [0.0, 12.0]]


def test_get_title_prefers_embedded_but_ignores_placeholder():
    # double_stops carries a real embedded title; the generated scale does not
    # (music21 stamps a placeholder we treat as "no title").
    assert get_title(str(SCORES / "double_stops.musicxml")) == "Double Stops"
    assert get_title(str(SCORES / "scale.musicxml")) is None


# --- expressive intonation (from 29ken/main-tentacles) ---


def test_effective_cents_strict_equals_abs():
    # Strict mode never forgives anything — sharp or flat counts at face value.
    assert effective_abs_cents(12.0, 880.0, expressive=False) == 12.0
    assert effective_abs_cents(-12.0, 880.0, expressive=False) == 12.0


def test_effective_cents_expressive_forgives_sharp_not_flat():
    # A sharp note up high gets the full register-scaled allowance subtracted...
    assert effective_abs_cents(20.0, 880.0, expressive=True) == pytest.approx(5.0)
    # ...but flatness is never given slack, even in expressive mode.
    assert effective_abs_cents(-20.0, 880.0, expressive=True) == 20.0


def test_effective_cents_scales_with_register():
    # The higher the note, the more sharpness is forgiven (low G4 < high A5).
    low = effective_abs_cents(20.0, 392.0, expressive=True)   # G4: 5-cent bonus
    high = effective_abs_cents(20.0, 880.0, expressive=True)  # A5: 15-cent bonus
    assert high < low
    assert low == pytest.approx(15.0)   # 20 - 5
    assert high == pytest.approx(5.0)   # 20 - 15


def test_note_confidence_is_frame_pitch_agreement():
    from app.scoring.scoring import note_confidence

    # A cleanly tracked note: every frame at the reading → full confidence. Crucially
    # NOT loudness-based, so a quiet-but-steady note still reads ~1.0 (the old proxy
    # would have dragged it down toward ~0.5).
    steady = [PitchPoint(timestamp_ms=t, detected_hz=440.0, confidence=0.3)
              for t in range(0, 1000, 100)]
    assert note_confidence(steady, 440.0) == 1.0

    # 3 of 10 frames slip an octave: a RAW (non-folded) cents distance must count
    # those as disagreement (1200¢), so confidence drops to 0.7 — if cents_between's
    # octave folding leaked in here, the slips would fold to 0¢ and hide the problem.
    slipped = [PitchPoint(timestamp_ms=t, detected_hz=440.0, confidence=0.9)
               for t in range(0, 700, 100)]
    slipped += [PitchPoint(timestamp_ms=t, detected_hz=880.0, confidence=0.9)
                for t in range(700, 1000, 100)]
    assert note_confidence(slipped, 440.0) == 0.7

    # No frames → 0 (an undetected note never reaches here, but be defensive).
    assert note_confidence([], 440.0) == 0.0


def _flat_points(target_hz, cents, n=7):
    """Pitch points all `cents` off `target_hz`, spread across a 1000ms window."""
    hz = target_hz * (2 ** (cents / 1200.0))
    return [PitchPoint(timestamp_ms=t, detected_hz=hz, confidence=1.0)
            for t in range(200, 850, 100)][:n]


def test_expressive_mode_flips_a_sharp_high_note_to_green():
    # A5 played +20 cents sharp: strict -> yellow, expressive -> green; true cents
    # reported unchanged either way.
    note = ExpectedNote(index=0, pitch_name="A5", target_hz=880.0,
                        beat_start=0.0, duration_beats=1.0)
    points = _flat_points(880.0, 20.0)

    strict = build_report([note], bpm=60.0, points=points, expressive=False)
    loose = build_report([note], bpm=60.0, points=points, expressive=True)

    assert strict.notes[0].grade == "yellow"
    assert loose.notes[0].grade == "green"
    assert loose.pitch_score > strict.pitch_score
    # Reported cents is the true value in both modes.
    assert strict.notes[0].cents_off == pytest.approx(20.0, abs=0.6)
    assert loose.notes[0].cents_off == pytest.approx(20.0, abs=0.6)


def test_looser_pitch_tolerance_bands():
    # The bands are deliberately a little looser than studio-strict (green ≤15¢,
    # yellow ≤35¢), so notes that the old 10/25 thresholds would have dinged now
    # pass. Strict (non-expressive) mode, mid register, so only the threshold moves.
    def grade_at(cents: float) -> str:
        note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                            beat_start=0.0, duration_beats=1.0)
        report = build_report([note], bpm=60.0, points=_flat_points(440.0, cents),
                              expressive=False)
        return report.notes[0].grade

    assert grade_at(14.0) == "green"    # was yellow under the old 10¢ green band
    assert grade_at(30.0) == "yellow"   # was red under the old 25¢ yellow band
    assert grade_at(45.0) == "red"      # still clearly out of tune


def test_octave_error_flagged_but_grade_stays_green():
    # A4 played a clean octave off: the grade stays green (the pitch is octave-folded
    # before grading), but octave_off surfaces the wrong-octave miss for the learner.
    note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                        beat_start=0.0, duration_beats=1.0)
    up = build_report([note], bpm=60.0, points=_flat_points(440.0, 1200.0))   # +1 octave
    assert up.notes[0].grade == "green"
    assert up.notes[0].octave_off == 1
    down = build_report([note], bpm=60.0, points=_flat_points(440.0, -1200.0))  # -1 octave
    assert down.notes[0].grade == "green"
    assert down.notes[0].octave_off == -1
    # A slightly out-of-tune octave still flags (an octave high AND 50¢ sharp).
    off = build_report([note], bpm=60.0, points=_flat_points(440.0, 1250.0))
    assert off.notes[0].octave_off == 1


def test_octave_off_note_keeps_its_detector_confidence():
    # Confidence answers "did the detector track ONE pitch", not "was it the right
    # one". The frames are raw, so scoring their agreement against the octave-SNAPPED
    # reading put every frame 1200c away and read ~0 — least confident on the note the
    # detector was most consistent about, and the one the report most wants to explain.
    note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                        beat_start=0.0, duration_beats=1.0)
    clean = build_report([note], bpm=60.0, points=_flat_points(440.0, 0.0))
    off = build_report([note], bpm=60.0, points=_flat_points(440.0, 1200.0))
    assert off.notes[0].octave_off == 1
    assert off.notes[0].confidence == clean.notes[0].confidence == 1.0


def test_octave_flag_ignores_in_octave_and_non_octave_errors():
    note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                        beat_start=0.0, duration_beats=1.0)

    def octave_off(cents):
        return build_report([note], bpm=60.0,
                            points=_flat_points(440.0, cents)).notes[0].octave_off

    assert octave_off(0.0) == 0      # in tune
    assert octave_off(400.0) == 0    # a major third sharp — wrong note, same octave
    assert octave_off(700.0) == 0    # a fifth — not an octave error
    assert octave_off(900.0) == 0    # a major sixth — near an octave, but a different note


def test_octave_flag_suppressed_when_frames_scatter():
    # Frames jumping between octaves (a detector slip, not a stable wrong-octave note):
    # self-agreement is low, so we must NOT cry "wrong octave".
    note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                        beat_start=0.0, duration_beats=1.0)
    pts = [PitchPoint(timestamp_ms=t, detected_hz=hz, confidence=1.0)
           for t, hz in zip(range(200, 900, 100), [880, 440, 880, 440, 880, 440, 880])]
    assert build_report([note], bpm=60.0, points=pts).notes[0].octave_off == 0


def test_per_level_bands_thread_through_build_report():
    from app.scoring.scoring import DEFAULT_BANDS, bands_for_level
    # A 10¢ note: green under the default/beginner bands, yellow once advanced (green ≤6¢).
    note = ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                        beat_start=0.0, duration_beats=1.0)
    pts = _flat_points(440.0, 10.0)
    assert build_report([note], bpm=60.0, points=pts).notes[0].grade == "green"  # default 15/35
    assert build_report([note], bpm=60.0, points=pts,
                        bands=bands_for_level("advanced")).notes[0].grade == "yellow"
    assert bands_for_level(None) == DEFAULT_BANDS
    assert bands_for_level("Advanced") == (6.0, 18.0)   # case-insensitive
    assert bands_for_level("beginner") == (20.0, 40.0)


def test_expressive_does_not_rescue_a_flat_note():
    # Same magnitude, but flat: expressive must NOT help.
    note = ExpectedNote(index=0, pitch_name="A5", target_hz=880.0,
                        beat_start=0.0, duration_beats=1.0)
    points = _flat_points(880.0, -20.0)
    loose = build_report([note], bpm=60.0, points=points, expressive=True)
    assert loose.notes[0].grade == "yellow"  # unchanged from strict


def test_analyze_http_accepts_expressive_flag(twinkle_clean_wav):
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as client, open(twinkle_clean_wav, "rb") as f:
        resp = client.post(
            "/analyze",
            files={"audio": ("take.wav", f, "audio/wav")},
            data={"score_id": "twinkle", "tuning_a": "440", "expressive": "true"},
        )
    assert resp.status_code == 200, resp.text
    assert 0 <= resp.json()["pitch_score"] <= 100


def test_out_of_tune_note_is_penalized(twinkle_clean_wav, tmp_path):
    bpm = get_tempo_bpm(str(SCORES / "twinkle.musicxml"))
    expected = parse_score(str(SCORES / "twinkle.musicxml"))
    # Push note index 2 sharp by 40 cents -> should grade red.
    audio = _synth(expected, bpm, cents_errors={2: 40.0})
    path = tmp_path / "twinkle_sharp.wav"
    sf.write(str(path), audio, SR)
    report = build_report(expected, bpm, analyze_audio(str(path)), detect_onsets(str(path)))
    note2 = next(r for r in report.notes if r.index == 2)
    assert note2.grade in ("red", "yellow")
    assert note2.cents_off is not None and note2.cents_off > 20


# --- Double stops / chords (score-informed multi-pitch, from 29ken/main-tentacles) ---

from app.scoring import ChordAnalyzer  # noqa: E402


def _synth_dyad(hz_pairs, dur_s=1.0, sr=44100, cents=None) -> np.ndarray:
    """Render a sequence of two-note double stops to a harmonic signal."""
    cents = cents or {}
    chunks = []
    for i, (lo, hi) in enumerate(hz_pairs):
        clo = lo * 2 ** (cents.get((i, 0), 0.0) / 1200.0)
        chi = hi * 2 ** (cents.get((i, 1), 0.0) / 1200.0)
        t = np.arange(int(dur_s * sr)) / sr
        sig = np.zeros_like(t)
        for f in (clo, chi):
            sig += sum((1.0 / h) * np.sin(2 * np.pi * f * h * t) for h in range(1, 5))
        chunks.append((0.25 * sig).astype(np.float64))
    return np.concatenate(chunks).astype(np.float32)


def test_parse_score_reads_double_stops():
    notes = parse_score(str(SCORES / "double_stops.musicxml"))
    chords = [n for n in notes if n.is_chord]
    assert len(chords) == 8
    assert chords[0].chord_names == ["G3", "D4"]
    assert chords[0].is_chord and len(chords[0].chord_hzs) == 2


_ARTICULATION_XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>
      <notations><articulations><staccato/></articulations></notations></note>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>
      <notations><slur number="1" type="start"/></notations></note>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>
      <notations><slur number="1" type="stop"/></notations></note>
    <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
  </measure></part>
</score-partwise>"""


def test_parse_score_reads_articulation_markings(tmp_path):
    # The listen preview shapes note length/attack from these: a staccato note, the
    # two notes under a slur (legato), and a plain note (no marking → "").
    path = tmp_path / "artic.musicxml"
    path.write_text(_ARTICULATION_XML)
    notes = [n for n in parse_score(str(path)) if not n.is_rest]
    assert [n.articulation for n in notes] == ["staccato", "legato", "legato", ""]


# A half note tied to a half note across the barline, then a final half. A tie joins
# two SAME-pitch notes into one sustained sound, so the tied C4 pair must come back as
# ONE 4-beat C4 — not two 2-beat C4s that the melody player would re-attack (sound twice).
_TIE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type>
        <tie type="start"/><notations><tied type="start"/></notations></note>
    </measure>
    <measure number="2">
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type>
        <tie type="stop"/><notations><tied type="stop"/></notations></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
  </part>
</score-partwise>"""


def test_parse_score_consolidates_ties_into_one_sustained_note(tmp_path):
    # A tie must sustain, not re-attack: the tied C4 pair (beats 2-4 of bar 1 + beats
    # 1-2 of bar 2) collapses to a single 4-beat C4 so the Listen preview holds it
    # instead of bowing it twice. The leading half note and the trailing D4 stand alone.
    path = tmp_path / "tie.musicxml"
    path.write_text(_TIE_XML)
    notes = [n for n in parse_score(str(path)) if not n.is_rest]
    assert [n.pitch_name for n in notes] == ["C4", "C4", "D4"]
    assert [n.beat_start for n in notes] == [0.0, 2.0, 6.0]
    assert [n.duration_beats for n in notes] == [2.0, 4.0, 2.0]


_TWO_PART_XML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>{first}</part-name></score-part>
    <score-part id="P2"><part-name>{second}</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
  </part>
</score-partwise>"""


def test_parse_score_grades_the_soloist_not_a_flatten_of_all_parts(tmp_path):
    # Violin + piano must yield ONLY the violin line — flattening every part
    # would interleave accompaniment notes into the expected stream and grade
    # the player against music they were never meant to play. The soloist is
    # found by name even when the accompaniment part comes first.
    path = tmp_path / "duo.musicxml"
    path.write_text(_TWO_PART_XML.format(first="Piano", second="Violin"))
    notes = [n for n in parse_score(str(path)) if not n.is_rest]
    assert [n.pitch_name for n in notes] == ["A4", "B4"]
    assert [n.beat_start for n in notes] == [0.0, 2.0]
    assert all(n.measure == 1 for n in notes)


def test_parse_score_multi_part_without_solo_hint_takes_the_first_part(tmp_path):
    # No recognizable soloist name: grade the first part with notes rather than
    # a flatten of everything.
    path = tmp_path / "duo_unnamed.musicxml"
    path.write_text(_TWO_PART_XML.format(first="Upper", second="Lower"))
    notes = [n for n in parse_score(str(path)) if not n.is_rest]
    assert [n.pitch_name for n in notes] == ["C3", "E3", "G3", "C4"]


def test_chord_analyzer_measures_both_pitches_in_tune(tmp_path):
    path = tmp_path / "dyad.wav"
    sf.write(str(path), _synth_dyad([(196.0, 293.66)]), 44100)
    got = ChordAnalyzer(str(path)).measure(50, 950, [196.0, 293.66])
    assert all(g is not None for g in got)
    for target, g in zip([196.0, 293.66], got):
        assert abs(cents_between(g, target)) < 15  # both within ~15 cents


def test_chord_analyzer_catches_an_out_of_tune_upper_note(tmp_path):
    path = tmp_path / "sharp.wav"
    # Upper note (A4) played +35 cents sharp; lower (D4) in tune.
    sf.write(str(path), _synth_dyad([(293.66, 440.0)], cents={(0, 1): 35.0}), 44100)
    lo, hi = ChordAnalyzer(str(path)).measure(50, 950, [293.66, 440.0])
    assert abs(cents_between(lo, 293.66)) < 15
    assert cents_between(hi, 440.0) > 20  # detected as sharp


def test_build_report_grades_a_chord_with_per_pitch_breakdown(tmp_path):
    path = tmp_path / "chord.wav"
    sf.write(str(path), _synth_dyad([(293.66, 440.0)], cents={(0, 1): 40.0}), 44100)
    chord = ExpectedNote(
        index=0, pitch_name="D4", target_hz=293.66, beat_start=0.0, duration_beats=1.0,
        chord_names=["D4", "A4"], chord_hzs=[293.66, 440.0],
    )
    report = build_report(
        [chord], bpm=60, points=[], onsets=[], chord_analyzer=ChordAnalyzer(str(path))
    )
    r = report.notes[0]
    assert len(r.chord_notes) == 2
    assert r.pitch_name == "D4 + A4"
    grades = {p.pitch_name: p.grade for p in r.chord_notes}
    assert grades["D4"] == "green"          # in tune
    assert grades["A4"] in ("yellow", "red")  # +40 cents
    assert r.grade == grades["A4"]          # parent = weakest pitch


def test_skipped_note_with_ringing_neighbour_reads_missing():
    """A skipped note's window often still contains a few voiced frames — the
    previous note's ring-out and/or the next note's early entry (worst when the
    neighbour has the SAME pitch: the median then grades as a clean hit).
    Observed on a real recording (val_notes_skip, 2026-07-13): 540 ms of true
    silence still graded green. With no matched onset (timing None) and less
    than half the window voiced, the note must read "missing"; a slurred note
    (no onset but fully voiced) and an onset-anchored staccato note must not."""
    from app.scoring.scoring import score_note

    def pts(spans):  # [(start_ms, end_ms)] -> 10 ms-grid A4 frames
        return [PitchPoint(t, 440.0, 0.9)
                for a, b in spans for t in range(int(a), int(b), 10)]

    note = ExpectedNote(index=1, pitch_name="A4", target_hz=440.0,
                        beat_start=1.0, duration_beats=1.0)

    # Skipped: window 750..1500 voiced only by the previous note's ring-out
    # (to 1000 ms) and an early next entry (from 1400 ms) -> ~25% coverage,
    # and no onset anchored the window.
    ghost = pts([(0, 1000), (1400, 2300)])
    res = score_note(note, (750.0, 1500.0, None), ghost)
    assert res.grade == "missing"

    # Slurred: no onset matched either, but the window is fully voiced -> graded.
    res = score_note(note, (750.0, 1500.0, None), pts([(0, 2300)]))
    assert res.grade != "missing" and res.cents_off is not None

    # Staccato: sparse voicing but an onset anchored the window -> graded.
    res = score_note(note, (750.0, 1500.0, 5.0), pts([(750, 1000), (1500, 1750)]))
    assert res.grade != "missing"


def test_align_notes_never_assigns_one_onset_to_two_notes():
    """The bug: min()-over-all-onsets per note never consumed an onset, so two
    neighbouring notes both nearest the same detected onset both grabbed it. Here
    two eighth notes straddle a single onset between them — exactly one may claim
    it; the other is unmeasurable (None), not a duplicate."""
    from app.scoring.scoring import align_notes, beats_to_ms

    bpm = 120.0  # 1 beat = 500 ms; eighth note = 250 ms, tol = 150 ms
    eighths = [
        ExpectedNote(index=0, pitch_name="A4", target_hz=440.0, beat_start=1.0, duration_beats=0.5),
        ExpectedNote(index=1, pitch_name="A4", target_hz=440.0, beat_start=1.5, duration_beats=0.5),
    ]
    onsets = [625.0]  # midway between exp 500 and exp 750 — within tol of BOTH

    windows = align_notes(eighths, bpm, onsets)
    used = [
        round(beats_to_ms(n.beat_start, bpm) + t, 3)
        for (_s, _e, t), n in zip(windows, eighths)
        if t is not None
    ]
    assert used == [625.0], f"the single onset must anchor exactly one note, got {used}"


def test_align_notes_is_monotone():
    """Anchors and window starts never move backwards, even with an out-of-order
    spurious onset in the input."""
    from app.scoring.scoring import align_notes, beats_to_ms

    bpm = 120.0
    quarters = [
        ExpectedNote(index=i, pitch_name="A4", target_hz=440.0,
                     beat_start=float(i), duration_beats=1.0)
        for i in range(4)
    ]
    # Deliberately unsorted, with a late spurious onset placed early in the list.
    onsets = [beats_to_ms(3, bpm) + 7, beats_to_ms(0, bpm) + 5,
              beats_to_ms(1, bpm) - 8, beats_to_ms(2, bpm) - 3]

    windows = align_notes(quarters, bpm, onsets)
    starts = [w[0] for w in windows]
    assert starts == sorted(starts), starts       # non-decreasing
    for s, e, _ in windows:
        assert e >= s                              # forward, never zero-width
    used = [round(beats_to_ms(n.beat_start, bpm) + t, 3)
            for (_s, _e, t), n in zip(windows, quarters) if t is not None]
    assert len(used) == len(set(used)), f"double-assigned onset: {used}"


def _steady_then_rushing(bpm=80.0, n=16, rush_from=8, short_by=40.0):
    """A scale played in time, then rushing: from ``rush_from`` on, every note comes
    ``short_by`` ms earlier than the one before. Returns (notes, true_starts)."""
    from app.scoring.scoring import beats_to_ms

    notes = [
        ExpectedNote(index=i, pitch_name=f"N{i}", target_hz=220.0 * (2 ** (i / 12.0)),
                     beat_start=float(i), duration_beats=1.0)
        for i in range(n)
    ]
    spb = beats_to_ms(1.0, bpm)
    starts, t = [], 0.0
    for i in range(n):
        starts.append(t)
        t += spb - (short_by if i + 1 >= rush_from else 0.0)
    return notes, starts


def test_warp_anchors_read_a_rushing_take_as_rushing_not_dragging():
    """The bug this guards: timing came from the onset NEAREST each note's grid
    position. Once a player drifts, the grid stops describing the audio — it sits
    ever further behind a rushing player — and the detector's spurious mid-note
    onsets (bow changes, string crossings) land closer to it than the real attack
    does. Each rushed note was then handed an onset from later inside its own sound,
    so it read as ON TIME or LATE: a deliberately rushed passage came back painted
    as dragging, with a near-perfect rhythm score.

    Here every note carries a spurious second onset a third of a beat after its
    attack, exactly as a bow change does. Every rushed note must still read early,
    and the lag must accumulate rather than reset."""
    from app.scoring.scoring import _warp_anchors, beats_to_ms

    bpm, rush_from = 80.0, 8
    notes, starts = _steady_then_rushing(bpm=bpm, rush_from=rush_from)
    spb = beats_to_ms(1.0, bpm)
    onsets = sorted(list(starts) + [s + spb / 3.0 for s in starts])

    anchored = dict(_warp_anchors(notes, starts, onsets, spb))
    assert len(anchored) == len(notes), "every attack should have been found"
    for i, s in enumerate(starts):
        assert abs(anchored[i] - s) < 1.0, f"note {i} anchored to a bow change, not its attack"

    grid = [beats_to_ms(n.beat_start, bpm) for n in notes]
    timings = [anchored[i] - grid[i] for i in range(len(notes))]
    assert all(abs(t) < 1.0 for t in timings[:rush_from]), timings[:rush_from]
    assert all(t < -1.0 for t in timings[rush_from:]), timings[rush_from:]
    assert timings[-1] < timings[rush_from], "the lag should accumulate, not reset"


def test_warp_anchors_ignore_a_bow_change_and_leave_a_missed_attack_unmeasured():
    """First onset in the window, not nearest — and no onset at all beats a
    neighbour's re-attack: a note whose entry was never detected must stay
    unmeasured rather than borrow the sound before it."""
    from app.scoring.scoring import _warp_anchors, beats_to_ms

    bpm = 80.0
    spb = beats_to_ms(1.0, bpm)
    notes = [
        ExpectedNote(index=i, pitch_name=f"N{i}", target_hz=220.0 * (2 ** (i / 12.0)),
                     beat_start=float(i), duration_beats=1.0)
        for i in range(3)
    ]
    starts = [0.0, spb, 2 * spb]
    # Note 1's attack is missing; note 0 carries a bow change late in its own sound.
    onsets = [0.0, 0.7 * spb, 2 * spb]
    anchored = dict(_warp_anchors(notes, starts, onsets, spb))
    assert abs(anchored[0]) < 1.0                 # its attack, not the bow change
    assert 1 not in anchored                      # undetected entry: no verdict
    assert abs(anchored[2] - 2 * spb) < 1.0


def test_tempo_fit_holds_the_pulse_a_take_kept_before_it_rushed():
    """The tempo a rushed take is graded against must be the one the player actually
    held, not the average of steady and rushed — at the average, every note of the
    steady opening reads as dragging."""
    from app.scoring.scoring import _fit_tempo_to_starts

    notes, starts = _steady_then_rushing(bpm=80.0, n=29, rush_from=18, short_by=37.0)
    assert _fit_tempo_to_starts(notes, starts, 80.0, 0.5, 2.0) == pytest.approx(80.0, abs=0.7)


def test_tempo_fit_settles_mid_take_when_the_tempo_ramps_throughout():
    """With no steady section to find, the answer is the best single tempo through
    the take — not the closing one. The onset search aliases here (a too-fast grid
    still finds some onset near every position once the onsets bunch up), which is
    why the entry fit exists."""
    from app.scoring.scoring import _fit_tempo_to_starts, beats_to_ms

    n, bpm = 24, 96.0
    notes = [
        ExpectedNote(index=i, pitch_name=f"N{i}", target_hz=220.0 * (2 ** (i / 12.0)),
                     beat_start=float(i), duration_beats=1.0)
        for i in range(n)
    ]
    spb = beats_to_ms(1.0, bpm)
    starts, t = [], 0.0
    for i in range(n):                     # accelerate smoothly to 20% fast
        starts.append(t)
        t += spb * (1.0 - 0.2 * i / (n - 1))
    fitted = _fit_tempo_to_starts(notes, starts, bpm, 0.5, 2.0)
    mean_bpm = 60000.0 / ((starts[-1] - starts[0]) / (n - 1))
    assert fitted == pytest.approx(mean_bpm, rel=0.05), (fitted, mean_bpm)


def test_grade_bpm_measures_against_the_click_not_the_players_own_tempo():
    """A live take is clocked by the app's metronome, and the on-device score grades
    every onset against exactly that click. Give the deep report the same grid and it
    agrees; leave it out (a plain upload, no click) and the fitted tempo grades, so a
    recording made at whatever tempo suited is not punished for a marking nobody heard.

    Here the player holds a steady tempo 20% faster than the click. Against their own
    tempo that is flawless; against the click every note is progressively early — which
    is what the player was actually asked to do."""
    from app.scoring.scoring import align_notes, beats_to_ms

    click_bpm, played_bpm, n = 80.0, 96.0, 12
    notes = [
        ExpectedNote(index=i, pitch_name=f"N{i}", target_hz=220.0 * (2 ** (i / 12.0)),
                     beat_start=float(i), duration_beats=1.0)
        for i in range(n)
    ]
    onsets = [i * beats_to_ms(1.0, played_bpm) for i in range(n)]

    plain = align_notes(notes, played_bpm, onsets)
    clicked = align_notes(notes, played_bpm, onsets, grade_bpm=click_bpm)

    own = [w[2] for w in plain]
    assert all(t is not None and abs(t) < 1.0 for t in own), own

    vs_click = [w[2] for w in clicked]
    assert vs_click[0] == pytest.approx(0.0, abs=1.0)
    assert all(t is not None and t < 0 for t in vs_click[1:]), vs_click
    assert vs_click[-1] < vs_click[1], "being early must accumulate against a fixed click"
    # The click only moves the verdict, never which sound was measured.
    assert [w[:2] for w in plain] == [w[:2] for w in clicked]


def test_report_analysis_names_which_way_the_take_leant():
    """Rhythm 70/100 leaves the player to work out what to change; rushing and dragging
    want opposite corrections. The cue must name the direction and point at the click."""
    from app.scoring.analysis import TIMING_LEAN_MS, _recommendations
    from app.scoring.contract import PerformanceReport, ReportAnalysis

    def cue(lean):
        rep = PerformanceReport(overall_score=70.0, pitch_score=90.0, rhythm_score=60.0)
        a = ReportAnalysis(timing_tendency_ms=lean)
        return " ".join(r for r in _recommendations(rep, a) if "beat" in r or "Rhythm" in r)

    early = cue(-3 * TIMING_LEAN_MS)
    assert "ahead of the beat" in early and "metronome" in early
    late = cue(3 * TIMING_LEAN_MS)
    assert "behind the beat" in late and "metronome" in late
    scattered = cue(0.0)
    assert "either side of the beat" in scattered


def test_align_notes_rest_does_not_swallow_the_next_note_onset():
    from app.scoring.scoring import align_notes, beats_to_ms

    bpm = 120.0
    notes = [
        ExpectedNote(index=0, pitch_name="rest", target_hz=0.0, beat_start=0.0,
                     duration_beats=1.0, is_rest=True),
        ExpectedNote(index=1, pitch_name="A4", target_hz=440.0, beat_start=1.0,
                     duration_beats=1.0),
    ]
    # One real onset, at the second (played) note. The rest must not consume it.
    onsets = [beats_to_ms(1.0, bpm) + 4]
    windows = align_notes(notes, bpm, onsets)
    assert windows[0][2] is None            # rest: not measurable
    assert windows[1][2] is not None        # played note anchored to the onset
    assert abs(windows[1][2] - 4) < 1e-6


# --- DTW tempo-warp alignment: parity on steady, recovery on rubato ---------
# Grading-parity eval (stands in for the real-recording corpus, which is absent in
# CI): a distinct-pitch scale rendered STEADY and as a strong RITARDANDO, graded
# through the shipped pipeline with the new DTW pitch-warp vs the old single-tempo
# grid fit. The warp must not regress the steady take and must recover the rubato
# one, where a single global grid drifts a whole note off and grades wrong pitches.

_SCALE = ["G4", "A4", "B4", "C5", "D5", "E5", "F#5", "G5"] * 2  # 16 notes, all voiced


def _scale_hz(name: str) -> float:
    semis = {"C": -9, "D": -7, "E": -5, "F": -4, "G": -2, "A": 0, "B": 2}
    i, semi = 1, semis[name[0]]
    while i < len(name) and name[i] in "#b":
        semi += 1 if name[i] == "#" else -1
        i += 1
    return 440.0 * 2 ** ((semi + (int(name[i:]) - 4) * 12) / 12)


def _synth_varispeed(names, durs_s, sr=SR):
    """Render distinct pitches with EXPLICIT per-note real durations (seconds), so the
    audio timing is decoupled from any single tempo — i.e. a rit./accel. take."""
    chunks = []
    for nm, d in zip(names, durs_s):
        ns = int(d * sr)
        t = np.arange(ns) / sr
        hz = _scale_hz(nm)
        wave = (np.sin(2 * np.pi * hz * t) + 0.3 * np.sin(2 * np.pi * 2 * hz * t)
                + 0.15 * np.sin(2 * np.pi * 3 * hz * t))
        env = np.ones(ns)
        f = int(0.012 * sr)
        if ns > 2 * f:
            env[:f] = np.linspace(0, 1, f)
            env[-f:] = np.linspace(1, 0, f)
        chunks.append((wave * env * 0.3).astype(np.float32))
    return np.concatenate(chunks)


def _legacy_single_tempo_align(expected, bpm, onsets, points=None, grade_bpm=None):
    """The pre-DTW single-tempo grid fit (monotone onset match on one rigid grid) —
    kept here only to show the DTW warp beats it on a rubato take."""
    from app.scoring.scoring import beats_to_ms
    spb = (60.0 / bpm) * 1000.0
    ol = sorted(onsets) if onsets else []
    starts, timing, prev, oi = [], [], 0.0, 0
    for n in expected:
        es = beats_to_ms(n.beat_start, bpm)
        anchored = None
        if not n.is_rest and oi < len(ol):
            tol = 0.6 * max(n.duration_beats, 0.25) * spb
            k = oi
            while k + 1 < len(ol) and abs(ol[k + 1] - es) <= abs(ol[k] - es):
                k += 1
            if abs(ol[k] - es) <= tol:
                anchored = ol[k]; oi = k + 1
            else:
                oi = k
        if anchored is not None:
            st = max(anchored, prev); timing.append(round(anchored - es, 1))
        else:
            st = max(es, prev); timing.append(None)
        starts.append(st); prev = st
    return [(starts[i], starts[i + 1] if i + 1 < len(expected)
             else starts[i] + n.duration_beats * spb, timing[i])
            for i, n in enumerate(expected)]


def _grade_scale(durs_s, tmp_path, aligner=None):
    from app.scoring import fit_tempo_from_onsets
    from app.scoring import scoring as scoring_mod
    expected = [ExpectedNote(index=i, pitch_name=nm, target_hz=round(_scale_hz(nm), 3),
                             beat_start=float(i), duration_beats=1.0)
                for i, nm in enumerate(_SCALE)]
    path = tmp_path / "take.wav"
    sf.write(str(path), _synth_varispeed(_SCALE, durs_s), SR)
    points = analyze_audio(str(path))
    onsets = detect_onsets(str(path))
    bpm = fit_tempo_from_onsets(expected, onsets, 120.0)
    saved = scoring_mod.align_notes
    if aligner is not None:
        scoring_mod.align_notes = aligner
    try:
        return build_report(expected, bpm, points, onsets)
    finally:
        scoring_mod.align_notes = saved


def test_dtw_warp_parity_on_steady():
    import tempfile
    from pathlib import Path as _P
    tmp = _P(tempfile.mkdtemp())
    new = _grade_scale([0.5] * len(_SCALE), tmp)
    leg = _grade_scale([0.5] * len(_SCALE), tmp, _legacy_single_tempo_align)
    # The warp must match the old single-tempo aligner on a steady take (no regression).
    assert new.pitch_score > 90
    assert new.pitch_score >= leg.pitch_score - 3


def test_dtw_warp_recovers_a_ritardando():
    import tempfile
    from pathlib import Path as _P
    tmp = _P(tempfile.mkdtemp())
    # Strong ritardando: each note ~10% longer than the last (tempo ~halves by the end).
    rit = [0.42 * (1 + 0.10 * i) for i in range(len(_SCALE))]
    new = _grade_scale(rit, tmp)
    leg = _grade_scale(rit, tmp, _legacy_single_tempo_align)
    # The single global grid drifts a whole note off mid-piece and grades wrong pitches.
    assert leg.pitch_score < 40, "single-tempo grid should drift off a strong rit."
    # The DTW pitch-warp follows the tempo change and grades the (in-tune) notes well.
    assert new.pitch_score > 80, "the warp should follow the rit. and grade well"
    assert new.pitch_score > leg.pitch_score + 30


def test_warp_anchoring_reads_a_rushing_tail_as_early_where_the_grid_did_not():
    """End to end, on rendered audio, against the aligner this replaced.

    A scale held in tempo for its first half and then pulled ahead — Ken's take —
    with a bow change a third of the way into every note, which is what a real
    detector emits and what the old aligner could not tell from an entry. Matching
    each note to the onset NEAREST ITS GRID position, the grid falls behind the
    rushing player until those bow changes sit closer to it than the real attacks,
    and the rushed passage comes back reported as ON TIME or LATE. Anchoring on the
    played entries instead, every rushed note reads early and the lag accumulates.
    """
    import tempfile
    from pathlib import Path as _P
    from app.scoring import fit_tempo_from_onsets
    from app.scoring.scoring import align_notes, beats_to_ms

    tmp = _P(tempfile.mkdtemp())
    half = len(_SCALE) // 2
    durs = [0.5] * half + [0.42] * half          # in tempo, then ~16% ahead
    expected = [ExpectedNote(index=i, pitch_name=nm, target_hz=round(_scale_hz(nm), 3),
                             beat_start=float(i), duration_beats=1.0)
                for i, nm in enumerate(_SCALE)]
    path = tmp / "rush.wav"
    sf.write(str(path), _synth_varispeed(_SCALE, durs), SR)
    points = analyze_audio(str(path))

    entries, t = [], 0.0
    for d in durs:
        entries.append(t * 1000.0)
        t += d
    # Every note's attack, plus a bow change a third of the way in.
    onsets = sorted(entries + [e + d * 1000.0 / 3.0 for e, d in zip(entries, durs)])

    bpm = fit_tempo_from_onsets(expected, onsets, 120.0, points=points)
    grid = [beats_to_ms(n.beat_start, bpm) for n in expected]
    new = [w[2] for w in align_notes(expected, bpm, onsets, points)]
    legacy = [w[2] for w in _legacy_single_tempo_align(expected, bpm, onsets, points)]

    tail = range(half, len(_SCALE))
    got = [new[i] for i in tail if new[i] is not None]
    assert len(got) >= len(_SCALE) - half - 1, f"lost the rushed notes: {new}"
    assert all(t < 0 for t in got), f"a rushing tail must read EARLY, got {got}"
    assert min(got) < -150, f"the lag must accumulate, got {got}"

    # The aligner this replaced does not see it: on the same audio and the same
    # onsets it reports the tail as on time or late.
    old = [legacy[i] for i in tail if legacy[i] is not None]
    assert max(old) > min(got) + 100, (
        f"the grid-anchored aligner should mis-read this tail; got {old} vs {got}")
    del grid


# --- crafted-score DoS guards ------------------------------------------------

_BOMB_XML = b"""<?xml version="1.0"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>V</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions></attributes>
    <note><pitch><step>A</step><octave>4</octave></pitch><duration>400000000</duration></note>
  </measure></part>
</score-partwise>"""


def test_parse_score_rejects_absurd_beat_span(tmp_path):
    """A few hundred bytes of MusicXML claiming one 4e8-beat note must die in the
    parser (-> the route's 400), not size a multi-GB beat grid downstream."""
    p = tmp_path / "bomb.musicxml"
    p.write_bytes(_BOMB_XML)
    with pytest.raises(ValueError, match="beats"):
        parse_score(str(p))


def test_pitch_warp_refuses_absurd_beat_span():
    """Defense in depth behind the parser cap: the warp's reference grid is sized by
    total_beats, so an unvalidated span must fall back (None), never allocate."""
    from app.scoring.scoring import _pitch_warp

    notes = [ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                          beat_start=0.0, duration_beats=1e8)]
    points = [PitchPoint(timestamp_ms=i * 50, detected_hz=440.0, confidence=1.0)
              for i in range(50)]
    assert _pitch_warp(notes, points) is None


def test_the_pitch_warp_dtw_stays_under_its_cell_budget(monkeypatch):
    """Capping the two sides of the DTW separately never bounded what allocates.

    librosa\'s dtw builds three matrices the size of ref x perf (cost, accumulated
    cost, and the int32 step table) — ~26 bytes a cell — so WARP_MAX_BEATS=4096 at a
    0.25-beat hop against 1500 performed frames was a 640 MB allocation in one call, on
    a 2 GB task that runs two analyses at once. A ~1 KB MusicXML whose second note sits
    at beat 4000 reaches it, and so does any genuinely long score.
    """
    import librosa

    from app.scoring import scoring as sc

    shapes: list[tuple[int, int]] = []

    def spy_dtw(X, Y, **kwargs):
        shapes.append((X.shape[1], Y.shape[1]))
        n = min(X.shape[1], Y.shape[1])
        return None, np.array([[i, i] for i in range(n)][::-1])

    monkeypatch.setattr(librosa.sequence, "dtw", spy_dtw)

    notes = [
        ExpectedNote(index=0, pitch_name="A4", target_hz=440.0,
                     beat_start=0.0, duration_beats=1.0),
        ExpectedNote(index=1, pitch_name="E5", target_hz=659.26,
                     beat_start=4000.0, duration_beats=1.0),
    ]
    points = [PitchPoint(timestamp_ms=i * 10, detected_hz=440.0, confidence=1.0)
              for i in range(3000)]
    sc._pitch_warp(notes, points)

    assert shapes, "the DTW was never reached"
    ref_frames, perf_frames = shapes[0]
    assert perf_frames <= sc.WARP_MAX_FRAMES
    # One reference frame of slack: the grid includes both endpoints.
    assert ref_frames * perf_frames <= sc.WARP_MAX_CELLS + perf_frames


def test_a_long_score_keeps_its_full_warp_resolution(monkeypatch):
    """...and the cell budget must not be paid for out of GRADING.

    Which side of the DTW gives way decides whether a student is graded differently. A
    wider reference hop stops representing short notes at all — at 0.5 beats an eighth
    gets one frame and a sixteenth none — and every grading window is interpolated off
    that contour, so recording a passage of a 500-bar movement (an ordinary thing to do)
    would quietly be graded against a contour missing its own notes. The performed side
    pays instead: it is already sub-sampled from a 10 ms detector, and thinning it only
    quantises the times the warp reports.
    """
    import librosa

    from app.scoring import scoring as sc

    shapes: list[tuple[int, int]] = []

    def spy_dtw(X, Y, **kwargs):
        shapes.append((X.shape[1], Y.shape[1]))
        n = min(X.shape[1], Y.shape[1])
        return None, np.array([[i, i] for i in range(n)][::-1])

    monkeypatch.setattr(librosa.sequence, "dtw", spy_dtw)

    points = [PitchPoint(timestamp_ms=i * 10, detected_hz=440.0, confidence=1.0)
              for i in range(3000)]           # a 30 s take
    for beats in (400, 2000):
        shapes.clear()
        notes = [ExpectedNote(index=i, pitch_name="A4", target_hz=440.0,
                              beat_start=float(i), duration_beats=1.0)
                 for i in range(beats)]
        sc._pitch_warp(notes, points)
        ref_frames, perf_frames = shapes[0]
        # One frame per WARP_HOP_BEATS of score time, endpoints included — full
        # resolution, whether the movement is 400 beats long or 2,000.
        assert ref_frames == int(beats / sc.WARP_HOP_BEATS) + 1, beats
        assert ref_frames * perf_frames <= sc.WARP_MAX_CELLS, beats

    # And the sizing holds at every length the parser will admit, not just these two.
    for beats in (100, 500, 1000, 2000, sc.WARP_MAX_BEATS):
        for n_points in (1200, 3000, 60000):
            stride, hop = sc._warp_shape(float(beats), n_points)
            frames = -(-n_points // stride)
            ref = int(beats / hop) + 2
            assert hop == sc.WARP_HOP_BEATS, (beats, n_points, hop)
            assert ref * frames <= sc.WARP_MAX_CELLS, (beats, n_points)
            assert frames >= sc.WARP_MIN_FRAMES or frames == n_points


def test_the_pitch_warp_is_computed_once_per_take(monkeypatch):
    """One request asks for the same warp three times — the tempo fit, then align_notes
    from build_report, then align_notes again from attach_note_metrics — over the same
    notes and the same contour. Recomputing it paid the DTW\'s CPU and its peak
    allocation three times over."""
    from app.scoring import scoring as sc

    calls = {"n": 0}
    real = sc._compute_pitch_warp

    def counted(expected, points):
        calls["n"] += 1
        return real(expected, points)

    monkeypatch.setattr(sc, "_compute_pitch_warp", counted)
    notes = [ExpectedNote(index=i, pitch_name="A4", target_hz=440.0,
                          beat_start=float(i), duration_beats=1.0) for i in range(8)]
    points = [PitchPoint(timestamp_ms=i * 10, detected_hz=440.0, confidence=1.0)
              for i in range(400)]
    first = sc._pitch_warp(notes, points)
    again = sc._pitch_warp(notes, points)
    assert calls["n"] == 1
    assert (first is None and again is None) or np.array_equal(first, again)
    # A different take must never be handed the cached answer.
    other = [PitchPoint(timestamp_ms=i * 10, detected_hz=659.26, confidence=1.0)
             for i in range(400)]
    sc._pitch_warp(notes, other)
    assert calls["n"] == 2


def test_the_tempo_search_builds_no_matrix_over_the_onsets(monkeypatch):
    """The note grid was capped at 600 and the onset list was not, but the search is
    240 tempos x 6 offsets, each building a 600 x len(onsets) distance matrix twice.
    Nothing caps what the detector emits, and a dense ten-minute take runs to ~16,000
    onsets — minutes of CPU on half a vCPU, spent holding a slot in the bounded analysis
    pool long after the caller\'s own 503 gave up on it.

    Capping the onsets instead was the wrong half to cut, because the cost function IS
    a nearest-onset distance: see the test below. The distance is taken by binary
    search now, which is exact at any onset count, so nothing in here may build a
    two-dimensional array again.
    """
    from app.scoring import scoring as sc

    shapes: list[tuple] = []

    class _SpyNumpy:
        def __getattr__(self, name):
            return getattr(np, name)

        def abs(self, x):
            shapes.append(np.shape(x))
            return np.abs(x)

    monkeypatch.setattr(sc, "np", _SpyNumpy())
    notes = [ExpectedNote(index=i, pitch_name="A4", target_hz=440.0,
                          beat_start=float(i), duration_beats=1.0) for i in range(40)]
    onsets = [i * 3.0 for i in range(5000)]
    sc._fit_tempo_to_onsets(notes, onsets, 120.0, 0.5, 2.0)
    assert shapes, "the search never ran"
    assert max(len(sh) for sh in shapes) == 1, [sh for sh in shapes if len(sh) > 1][:3]


def test_the_tempo_search_finds_a_dense_takes_tempo_not_a_grid_it_never_played():
    """A dense take must be fitted to the tempo it was PLAYED at.

    Sampling the onset list down looked free and was not: the cost is nearest-onset
    distance, so evenly spaced onsets are the one property it measures, and dropping
    every k-th one of them (a non-integer decimation) leaves survivors that no grid
    explains. Measured on this take, sampling to 2,000 answered 120.0 for a take played
    at 108 (the fit abandoned, falling back to the score marking) and 160.2 for one
    played at 120 (a grid the player never played to) — and every note in the take is
    then graded, timed and coached against it. `> 0` cannot see either.
    """
    from app.scoring.scoring import _fit_tempo_to_onsets

    for played in (108.0, 120.0):
        spb_ms = 60000.0 / played
        # Ten minutes of eighths — 2,400 onsets at 4 a second, inside MAX_DECODE_SECONDS
        # and well past any cap the search could put on them.
        notes = [ExpectedNote(index=i, pitch_name="A4", target_hz=440.0,
                              beat_start=i * 0.5, duration_beats=0.5) for i in range(2400)]
        onsets = [i * 0.5 * spb_ms for i in range(2400)]
        fitted = _fit_tempo_to_onsets(notes, onsets, 120.0, 0.5, 2.0)
        assert fitted == pytest.approx(played, abs=0.5), (played, fitted)


def test_the_nearest_gap_is_the_distance_matrix_to_the_bit():
    """The binary search replaces np.abs(a[:, None] - b[None, :]).min(axis=1), so it
    has to answer identically — a tempo fit that moved even in the last digit would be
    a grading change smuggled in as an optimisation."""
    from app.scoring.scoring import _nearest_gap

    rng = np.random.default_rng(4)
    for _ in range(20):
        ref = np.sort(rng.uniform(-500, 500, rng.integers(1, 40)))
        vals = rng.uniform(-600, 600, 25)
        assert np.array_equal(
            _nearest_gap(vals, ref),
            np.abs(vals[:, None] - ref[None, :]).min(axis=1),
        )


def test_the_chord_activation_pass_bounds_the_audio_it_transforms(tmp_path, monkeypatch):
    """_spectrum_of caps its window at CHORD_MAX_SECONDS; the spectrogram that locates
    the notes in time did not, and its window is sized by the SCORE. A double stop
    notated with an absurd duration stretched it over the whole decoded take, asking
    librosa for a ~1 GB STFT on a 2 GB task — from a tiny MusicXML and one ordinary
    recording."""
    import librosa

    from app.scoring import audio_pipeline as ap

    sr = 22050
    t = np.arange(int(30 * sr)) / sr
    y = (0.4 * np.sin(2 * np.pi * 440.0 * t) + 0.3 * np.sin(2 * np.pi * 880.0 * t))
    wav = tmp_path / "long.wav"
    sf.write(str(wav), y.astype(np.float32), sr)

    lengths: list[int] = []
    real_stft = librosa.stft

    def spy_stft(y, **kwargs):
        lengths.append(len(y))
        return real_stft(y, **kwargs)

    monkeypatch.setattr(librosa, "stft", spy_stft)

    measured: list[int] = []
    real_spectrum_of = ap.ChordAnalyzer._spectrum_of

    def spy_spectrum_of(self, seg):
        measured.append(len(seg))
        return real_spectrum_of(self, seg)

    monkeypatch.setattr(ap.ChordAnalyzer, "_spectrum_of", spy_spectrum_of)
    analyzer = ap.ChordAnalyzer(str(wav))
    # A window the score could ask for and the audio cannot fill: ten minutes.
    result = analyzer.measure(0.0, 600_000.0, [440.0, 880.0])
    assert lengths, "the activation pass never ran"
    assert max(lengths) <= int(sr * ap.ACT_MAX_SECONDS)
    # The cap bounds the SEARCH, not the measurement. _spectrum_of takes the middle
    # CHORD_MAX_SECONDS of whatever it is handed, so handing it the first 12 s instead
    # of the window would move the audio every long window is measured from — including
    # the "span too brief, use the whole window" fallback, and including the long
    # windows align_notes hands the last note when the warp mis-aligns.
    assert max(measured) > int(sr * ap.ACT_MAX_SECONDS), measured
    assert result[0] == pytest.approx(440.0, abs=1.0), result


def test_an_in_tune_octave_double_stop_is_one_event_not_a_missing_note(tmp_path):
    """A perfectly in-tune octave — the interval every violinist tunes by — put the
    upper voice exactly on the lower's second partial, and from one microphone that is
    indistinguishable from the lower note played alone. The grader used to abstain:
    the top notehead painted "missing", the popup named a phantom neighbour, the row
    counted toward "play louder". Played 15 cents OUT, the guard band could resolve
    the two and the report got better. Ken ruled the pair one event (audit b1#89):
    the masked voice takes the coincident partial as its reading, flagged, and an
    in-tune lower voice makes the pair green."""
    path = tmp_path / "octave.wav"
    sf.write(str(path), _synth_dyad([(196.0, 392.0)]), 44100)  # G3 + G4, both in tune
    chord = ExpectedNote(
        index=0, pitch_name="G3", target_hz=196.0, beat_start=0.0, duration_beats=1.0,
        chord_names=["G3", "G4"], chord_hzs=[196.0, 392.0],
    )
    report = build_report(
        [chord], bpm=60, points=[], onsets=[], chord_analyzer=ChordAnalyzer(str(path))
    )
    r = report.notes[0]
    by = {p.pitch_name: p for p in r.chord_notes}
    assert by["G3"].grade == "green" and not by["G3"].assumed
    top = by["G4"]
    assert top.grade == "green", f"an in-tune octave graded {top.grade}"
    assert top.assumed, "the report must say this voice was taken from the lower one"
    assert top.detected_hz is not None and abs(cents_between(top.detected_hz, 392.0)) < 10
    assert top.played_name is None, "no phantom neighbour may be named for an assumed voice"
    assert r.grade == "green"
    # And it is no longer a "missing" note anywhere in the roll-up.
    assert all(n.grade != "missing" for n in report.notes)


def test_a_detuned_octave_is_still_graded_on_its_own_reading(tmp_path):
    """Benefit of the doubt only where there is genuinely nothing to measure. Push the
    upper voice 40 cents sharp and it has partials of its own beside the lower's; the
    analyzer measures it, the grader grades it, and nothing is assumed."""
    path = tmp_path / "octave_sharp.wav"
    sf.write(str(path), _synth_dyad([(196.0, 392.0)], cents={(0, 1): 40.0}), 44100)
    chord = ExpectedNote(
        index=0, pitch_name="G3", target_hz=196.0, beat_start=0.0, duration_beats=1.0,
        chord_names=["G3", "G4"], chord_hzs=[196.0, 392.0],
    )
    report = build_report(
        [chord], bpm=60, points=[], onsets=[], chord_analyzer=ChordAnalyzer(str(path))
    )
    top = {p.pitch_name: p for p in report.notes[0].chord_notes}["G4"]
    assert not top.assumed
    assert top.grade in ("yellow", "red"), top
    assert top.cents_off is not None and top.cents_off > 20
