"""PATCH /me assembles its UPDATE from field names; the names are allow-listed on
purpose, not by the accident of the model dropping unknown keys. No DB needed."""

from __future__ import annotations

from app.community._shared import ProfileEdit
from app.community.profile import EDITABLE_PROFILE_COLUMNS, editable_profile_fields


def test_only_the_listed_columns_come_back():
    edit = ProfileEdit(display_name="Anna", bio="hi", instrument="violin", avatar="")
    assert editable_profile_fields(edit) == {
        "display_name": "Anna",
        "bio": "hi",
        "instrument": "violin",
        "avatar": "",
    }


def test_omitted_fields_are_not_written():
    assert editable_profile_fields(ProfileEdit(bio="hi")) == {"bio": "hi"}


def test_featured_badges_never_enter_the_column_list():
    # A JSON column with its own validation path in edit_me(), not a plain text one.
    assert editable_profile_fields(ProfileEdit(featured_badges=["a"])) == {}
    assert "featured_badges" not in EDITABLE_PROFILE_COLUMNS


def test_the_model_cannot_grow_a_writable_column_unnoticed():
    # Every model field is either listed here or handled by name in edit_me(). A new
    # field on ProfileEdit has to be added to one of the two — this is the reminder.
    handled_elsewhere = {"featured_badges"}
    assert set(ProfileEdit.model_fields) == EDITABLE_PROFILE_COLUMNS | handled_elsewhere
