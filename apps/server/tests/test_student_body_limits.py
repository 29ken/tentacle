"""POST /student/sessions and PUT /student/learning-profile body bounds.

Pydantic/dependency level, so these run without a Postgres DSN. The point of the
fix is that a COUNT cap on `analyses` is not a SIZE cap: `payload`, `summary`,
`piece` and `metadata` are all free-form dicts, so twenty analyses each under any
per-field limit could still add up without bound.
"""

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.student.api import (
    MAX_ANALYSES,
    MAX_DOCUMENT_BYTES,
    MAX_PROFILE_BYTES,
    MAX_SESSION_BYTES,
    AnalysisIn,
    EventIn,
    GoalIn,
    LearningProfileIn,
    NoteIn,
    SessionIn,
    bounded_body,
)


def _blob(approx_bytes: int) -> dict:
    """A dict whose JSON is at least `approx_bytes` long."""
    return {"padding": "x" * approx_bytes}


class _Req:
    def __init__(self, headers):
        self.headers = headers


def test_ordinary_session_is_accepted():
    s = SessionIn(duration_minutes=20, piece={"title": "Caprice No. 24"},
                  analyses=[AnalysisIn(payload={"notes": [1, 2, 3]})])
    assert s.duration_minutes == 20
    assert len(s.analyses) == 1


def test_the_analyses_count_cap_still_applies():
    with pytest.raises(ValidationError):
        SessionIn(analyses=[AnalysisIn() for _ in range(MAX_ANALYSES + 1)])


def test_one_oversized_payload_is_rejected():
    with pytest.raises(ValidationError) as e:
        SessionIn(analyses=[AnalysisIn(payload=_blob(MAX_SESSION_BYTES + 1))])
    assert "too large" in str(e.value)


def test_analyses_under_a_per_field_limit_cannot_add_up():
    # The regression this guards. Each analysis here is comfortably under the cap
    # on its own; twenty of them are not. A per-field check would let this through.
    big = _blob(MAX_SESSION_BYTES // 4)
    with pytest.raises(ValidationError) as e:
        SessionIn(analyses=[AnalysisIn(payload=big) for _ in range(MAX_ANALYSES)])
    assert "too large" in str(e.value)


@pytest.mark.parametrize("field", ["piece", "metadata"])
def test_the_other_free_form_dicts_count_too(field):
    with pytest.raises(ValidationError):
        SessionIn(**{field: _blob(MAX_SESSION_BYTES + 1)})


def test_the_source_tag_is_bounded_on_its_own():
    # The whole-body cap does not bound `source` in effect: the fold keys the
    # per-account stats row on it verbatim, so a unique multi-MB tag per session
    # (each body under the cap) grew that one row by as much per ingest — and
    # every /student/* read parses it.
    assert SessionIn(source="karaoke").source == "karaoke"
    with pytest.raises(ValidationError):
        SessionIn(source="s" * 41)


def test_content_length_is_refused_before_the_body_is_parsed():
    # The model-level cap runs only after FastAPI has parsed the JSON, which is
    # itself the expensive part. This is the guard that stops the read.
    with pytest.raises(HTTPException) as e:
        bounded_body(_Req({"content-length": str(MAX_SESSION_BYTES + 1)}))
    assert e.value.status_code == 413


def test_a_normal_content_length_passes():
    assert bounded_body(_Req({"content-length": "4096"})) is None


def test_a_missing_or_unparseable_content_length_falls_through():
    # Chunked uploads advertise no length; they are caught by the model cap.
    assert bounded_body(_Req({})) is None
    assert bounded_body(_Req({"content-length": "not-a-number"})) is None


# --- the learning profile ----------------------------------------------------
# Worse placed than a session: the profile is stored as ONE row and re-read and
# re-parsed by store.get_meta on every /student/model, /skills, /diagnosis, /plan
# and /progress, so an oversized one is a standing tax on the account rather than
# a single expensive request. (put_meta replaces the column wholesale, so a second
# small PUT does clear one — but nothing tells the student their model pages have
# gone slow, or why.)


def test_an_ordinary_learning_profile_is_accepted():
    p = LearningProfileIn(instrument="violin", level="beginner",
                          practice_days=["mon", "wed", "fri"],
                          interests=["baroque"], notes="hates slow practice")
    assert p.level == "beginner"


def test_the_open_extras_dict_cannot_be_unbounded():
    # `extras` is the extension point future engines write through, so it has no
    # per-field limit of its own to lean on — the whole-body cap is the only bound.
    with pytest.raises(ValidationError) as e:
        LearningProfileIn(extras={"x": "y" * (MAX_PROFILE_BYTES + 1)})
    assert "too large" in str(e.value)


def test_the_free_text_and_list_fields_are_bounded_too():
    with pytest.raises(ValidationError):
        LearningProfileIn(notes="n" * 4001)
    with pytest.raises(ValidationError):
        LearningProfileIn(practice_days=["mon"] * 8)      # a week has seven days
    with pytest.raises(ValidationError):
        LearningProfileIn(interests=["x"] * 51)
    with pytest.raises(ValidationError) as e:
        LearningProfileIn(interests=["i" * (MAX_PROFILE_BYTES // 10)] * 50)
    assert "too large" in str(e.value)     # short list, unbounded items


# --- goals, events, notes ------------------------------------------------------
# The profile's shape multiplied by row count: each carries an open `target` dict
# or `tags` list beside its bounded text, each is stored whole in its own row, and
# goals and events are read and parsed on every model load. A POST is a new row,
# so per-field limits on the text left the one open field — and the number of
# rows — as the whole exposure.


def test_ordinary_documents_are_accepted():
    g = GoalIn(title="Focus: shifting", kind="skill", target={"skill_id": "shifting"})
    assert g.target == {"skill_id": "shifting"}
    e = EventIn(kind="commitment", title="Lesson", starts_on="2026-09-14", weekday=0,
                target={"teacher": "Ms. Park"})
    assert e.weekday == 0
    n = NoteIn(text="Watch the bow arm.", tags=["bowing", "posture"], pinned=True)
    assert n.tags == ["bowing", "posture"]


@pytest.mark.parametrize("make", [
    lambda: GoalIn(title="t", target=_blob(MAX_DOCUMENT_BYTES + 1)),
    lambda: EventIn(title="t", starts_on="2026-09-14", target=_blob(MAX_DOCUMENT_BYTES + 1)),
    lambda: NoteIn(text="t", tags=["x" * (MAX_DOCUMENT_BYTES + 1)]),
])
def test_the_open_field_on_each_document_is_bounded(make):
    with pytest.raises(ValidationError) as e:
        make()
    assert "too large" in str(e.value)


def test_a_note_cannot_carry_unbounded_tags():
    # The list is short AND the whole body is capped, so neither many tags nor a
    # few enormous ones get through.
    with pytest.raises(ValidationError):
        NoteIn(text="t", tags=["x"] * 21)
    with pytest.raises(ValidationError) as e:
        NoteIn(text="t", tags=["y" * (MAX_DOCUMENT_BYTES // 10)] * 20)
    assert "too large" in str(e.value)
