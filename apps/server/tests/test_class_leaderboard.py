"""The class practice board — a class's students ranked by this week's minutes,
readable by its members (Community → Friends → Class).

What's guarded: it ranks classmates and only classmates, leaves the teacher out
of the ranking and the quiet student off it (absent, not shamed at zero), refuses
anyone outside the class, and goes dark — cleanly, not with an error — when the
teacher switches it off. And the one thing it exists for: a school-consented
child, who the public boards must never show, IS on their own class's board.
"""
from __future__ import annotations

from test_class_students import ADULT, _class, _join_and_approve, _log_minutes, _today
from test_community import _days_ago, client, register  # noqa: F401 - fixtures


def _board(client, auth, cid, status=200):
    r = client.get(f"/community/classrooms/{cid}/leaderboard", headers=auth)
    assert r.status_code == status, r.text
    return r.json()


def _setup(client):
    teacher = register(client, "director", birth_year=ADULT, role="teacher")[0]
    cls = _class(client, teacher)
    amy = register(client, "amy", birth_year=ADULT)[0]
    ben = register(client, "ben", birth_year=ADULT)[0]
    for auth, name in ((amy, "amy"), (ben, "ben")):
        _join_and_approve(client, teacher, cls, auth, name)
    return teacher, cls, amy, ben


def test_members_see_classmates_ranked_without_the_teacher(client):
    teacher, cls, amy, ben = _setup(client)
    today = _today().isoformat()
    _log_minutes(client, amy, {today: 20})
    _log_minutes(client, ben, {today: 45})
    _log_minutes(client, teacher, {today: 99})  # the director practises too — not ranked
    board = _board(client, amy, cls["id"])
    assert board["enabled"] is True
    assert [(e["username"], e["minutes"]) for e in board["entries"]] == [("ben", 45), ("amy", 20)]
    assert [e["is_me"] for e in board["entries"]] == [False, True]
    # The teacher reads the same board.
    assert [e["username"] for e in _board(client, teacher, cls["id"])["entries"]] == ["ben", "amy"]


def test_a_quiet_classmate_is_absent_not_zero(client):
    teacher, cls, amy, ben = _setup(client)
    _log_minutes(client, amy, {_today().isoformat(): 5})
    assert [e["username"] for e in _board(client, ben, cls["id"])["entries"]] == ["amy"]


def test_only_this_week_counts(client):
    teacher, cls, amy, ben = _setup(client)
    _log_minutes(client, amy, {_days_ago(10): 90})  # last week, or older
    _log_minutes(client, ben, {_today().isoformat(): 1})
    assert [e["username"] for e in _board(client, amy, cls["id"])["entries"]] == ["ben"]


def test_outsiders_and_pending_requests_are_refused(client):
    teacher, cls, amy, ben = _setup(client)
    assert client.get(f"/community/classrooms/{cls['id']}/leaderboard").status_code == 401
    stranger = register(client, "cara", birth_year=ADULT)[0]
    _board(client, stranger, cls["id"], status=403)
    dan = register(client, "dan", birth_year=ADULT)[0]
    r = client.post("/community/classrooms/join", json={"code": cls["code"]}, headers=dan)
    assert r.status_code == 200  # asked, not approved
    _board(client, dan, cls["id"], status=403)
    _board(client, amy, 999_999, status=404)


def test_the_teacher_can_switch_the_board_off_and_on(client):
    teacher, cls, amy, ben = _setup(client)
    _log_minutes(client, amy, {_today().isoformat(): 5})
    assert cls["show_leaderboard"] is True  # on by default

    r = client.patch(
        f"/community/classrooms/{cls['id']}", json={"show_leaderboard": False}, headers=teacher
    )
    assert r.status_code == 200, r.text
    assert r.json()["show_leaderboard"] is False
    board = _board(client, ben, cls["id"])
    assert board["enabled"] is False and board["entries"] == []

    # The switch is the teacher's.
    r = client.patch(
        f"/community/classrooms/{cls['id']}", json={"show_leaderboard": True}, headers=amy
    )
    assert r.status_code == 403
    assert _board(client, ben, cls["id"])["enabled"] is False

    # Renaming leaves the switch alone; flipping it back restores the ranking.
    r = client.patch(f"/community/classrooms/{cls['id']}", json={"name": "Strings"}, headers=teacher)
    assert r.json()["show_leaderboard"] is False
    r = client.patch(
        f"/community/classrooms/{cls['id']}", json={"show_leaderboard": True}, headers=teacher
    )
    assert r.json()["show_leaderboard"] is True
    assert _board(client, ben, cls["id"])["entries"][0]["username"] == "amy"

    # The class list carries the switch too, for the card and the Friends tab.
    mine = client.get("/community/classrooms", headers=amy).json()["classrooms"]
    assert mine[0]["show_leaderboard"] is True


def test_a_school_consented_child_is_on_their_class_board(client):
    teacher, cls, amy, ben = _setup(client)
    kid = register(client, "kid", birth_year=_today().year - 11)[0]
    _join_and_approve(client, teacher, cls, kid, "kid")
    _log_minutes(client, kid, {_today().isoformat(): 30})
    names = [e["username"] for e in _board(client, amy, cls["id"])["entries"]]
    assert names == ["kid"]
    # The child sees themself there too — the one ranking they're allowed on.
    assert [e["is_me"] for e in _board(client, kid, cls["id"])["entries"]] == [True]
    # …and nowhere public.
    public = client.get("/community/leaderboard", headers=amy).json()["entries"]
    assert "kid" not in [e["username"] for e in public]
