"""Writers of one student's projections must not lose each other's work.

The fold is read-modify-write in Python — read the whole model, compute the EWMA,
then an unconditional `ON CONFLICT DO UPDATE SET payload = excluded.payload` with no
version column. Two overlapping posts therefore both read the same estimates and the
second silently overwrites the first, so the account loses one take's minutes and one
take's worth of evidence. It is ordinary traffic: finishing a graded take and leaving
Studio fire two posts within the same second.

The same lock has to cover the other two writers. A rebuild tears the projections
down and re-folds the whole log in one transaction; a take that lands inside it must
be folded exactly once, into the rebuilt model. And a recommendation status change
ends in the same DELETE-and-INSERT of the hypothesis set an ingest does, which
under READ COMMITTED leaves whichever commits second with a unique violation — for
the ingest, a silent rollback of its whole fold behind a 201.

Every race here is widened on purpose (a sleep inside the window, a barrier in
front of it) so that the interleaving is a certainty and not a property of the
runner: a test of a lock that passes when the threads happen to serialise proves
nothing about the lock.
"""

from __future__ import annotations

import threading
import time

import pytest
from fastapi.testclient import TestClient

from app import main

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(pg_db, monkeypatch):
    # On top of conftest's pg_db so the pools are given back before the wipe and
    # after the test (see conftest._close_pools) — this fixture only adds the
    # student store to the same throwaway schema.
    monkeypatch.setenv("TENTACLE_STUDENT_DB", pg_db)
    monkeypatch.setenv("TENTACLE_EMAIL_DEV_ECHO", "1")
    with TestClient(main.app) as c:
        yield c


def register(client, username):
    r = client.post("/community/register", json={
        "username": username, "email": f"{username}@example.com", "password": GOOD_PW,
        "birth_year": 1995, "accepted_terms": True,
    })
    assert r.status_code == 200, r.text
    v = client.post("/community/verify-email",
                    json={"username": username, "code": r.json()["dev_code"]})
    assert v.status_code == 200, v.text
    return {"Authorization": f"Bearer {v.json()['token']}"}


def _session(minutes: float, hour: int, day: str = "2026-07-01") -> dict:
    return {
        "started_at": f"{day}T{hour:02d}:00:00.000Z",
        "source": "karaoke",
        "duration_minutes": minutes,
        "piece": {"title": "Minuet in G"},
        "analyses": [],
    }


# Three active days across more than a week: the least log on which the behavior
# analyzer holds a belief (a practice-cadence hypothesis), so that the hypothesis
# table has rows for two writers to collide on.
_A_WEEK_OF_DAYS = ("2026-07-01", "2026-07-04", "2026-07-09")


def _graded(minutes: float, hour: int, day: str = "2026-07-01") -> dict:
    """A take with a report: enough for the updater to observe skills and the
    recommender to mint advice."""
    notes = [
        {"index": i, "pitch_name": "A4", "target_hz": 440.0, "detected_hz": 441.0,
         "cents_off": 4.0, "grade": "green", "timing_ms_off": 12.0, "chord_notes": []}
        for i in range(8)
    ]
    return _session(minutes, hour, day) | {"analyses": [{
        "kind": "performance_report",
        "payload": {"overall_score": 57.5, "pitch_score": 55.0, "rhythm_score": 60.0,
                    "notes": notes,
                    "analysis": {"steadiness_cents": 8.0, "dynamic_range_db": 12.0,
                                 "pitch_tendency_cents": -6.0}},
    }]}


def _poll_rebuild(client, job_id, auth, tries=400):
    status = None
    for _ in range(tries):
        status = client.get(f"/student/rebuild/{job_id}", headers=auth).json()
        if status["status"] in ("done", "error"):
            return status
        time.sleep(0.05)
    raise AssertionError(f"rebuild job {job_id} did not finish: {status}")


def _history_rows_for(session_id: str) -> dict[str, int]:
    """How many skill-history points each skill holds for one session — one per
    skill is a take folded once; two is a take folded twice."""
    from app.student import store

    conn = store.connect()
    try:
        rows = conn.execute(
            "SELECT skill_id, COUNT(*) AS n FROM student_skill_history"
            " WHERE session_id = ? GROUP BY skill_id", (session_id,)
        ).fetchall()
        return {r["skill_id"]: r["n"] for r in rows}
    finally:
        conn.close()


def test_the_client_fixture_rides_on_pg_db(request, client):
    """conftest.pg_db is what gives the pooled connections back before the schema
    wipe and after the test. A fixture that re-did the wipe on its own dropped the
    schema under live pooled connections — the deadlock race the wipe's retry
    loop absorbs at up to ten seconds a collision — and held every pool the file
    had touched open for the rest of the run."""
    assert "pg_db" in request.fixturenames


def test_overlapping_ingests_both_count(client, monkeypatch):
    from app.student.baseline import BaselineUpdater

    auth = register(client, "racer")

    # Widen the read→write window. The updater runs once per fold, after the
    # model has been read and before anything is written, so a pause here has
    # all five folds holding the same stale estimates at once — unless the lock
    # is keeping four of them out.
    real_update = BaselineUpdater.update

    def slow_update(self, model, session):
        update = real_update(self, model, session)
        time.sleep(0.3)
        return update

    monkeypatch.setattr(BaselineUpdater, "update", slow_update)

    # Fire several posts at once, each with distinct minutes so a lost update shows
    # up as a total that is short rather than merely out of order.
    minutes = [10.0, 20.0, 30.0, 40.0, 50.0]
    results: list[int] = []
    errors: list[BaseException] = []
    ready = threading.Barrier(5)

    def post(i: int, m: float) -> None:
        try:
            ready.wait(timeout=10)
            r = client.post("/student/sessions", headers=auth, json=_session(m, i + 1))
            results.append(r.status_code)
        except BaseException as exc:  # noqa: BLE001 - reported below
            errors.append(exc)

    threads = [threading.Thread(target=post, args=(i, m)) for i, m in enumerate(minutes)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)

    assert not errors, errors
    assert results == [201] * len(minutes), results

    stats = client.get("/student/model", headers=auth).json()["stats"]
    assert stats["sessions_count"] == len(minutes), "an ingest was lost"
    assert stats["total_minutes"] == pytest.approx(sum(minutes), abs=0.05), (
        "minutes were lost to a read-modify-write race"
    )


def test_a_take_landing_mid_rebuild_is_folded_exactly_once(client, monkeypatch):
    """A rebuild's walk sees every committed session, and an ingest commits its
    raw session before it folds. So a take that lands mid-replay is picked up by
    the replay — and, unserialised, folded a second time by its own ingest from
    the pre-rebuild estimates: two history points per skill, and the freshly
    rebuilt levels overwritten with old-lineage ones."""
    from app.student import store

    auth = register(client, "midreplay")
    for hour in (1, 2):
        assert client.post("/student/sessions", headers=auth,
                           json=_graded(10.0, hour)).status_code == 201

    # Hold the replay open after it has torn the projections down and before it
    # walks the log, so the take below certainly lands inside it.
    real_clear = store.clear_projections

    def slow_clear(conn, user_id):
        real_clear(conn, user_id)
        time.sleep(1.0)

    monkeypatch.setattr(store, "clear_projections", slow_clear)

    r = client.post("/student/rebuild", headers=auth)
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    time.sleep(0.2)     # the worker is inside slow_clear

    taken = client.post("/student/sessions", headers=auth, json=_graded(30.0, 3))
    assert taken.status_code == 201, taken.text
    ingested = taken.json()
    assert _poll_rebuild(client, job_id, auth)["status"] == "done"

    stats = client.get("/student/model", headers=auth).json()["stats"]
    assert stats["sessions_count"] == 3
    assert stats["total_minutes"] == pytest.approx(50.0, abs=0.05)
    per_skill = _history_rows_for(ingested["session"]["id"])
    assert per_skill, "the take was never folded"
    assert set(per_skill.values()) == {1}, f"the take was folded twice: {per_skill}"
    # The poster still learns what its take taught, whichever writer folded it.
    assert ingested["updated_skills"]


def test_a_status_change_during_an_ingest_does_not_lose_the_fold(client, monkeypatch):
    """PATCH /student/recommendations ends in the same DELETE-and-INSERT of the
    hypothesis set an ingest does. Unserialised, an ingest whose DELETE waits on
    the PATCH's uncommitted one resumes unable to see the PATCH's new rows, hits a
    unique violation on the fixed ids, and rolls back its whole fold — minutes,
    streak day, evidence — while still answering 201."""
    from app.student import service as student_service
    from app.student import store

    auth = register(client, "tapper")
    for day in _A_WEEK_OF_DAYS:
        assert client.post("/student/sessions", headers=auth,
                           json=_graded(10.0, 1, day)).status_code == 201
    rec_id = client.get("/student/model", headers=auth).json()["recommendations"][0]["id"]

    conn = store.connect()
    try:
        held = conn.execute("SELECT COUNT(*) FROM student_hypotheses").fetchone()[0]
    finally:
        conn.close()
    assert held, "no hypothesis rows for the two writers to collide on"

    # Hold each refresh's DELETE+INSERT open before its commit, so the other
    # writer's own refresh certainly arrives while the rows are in flight.
    real_refresh = student_service.StudentModelService._refresh_hypotheses

    def slow_refresh(self, user_id):
        real_refresh(self, user_id)
        time.sleep(0.8)

    monkeypatch.setattr(student_service.StudentModelService, "_refresh_hypotheses", slow_refresh)

    patched: list = []

    def patch() -> None:
        patched.append(client.patch(f"/student/recommendations/{rec_id}",
                                    json={"status": "done"}, headers=auth))

    t = threading.Thread(target=patch)
    t.start()
    time.sleep(0.3)     # the PATCH is inside slow_refresh with its rows uncommitted
    taken = client.post("/student/sessions", headers=auth,
                        json=_graded(30.0, 1, "2026-07-12"))
    t.join(timeout=30)

    assert taken.status_code == 201, taken.text
    assert patched and patched[0].status_code == 200, patched and patched[0].text
    assert taken.json()["updated_skills"], "the ingest's fold was rolled back"
    stats = client.get("/student/model", headers=auth).json()["stats"]
    assert stats["sessions_count"] == len(_A_WEEK_OF_DAYS) + 1, "the take's fold was lost"
    assert stats["total_minutes"] == pytest.approx(60.0, abs=0.05)
