"""The teacher's roster with practice attached.

Two things are being guarded. The first is that it WORKS — minutes, when they
last played, and turn-ins, which is the whole reason a director would open the
app between lessons.

The second matters more: this is a teacher looking at how much a child practised
at home. It must be teacher-only, scoped to their own class's active students,
and aggregate — minutes and dates, never what was played and never a recording.
Every access test here exists to keep that boundary where it is.
"""
from __future__ import annotations

import datetime as _dt

from test_community import GOOD_PW, client, register  # noqa: F401 - fixtures


def _today() -> _dt.date:
    """Today in UTC, which is the clock the SERVER dates practice days by
    (community.db.local_today, absent a `today` param). Building day keys from the machine's local date
    instead makes this file fail for the whole window where the two disagree — on a
    UTC+9 runner that is 00:00-09:00, every day: the roster then reports days_since
    = -1 for practice logged "today"."""
    return _dt.datetime.now(_dt.timezone.utc).date()


ADULT = _today().year - 30


def _class(client, auth, name="Orchestra 6"):
    r = client.post("/community/classrooms", json={"name": name}, headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


def _join_and_approve(client, teacher, cls, student_auth, username):
    assert client.post(
        "/community/classrooms/join", json={"code": cls["code"]}, headers=student_auth
    ).status_code == 200
    assert client.post(
        f"/community/classrooms/{cls['id']}/members/{username}/approve", headers=teacher
    ).status_code == 200


def _log_minutes(client, auth, day_minutes):
    r = client.put("/community/me/practice-minutes", json={"minutes": day_minutes}, headers=auth)
    assert r.status_code == 200, r.text


def _roster(client, auth, cid):
    r = client.get(f"/community/classrooms/{cid}/students", headers=auth)
    assert r.status_code == 200, r.text
    return r.json()


def _setup(client):
    teacher = register(client, "director", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    amy = register(client, "amy", birth_year=ADULT)[0]
    ben = register(client, "ben", birth_year=ADULT)[0]
    _join_and_approve(client, teacher, cls, amy, "amy")
    _join_and_approve(client, teacher, cls, ben, "ben")
    return teacher, cls, amy, ben


def test_roster_lists_active_students_with_zeroed_practice(client):
    teacher, cls, amy, ben = _setup(client)
    body = _roster(client, teacher, cls["id"])
    names = sorted(s["user"]["username"] for s in body["students"])
    assert names == ["amy", "ben"]
    for s in body["students"]:
        assert s["minutes_7d"] == 0
        assert s["minutes_total"] == 0
        # Never practised is NOT "a long time ago" — the client says so differently.
        assert s["last_practised"] is None
        assert s["days_since"] is None
        assert len(s["minutes_by_day"]) == body["window_days"]


def test_minutes_and_last_practised_come_through(client):
    teacher, cls, amy, ben = _setup(client)
    today = _today()
    _log_minutes(client, amy, {
        today.isoformat(): 30,
        (today - _dt.timedelta(days=2)).isoformat(): 20,
    })

    body = _roster(client, teacher, cls["id"])
    row = next(s for s in body["students"] if s["user"]["username"] == "amy")
    assert row["minutes_7d"] == 50
    assert row["minutes_total"] == 50
    assert row["last_practised"] == today.isoformat()
    assert row["days_since"] == 0
    # Oldest → newest, silent days included, so a sparkline needs no gap-filling.
    assert row["minutes_by_day"][-1] == 30
    assert row["minutes_by_day"][-3] == 20
    assert sum(row["minutes_by_day"]) == 50


def test_the_quiet_student_is_visible_as_quiet(client):
    """The Monday question. A student who stopped ten days ago must show a
    last-practised date and a day count, even though it's outside the sparkline."""
    teacher, cls, amy, ben = _setup(client)
    long_ago = _today() - _dt.timedelta(days=10)
    _log_minutes(client, ben, {long_ago.isoformat(): 45})

    row = next(
        s for s in _roster(client, teacher, cls["id"])["students"]
        if s["user"]["username"] == "ben"
    )
    assert row["minutes_7d"] == 0        # nothing this week
    assert row["minutes_total"] == 45    # but they did once
    assert row["last_practised"] == long_ago.isoformat()
    assert row["days_since"] == 10


def test_practice_outside_the_window_still_counts_toward_the_total(client):
    teacher, cls, amy, ben = _setup(client)
    old = _today() - _dt.timedelta(days=40)
    _log_minutes(client, amy, {old.isoformat(): 60})

    row = next(
        s for s in _roster(client, teacher, cls["id"])["students"]
        if s["user"]["username"] == "amy"
    )
    assert row["minutes_total"] == 60
    assert row["minutes_7d"] == 0
    assert sum(row["minutes_by_day"]) == 0   # outside the fortnight
    assert row["days_since"] == 40


# --- The boundary ------------------------------------------------------------

def test_a_student_cannot_read_the_roster(client):
    """A child must not be able to see their classmates' practice habits."""
    teacher, cls, amy, ben = _setup(client)
    assert client.get(f"/community/classrooms/{cls['id']}/students", headers=amy).status_code == 403


def test_a_teacher_of_another_class_cannot_read_it(client):
    teacher, cls, amy, ben = _setup(client)
    outsider = register(client, "other", birth_year=ADULT, role="teacher")[0]
    _class(client, outsider, name="Someone else's class")
    r = client.get(f"/community/classrooms/{cls['id']}/students", headers=outsider)
    assert r.status_code == 403


def test_signed_out_is_refused(client):
    teacher, cls, amy, ben = _setup(client)
    assert client.get(f"/community/classrooms/{cls['id']}/students").status_code == 401


def test_a_student_who_only_REQUESTED_to_join_is_not_listed(client):
    """Their practice isn't the teacher's to see until they're actually in the
    class — and the teacher hasn't vouched for them yet either."""
    teacher, cls, amy, ben = _setup(client)
    cara = register(client, "cara", birth_year=ADULT)[0]
    client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=cara)
    _log_minutes(client, cara, {_today().isoformat(): 99})

    names = [s["user"]["username"] for s in _roster(client, teacher, cls["id"])["students"]]
    assert "cara" not in names


def test_a_removed_student_drops_off_the_roster(client):
    teacher, cls, amy, ben = _setup(client)
    _log_minutes(client, amy, {_today().isoformat(): 25})
    assert client.post(
        f"/community/classrooms/{cls['id']}/members/amy/deny", headers=teacher
    ).status_code == 200

    names = [s["user"]["username"] for s in _roster(client, teacher, cls["id"])["students"]]
    assert names == ["ben"]


def test_the_roster_carries_no_recording_or_repertoire(client):
    """Aggregate only. If this ever starts leaking what a child played, or a
    pointer to audio of them, the scope has drifted."""
    teacher, cls, amy, ben = _setup(client)
    _log_minutes(client, amy, {_today().isoformat(): 25})
    body = _roster(client, teacher, cls["id"])
    blob = repr(body)
    for leak in ("audio", "recording", "musicxml", "piece_ext_id", "piece_source"):
        assert leak not in blob


def test_the_roster_windows_on_the_viewers_own_day(client):
    """Practice days are the DEVICES' local days. Windowed from the UTC date, a
    teacher in Seoul opening the roster on Monday morning saw a pupil's 07:30
    practice — keyed to a Monday the server had not reached — missing from the
    sparkline and the 7-day sum until the afternoon, and last_practised a day in
    the future. The viewer's own day, within a day of UTC, is the window's end."""
    teacher, cls, amy, ben = _setup(client)
    tomorrow = (_today() + _dt.timedelta(days=1)).isoformat()
    _log_minutes(client, amy, {tomorrow: 25})

    def roster(today):
        r = client.get(
            f"/community/classrooms/{cls['id']}/students", params={"today": today}, headers=teacher
        )
        assert r.status_code == 200, r.text
        return r.json()

    body = roster(tomorrow)
    row = next(s for s in body["students"] if s["user"]["username"] == "amy")
    assert body["today"] == tomorrow
    assert row["minutes_7d"] == 25
    assert row["minutes_by_day"][-1] == 25
    assert row["days_since"] == 0

    # Two days out is no real clock: back to the server's own date.
    far = (_today() + _dt.timedelta(days=2)).isoformat()
    assert roster(far)["today"] == _today().isoformat()
    assert roster("junk")["today"] == _today().isoformat()


def test_an_empty_class_answers_cleanly(client):
    teacher = register(client, "solo", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher, name="Nobody yet")
    body = _roster(client, teacher, cls["id"])
    assert body["students"] == []
    assert body["assignment_count"] == 0
