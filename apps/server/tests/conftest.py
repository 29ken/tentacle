import io
from pathlib import Path

import pytest
from PIL import Image

TESTDATA = Path(__file__).resolve().parent.parent / "testdata" / "omr"


@pytest.fixture(autouse=True)
def _hermetic(monkeypatch):
    """Keep the suite offline: no Claude API, no live IMSLP HTTP.

    Tests that exercise repair inject a fake client; the IMSLP tests set their own
    fetch_json mock (which overrides this stub). Everything else must hit no network.
    """
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
    # Default IMSLP search to an empty response so the "all sources" merge never
    # makes a real HTTP call unless a test explicitly mocks it.
    monkeypatch.setattr(
        "app.library.providers.imslp.fetch_json",
        lambda *a, **k: {"query": {"search": [], "searchinfo": {"totalhits": 0}}},
    )


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    """The community rate limiter is per-process module state; wipe it between
    tests so one test's login/register attempts don't trip the next test's limit."""
    from app.community import api

    api._reset_rate_limits()
    yield
    api._reset_rate_limits()


@pytest.fixture(scope="session")
def truth_xml() -> str:
    return (TESTDATA / "scale_c_major.musicxml").read_text(encoding="utf-8")


@pytest.fixture(scope="session")
def errors_xml() -> str:
    return (TESTDATA / "scale_c_major_errors.musicxml").read_text(encoding="utf-8")


@pytest.fixture(scope="session")
def tiny_png_bytes() -> bytes:
    """A real (if blank) PNG — the pipeline now preprocesses input for real."""
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), "white").save(buf, "PNG")
    return buf.getvalue()


@pytest.fixture
def tiny_png_path(tmp_path, tiny_png_bytes) -> str:
    p = tmp_path / "tiny.png"
    p.write_bytes(tiny_png_bytes)
    return str(p)


@pytest.fixture()
def pg_db(monkeypatch):
    """Point the community + analytics data layers at a throwaway Postgres schema.

    The community/analytics stores run on Postgres, so their tests need a live DB.
    Set ``TENTACLE_TEST_PG`` to a base DSN (a scratch database you don't mind being
    wiped); each test that uses this fixture gets an empty ``public`` schema. When
    the env var is unset the DB-backed tests skip, so the rest of the suite still
    runs without Postgres.
    """
    import os

    import psycopg

    from app import db_pg

    dsn = os.environ.get("TENTACLE_TEST_PG")
    if not dsn:
        pytest.skip("set TENTACLE_TEST_PG to a Postgres DSN to run the community/analytics tests")
    with psycopg.connect(dsn, autocommit=True) as c:
        c.execute("DROP SCHEMA IF EXISTS public CASCADE")
        c.execute("CREATE SCHEMA public")
    db_pg.reset_init_cache()  # forget "schema already created" so connect() rebuilds it
    monkeypatch.setenv("TENTACLE_COMMUNITY_DB", dsn)
    monkeypatch.setenv("TENTACLE_ANALYTICS_DB", dsn)
    return dsn
