"""Two ingests that overlap must not lose one of them.

The fold is read-modify-write in Python — read the whole model, compute the EWMA,
then an unconditional `ON CONFLICT DO UPDATE SET payload = excluded.payload` with no
version column. Two overlapping posts therefore both read the same estimates and the
second silently overwrites the first, so the account loses one take's minutes and one
take's worth of evidence. It is ordinary traffic: finishing a graded take and leaving
Studio fire two posts within the same second.
"""

from __future__ import annotations

import threading

import pytest
from fastapi.testclient import TestClient

from app import main

GOOD_PW = "violin-sunrise-meadow-7"


@pytest.fixture()
def client(monkeypatch):
    # Same wiring as test_student.py: the student + community stores both run on
    # the throwaway Postgres schema, and the whole file skips without a DSN.
    import os

    from conftest import TEST_PG_SKIP, _wipe_public_schema

    dsn = os.environ.get("TENTACLE_TEST_PG")
    if not dsn:
        pytest.skip(TEST_PG_SKIP)

    from app import db_pg

    _wipe_public_schema(dsn)
    db_pg.reset_init_cache()
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", dsn)
    monkeypatch.setenv("TENTACLE_STUDENT_DB", dsn)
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


def _session(minutes: float, hour: int) -> dict:
    return {
        "started_at": f"2026-07-01T{hour:02d}:00:00.000Z",
        "source": "karaoke",
        "duration_minutes": minutes,
        "piece": {"title": "Minuet in G"},
        "analyses": [],
    }


def test_overlapping_ingests_both_count(client):
    auth = register(client, "racer")

    # Fire several posts at once, each with distinct minutes so a lost update shows
    # up as a total that is short rather than merely out of order.
    minutes = [10.0, 20.0, 30.0, 40.0, 50.0]
    results: list[int] = []
    errors: list[BaseException] = []

    def post(i: int, m: float) -> None:
        try:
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
