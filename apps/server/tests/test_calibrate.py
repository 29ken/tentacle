"""The grade-boundary calibration harness (app.library.calibrate).

The harness is what turns "grade 1-10, calibratable to RCM/ABRSM" from a comment
into a measurement, so what matters is that it separates the two failure modes it
exists to tell apart: an ordering the boundaries CANNOT fix, and a banding they can.
"""

from app.library import calibrate as C


def anchor(title, grade, raw):
    a = C.Anchor(ref=title, grade=grade, syllabus="test", title=title)
    a.raw = raw
    return a


def test_fit_separates_cleanly_ordered_anchors():
    # Anchors whose engine numbers already sort by grade: a perfect fit exists.
    anchors = [
        anchor("a", 1, 5), anchor("b", 1, 8),
        anchor("c", 4, 30), anchor("d", 4, 34),
        anchor("e", 8, 70), anchor("f", 8, 76),
    ]
    fitted = C.fit_boundaries(anchors)
    exact, near, n = C.accuracy(anchors, fitted)
    assert n == 6
    assert exact == 6 and near == 6
    assert fitted == sorted(fitted)          # a boundary list must never go backwards


def test_boundaries_are_monotonic_even_on_contradictory_anchors():
    # Two anchors that disagree with each other (same raw, different grade) must not
    # produce a decreasing boundary list — grade_of would stop being coherent.
    anchors = [anchor("x", 2, 40), anchor("y", 7, 40), anchor("z", 4, 20)]
    fitted = C.fit_boundaries(anchors)
    assert fitted == sorted(fitted)
    assert len(fitted) == 9                  # t2..t10


def test_reports_ordering_separately_from_banding():
    # Engine ordering is exactly BACKWARDS here. No boundary set can rescue that,
    # and the report must say so through rho rather than hiding it in an accuracy %.
    backwards = [anchor("easy", 1, 90), anchor("mid", 5, 50), anchor("hard", 9, 10)]
    rho = C.spearman([(float(a.raw), float(a.grade)) for a in backwards])
    assert rho is not None and rho < -0.9

    forwards = [anchor("easy", 1, 10), anchor("mid", 5, 50), anchor("hard", 9, 90)]
    rho2 = C.spearman([(float(a.raw), float(a.grade)) for a in forwards])
    assert rho2 is not None and rho2 > 0.9


def test_unscorable_anchors_are_excluded_not_counted_as_wrong():
    scored, unscored = anchor("ok", 3, 20), C.Anchor(ref="?", grade=3, syllabus="", title="?")
    exact, near, n = C.accuracy([scored, unscored], C.fit_boundaries([scored, unscored]))
    assert n == 1                            # only the one the engine could read


def test_grade_with_matches_the_shipped_banding():
    # The harness must grade the way the app does, or its accuracy number is fiction.
    from app.library import difficulty as D

    for raw in range(0, 101, 7):
        assert C.grade_with(list(D.GRADE_BOUNDARIES), raw) == D.grade_of(raw)


def test_scores_real_anchors_end_to_end(tmp_path):
    # A CSV in, engine numbers out — including a music21 corpus ref, the form that
    # needs no files on disk.
    csv = tmp_path / "anchors.csv"
    csv.write_text(
        "ref,grade,syllabus,title\n"
        "corpus:bach/bwv66.6,3,test,Bach chorale line\n"
        "corpus:mozart/k155,8,test,Mozart K155 violin I\n",
        encoding="utf-8",
    )
    anchors = C.score_anchors(C.read_anchors(str(csv)))
    assert len(anchors) == 2
    assert all(a.raw is not None for a in anchors), "corpus anchors should score"
    # The engine should at least ORDER these two correctly — a chorale line is not
    # harder than a Mozart quartet's first violin part.
    by_title = {a.title: a for a in anchors}
    assert by_title["Bach chorale line"].raw < by_title["Mozart K155 violin I"].raw
