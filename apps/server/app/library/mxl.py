"""Read MusicXML out of a file, compressed (.mxl) or plain (.xml/.musicxml).

A ``.mxl`` is a zip whose ``META-INF/container.xml`` names the root score file.
This is the shared implementation used by both the library (serving corpus files)
and the OMR Audiveris engine (which also emits .mxl). Serving *uncompressed*
MusicXML keeps the frontend simple: OSMD's ``ScoreView`` fetches text and calls
``osmd.load(text)`` directly.
"""

from __future__ import annotations

import re
import zipfile
from pathlib import Path


def read_mxl(path: str | Path) -> str:
    """Extract the root MusicXML document text from a compressed .mxl zip."""
    with zipfile.ZipFile(path) as zf:
        root = "score.xml"
        try:
            container = zf.read("META-INF/container.xml").decode("utf-8")
            m = re.search(r'full-path="([^"]+)"', container)
            if m:
                root = m.group(1)
        except KeyError:
            pass
        names = zf.namelist()
        target = root if root in names else next(
            (
                n
                for n in names
                if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")
            ),
            None,
        )
        if target is None:
            raise ValueError(f"no MusicXML entry found in {path}")
        return zf.read(target).decode("utf-8")


def read_musicxml(path: str | Path) -> str:
    """Read MusicXML text from a .mxl (zip) or a plain .xml/.musicxml file."""
    p = Path(path)
    if p.suffix.lower() == ".mxl":
        return read_mxl(p)
    return p.read_text(encoding="utf-8")
