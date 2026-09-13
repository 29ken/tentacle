"""Letting go of one uploaded score must not cost the class its warm library.

The parsed-score memos pay off for library and built-in scores, which thirty devices
ask for again within seconds; an uploaded score lands at a unique temp path and has
to be let go when its request ends. With lru_cache the only way to let one entry go
was cache_clear(), which dropped every entry — so one pupil's "Get full report" on an
imported piece sent the other twenty-nine back through converter.parse under the
global lock, on every upload, for the whole lesson.
"""

from __future__ import annotations

import shutil
from pathlib import Path

from app.scoring import score_pipeline as sp

SCORES = Path(__file__).resolve().parent.parent / "scores"


def _count_parses(monkeypatch) -> list[str]:
    parsed: list[str] = []
    real = sp.converter.parse

    def counting(path, *a, **k):
        parsed.append(str(path))
        return real(path, *a, **k)

    monkeypatch.setattr(sp.converter, "parse", counting)
    return parsed


def test_forgetting_an_upload_leaves_the_library_score_warm(monkeypatch, tmp_path):
    sp.clear_parsed_score_cache()
    parsed = _count_parses(monkeypatch)
    library = str(SCORES / "twinkle.musicxml")
    upload = tmp_path / "tmpabc123.musicxml"
    shutil.copy(library, upload)

    sp.parse_score(library)
    sp.get_tempo_bpm(library)
    sp.parse_score(str(upload))
    assert parsed == [library, str(upload)]  # one parse each; the stages shared it

    # The upload's request is over: its temp path is never asked for again.
    sp.forget_parsed_score(upload)

    # The library score is still warm — no third parse — while the upload is gone.
    sp.parse_score(library)
    sp.get_tempo_bpm(library)
    assert parsed == [library, str(upload)]
    assert all(key[0] != str(upload) for memo in sp._SCORE_MEMOS for key in memo._data)
    assert any(key[0] == library for key in sp._parsed._data)


def test_the_memo_is_bounded_and_evicts_the_least_recently_used(monkeypatch, tmp_path):
    sp.clear_parsed_score_cache()
    monkeypatch.setattr(sp._parsed, "_max", 2)
    parsed = _count_parses(monkeypatch)
    paths = []
    for i in range(3):
        p = tmp_path / f"s{i}.musicxml"
        shutil.copy(SCORES / "twinkle.musicxml", p)
        paths.append(str(p))
    # Straight at the parse memo: the plain-data memos above it would answer a repeat
    # get_tempo_bpm themselves and never touch it.
    hit = lambda p: sp._parsed(p, sp._mtime(p))  # noqa: E731
    hit(paths[0])
    hit(paths[1])
    hit(paths[0])  # touch: 0 is now the most recent
    hit(paths[2])  # evicts 1
    assert [k[0] for k in sp._parsed._data] == [paths[0], paths[2]]
    assert len(parsed) == 3
    sp.clear_parsed_score_cache()
