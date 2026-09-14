"""Boot must not wait for a database that is not coming.

The lifespan reconciles orphaned lesson and rebuild jobs at boot. Inline, each
reconcile opened a pooled connection and the pool waits the full POOL_TIMEOUT (90 s,
sized for an Aurora wake) for one that never arrives — two stores, two pools, ~180 s
before `yield`, i.e. before uvicorn bound the socket. ECS gives up at ~120 s and
kills the task; the circuit breaker rolls back to an image that boots the same way.
A mistyped password on a rotated role was a total outage, /health included, though
/health was made DB-free precisely so the API would survive a dead database.

The reconcile now runs on a thread. What that costs is the ordering the inline
version had for free — reclaim marks EVERY queued/running row as dead — so each job
store's create() waits out a reconcile in progress rather than inserting a row
that would be swept up with the orphans.
"""

from __future__ import annotations

import threading
import time

import pytest
from fastapi.testclient import TestClient

from app import main
from app.lessons import jobs as lesson_jobs
from app.student import jobs as student_jobs


def test_the_socket_does_not_wait_for_a_reconcile_that_is_stuck(monkeypatch):
    """A reclaim blocked on the database must not hold the bind."""
    release = threading.Event()
    entered = threading.Event()

    def stuck_reclaim() -> int:
        entered.set()
        release.wait(timeout=30)
        return 0

    monkeypatch.setattr(lesson_jobs, "reclaim_orphans", stuck_reclaim)
    monkeypatch.setattr(student_jobs, "reclaim_orphans", lambda: 0)

    booted = threading.Event()

    def boot() -> None:
        with TestClient(main.app) as client:
            assert client.get("/v1/health").status_code == 200
            booted.set()
            release.set()

    t = threading.Thread(target=boot, name="boot-under-test", daemon=True)
    t.start()
    try:
        assert entered.wait(timeout=10), "the boot never reached the reclaim"
        # The reclaim is still stuck; the app must already be serving.
        assert booted.wait(timeout=5), "the socket waited for the database"
    finally:
        release.set()  # never leave a boot wedged behind this test
        t.join(timeout=10)


def test_one_store_reconcile_does_not_wait_behind_the_other(monkeypatch):
    """The lessons reclaim is long — after its row update it walks the provider
    ledger over HTTP, or waits out a pool timeout on a cold lessons DB — and a store's
    create() barrier only holds while THAT store's reconcile is running. Run the
    reclaims in sequence and the second store is unguarded for the whole of the
    first: a rebuild submitted then is inserted, starts, and is swept as an orphan
    when its reconcile finally runs. So each store's reconcile must be underway
    while the other is still stuck."""
    release = threading.Event()
    lessons_entered = threading.Event()
    rebuilds_entered = threading.Event()

    def stuck_lesson_reclaim() -> int:
        lessons_entered.set()
        release.wait(timeout=30)
        return 0

    def rebuild_reclaim() -> int:
        rebuilds_entered.set()
        return 0

    monkeypatch.setattr(lesson_jobs, "reclaim_orphans", stuck_lesson_reclaim)
    monkeypatch.setattr(student_jobs, "reclaim_orphans", rebuild_reclaim)

    def boot() -> None:
        with TestClient(main.app) as client:
            assert client.get("/v1/health").status_code == 200
            release.wait(timeout=30)

    t = threading.Thread(target=boot, name="boot-under-test", daemon=True)
    t.start()
    try:
        assert lessons_entered.wait(timeout=10), "the boot never reached the reclaim"
        # The lessons reclaim is still stuck in its sweep; the rebuild store must
        # already be reconciling, not queued behind it.
        assert rebuilds_entered.wait(timeout=5), (
            "the rebuild reconcile waited for the lessons reconcile to finish"
        )
    finally:
        release.set()  # never leave a boot wedged behind this test
        t.join(timeout=10)


def _reconcile_pauses(monkeypatch, module, connect_owner, inside: threading.Event,
                      go: threading.Event) -> None:
    """Make the module's reconcile pause on its first connection — the moment it has
    decided nothing can be running — until the test says go."""
    real_connect = connect_owner.connect

    def pausing_connect(*a, **k):
        if threading.current_thread().name == "reclaim-under-test":
            inside.set()
            assert go.wait(timeout=10)
        return real_connect(*a, **k)

    monkeypatch.setattr(connect_owner, "connect", pausing_connect)


@pytest.mark.parametrize(
    "module, store_env, status_of",
    [
        (
            lesson_jobs,
            "TENTACLE_LESSONS_DB",
            lambda job_id: lesson_jobs.get(job_id).status,
        ),
        (
            student_jobs,
            "TENTACLE_STUDENT_DB",
            lambda job_id: student_jobs.get(job_id).status,
        ),
    ],
    ids=["lessons", "student"],
)
def test_a_job_submitted_during_the_reconcile_is_not_swept_with_the_orphans(
    pg_db, monkeypatch, module, store_env, status_of
):
    monkeypatch.setenv(store_env, pg_db)
    connect_owner = module.ldb if hasattr(module, "ldb") else module.store

    orphan = module.create(user_id=1)
    module.update(orphan.id, status=module.RUNNING)

    inside, go = threading.Event(), threading.Event()
    _reconcile_pauses(monkeypatch, module, connect_owner, inside, go)

    reclaimed: list[int] = []
    reclaim = threading.Thread(
        target=lambda: reclaimed.append(module.reclaim_orphans()),
        name="reclaim-under-test", daemon=True,
    )
    reclaim.start()
    assert inside.wait(timeout=10)

    # A request lands while the reconcile is still deciding which rows are dead.
    created: list = []
    submit = threading.Thread(target=lambda: created.append(module.create(user_id=2)), daemon=True)
    submit.start()
    time.sleep(0.3)
    # It must wait: an insert now would be marked "interrupted" by the reconcile.
    assert not created, "a job was created under a reconcile in progress"

    go.set()
    reclaim.join(timeout=10)
    submit.join(timeout=10)
    assert reclaimed == [1]  # the orphan, and only the orphan
    assert created
    assert status_of(created[0].id) == module.QUEUED
    assert status_of(orphan.id) == module.ERROR
