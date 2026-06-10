"""Turn any supported score file into MusicXML text.

MusicXML (`.musicxml`/`.xml`/`.mxl`) is read directly; other symbolic formats that
music21 understands (Humdrum `.krn`, ABC `.abc`, MEI `.mei`, MuseData `.md`) are
parsed and exported. Lets one provider serve a folder that mixes formats — so a
KernScores clone or an ABC collection works the same as a MusicXML repo.
"""

from __future__ import annotations

from pathlib import Path

from .mxl import read_musicxml

XML_EXTS = (".musicxml", ".xml", ".mxl")
CONVERTIBLE_EXTS = (".krn", ".abc", ".mei", ".md")
SUPPORTED_EXTS = XML_EXTS + CONVERTIBLE_EXTS


def to_musicxml(path: str | Path) -> str:
    """Read/convert a score file to uncompressed MusicXML text."""
    p = Path(path)
    if p.suffix.lower() in XML_EXTS:
        return read_musicxml(p)
    # music21 reads kern/abc/mei/musedata; default makeNotation builds measures.
    from music21 import converter

    score = converter.parse(str(p))
    out = Path(score.write("musicxml"))
    try:
        return out.read_text(encoding="utf-8")
    finally:
        out.unlink(missing_ok=True)
