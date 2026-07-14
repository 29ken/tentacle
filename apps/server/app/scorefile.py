"""Shared guards for accepting a score file from an untrusted client.

These used to live in ``main.py``, which was fine while /analyze and /score/notes
were the only routes taking an upload. The library's import endpoint needs exactly
the same checks — and ``library/api.py`` cannot import ``main`` (``main`` imports
the library router; that's a cycle). Duplicating a *security* control so two copies
can drift apart is the worst of the three options, so it lives here and both import
it.

Nothing here parses the XML. It only decides whether the bytes are safe to hand to
a parser at all — music21 sits on the stdlib XML parsers, which the Python docs say
are not hardened against malicious input.
"""

from __future__ import annotations

import io
import os
import re
import zipfile

from fastapi import HTTPException, UploadFile

# Local-dev friendly default, env-tunable; the point is that a hosted deployment can
# never be handed an unbounded body, a zip bomb, or XML entity tricks.
MAX_SCORE_MB = int(os.environ.get("TENTACLE_MAX_SCORE_MB", "5"))


def read_upload(up: UploadFile, max_mb: int, what: str) -> bytes:
    """Read an upload into memory, refusing anything over ``max_mb``."""
    data = up.file.read(max_mb * 1024 * 1024 + 1)
    if len(data) > max_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"{what} too large (max {max_mb} MB)")
    return data


def check_score_payload(data: bytes, what: str = "score") -> None:
    """Reject hostile MusicXML before it reaches any XML parser.

    Entity definitions enable billion-laughs / XXE; no real-world MusicXML
    defines entities, so their presence is grounds for rejection. For .mxl
    (zip) containers, also bound the decompressed size (zip bombs).
    """
    entity_msg = f"{what} contains XML entity definitions, which aren't accepted"
    # Scan the WHOLE payload, not a prefix: a leading comment can push the
    # <!ENTITY past any bounded scan and still expand (billion-laughs). A bare
    # <!DOCTYPE (which legitimate MusicXML carries, pointing at partwise.dtd) is
    # harmless without entity definitions, so we reject only <!ENTITY.
    if data.startswith(b"PK"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                infos = zf.infolist()
                if sum(i.file_size for i in infos) > MAX_SCORE_MB * 1024 * 1024 * 8:
                    raise HTTPException(status_code=413, detail=f"{what} decompresses too large")
                # Scan EVERY member, not just .xml-named ones. read_mxl extracts
                # whatever META-INF/container.xml points its `full-path` at — which
                # can be a member with any name (e.g. score.dat) — so filtering by
                # extension here let a payload smuggle <!ENTITY past the guard in a
                # member that the parser would then read.
                for info in infos:
                    if b"<!ENTITY" in zf.read(info.filename):
                        raise HTTPException(status_code=400, detail=entity_msg)
        except zipfile.BadZipFile:
            raise HTTPException(status_code=400, detail=f"couldn't read {what} — corrupt .mxl?")
        return
    if b"<!ENTITY" in data:
        raise HTTPException(status_code=400, detail=entity_msg)


def to_musicxml_text(data: bytes, what: str = "score") -> str:
    """Uncompressed MusicXML text from an upload — .mxl (zip) or plain .xml.

    Call ``check_score_payload`` FIRST: this decompresses, and the zip-bomb bound
    lives there. Storing (and serving) the uncompressed text is what the rest of the
    library already does — OSMD's ScoreView fetches text and calls osmd.load(text).
    """
    if data.startswith(b"PK"):
        try:
            # read_mxl takes a path OR a file-like; a zip's central directory is at the
            # end, so it needs the seekable buffer, not a stream.
            from .library.mxl import read_mxl

            text = read_mxl(io.BytesIO(data))
        except (zipfile.BadZipFile, ValueError, KeyError, UnicodeDecodeError) as e:
            raise HTTPException(status_code=400, detail=f"couldn't read {what} — corrupt .mxl? ({e})")
    else:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(status_code=400, detail=f"{what} isn't UTF-8 text or a .mxl archive")
    # Cheap shape check so a .pdf/.jpg renamed .musicxml — or a .mxl whose rootfile
    # is junk — fails here with a clear message, rather than deep inside a parser
    # (or worse, stored and failing later on someone else's device). Applies to the
    # .mxl path too: a valid zip can still hold a non-score member.
    if not re.search(r"<\s*score-(partwise|timewise)", text, re.IGNORECASE):
        raise HTTPException(
            status_code=400,
            detail=f"that doesn't look like MusicXML — no <score-partwise> element in the {what}",
        )
    return text
