"""Tests for the catalog quality scorer. Titles are real PDMX rows."""

from __future__ import annotations

import pytest

from app.library import junk


def _row(title="Sonata", composer="Bach", n_notes=500):
    return {"title": title, "composer": composer, "n_notes": n_notes}


def test_clean_row_has_no_reasons():
    assert junk.score_row(_row()).reasons == ()
    assert not junk.score_row(_row()).is_weak


@pytest.mark.parametrize(
    "row,reason",
    [
        (_row(composer=""), "no-composer"),
        (_row(composer="ifrim"), "composer-is-handle"),
        (_row(title="The Meme Suite"), "joke"),
        (_row(title="La Campanella but it is a videogame (kind of)"), "joke"),
        (_row(title="Alto's Adventure - Zen Mode BGM(WIP)"), "wip"),
        (_row(title="Titanium_SKKUO"), "filename-title"),
        (_row(title="Untitled Piece from Kingdom Hearts III"), "untitled"),
        (_row(n_notes=12), "too-short"),
        (_row(title="Clopo\u00c8\u009belul Moldova-Bucovina"), "mojibake"),
    ],
)
def test_reason_is_flagged(row, reason):
    assert reason in junk.score_row(row).reasons


def test_real_composer_name_is_not_a_handle():
    """The handle rule keys on shape, so a normal name must not trip it."""
    for name in ("Bach", "Chopin", "Niccolò Paganini", "J.S. Bach"):
        assert "composer-is-handle" not in junk.score_row(_row(composer=name)).reasons


def test_missing_composer_does_not_block_study():
    """A metadata gap is not a reason to withhold the music."""
    v = junk.score_row(_row(composer=""))
    assert v.is_weak and not v.blocks_study


def test_joke_and_stub_block_study():
    assert junk.score_row(_row(title="The Meme Suite")).blocks_study
    assert junk.score_row(_row(n_notes=12)).blocks_study


def test_zero_notes_is_unknown_not_short():
    """n_notes is absent on some sources; absent must not read as "empty"."""
    assert "too-short" not in junk.score_row(_row(n_notes=0)).reasons
    assert "too-short" not in junk.score_row({"title": "X", "composer": "Y"}).reasons


def test_report_counts_by_reason():
    rows = [_row(), _row(composer=""), _row(composer=""), _row(title="The Meme Suite")]
    assert junk.report(rows)["no-composer"] == 2
