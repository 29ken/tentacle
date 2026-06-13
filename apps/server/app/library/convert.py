"""Turn any supported score file into MusicXML text.

MusicXML (`.musicxml`/`.xml`/`.mxl`) is read directly; other symbolic formats that
music21 understands (Humdrum `.krn`, ABC `.abc`, MEI `.mei`, MuseData `.md`) are
parsed and exported. Lets one provider serve a folder that mixes formats — so a
KernScores clone or an ABC collection works the same as a MusicXML repo.
"""

from __future__ import annotations

import hashlib
import tempfile
from pathlib import Path

from .mxl import read_musicxml

XML_EXTS = (".musicxml", ".xml", ".mxl")
CONVERTIBLE_EXTS = (".krn", ".abc", ".mei", ".md")
SUPPORTED_EXTS = XML_EXTS + CONVERTIBLE_EXTS

# Converting kern/abc/etc. through music21 costs hundreds of ms per fetch, and
# library files only change on re-ingest — cache converted text on disk keyed by
# absolute path + mtime + size (a changed file converts fresh automatically).
_CACHE_DIR = Path(tempfile.gettempdir()) / "tentacle-musicxml-cache"


def to_musicxml(path: str | Path) -> str:
    """Read/convert a score file to uncompressed MusicXML text."""
    p = Path(path)
    if p.suffix.lower() in XML_EXTS:
        return read_musicxml(p)

    cache_file: Path | None = None
    try:
        st = p.stat()
        key = hashlib.sha1(f"{p.resolve()}|{st.st_mtime_ns}|{st.st_size}".encode()).hexdigest()
        cache_file = _CACHE_DIR / f"{key}.musicxml"
        if cache_file.exists():
            return cache_file.read_text(encoding="utf-8")
    except OSError:
        cache_file = None

    # music21 reads kern/abc/mei/musedata; default makeNotation builds measures.
    from music21 import converter

    score = converter.parse(str(p))
    out = Path(score.write("musicxml"))
    try:
        text = out.read_text(encoding="utf-8")
    finally:
        out.unlink(missing_ok=True)

    if cache_file is not None:
        try:
            _CACHE_DIR.mkdir(parents=True, exist_ok=True)
            tmp = cache_file.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8")
            tmp.replace(cache_file)  # atomic: readers never see a partial file
        except OSError:
            pass
    return text
