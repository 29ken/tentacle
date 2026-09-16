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
import logging
import os
import re
import struct
import zipfile
import zlib

from fastapi import HTTPException, UploadFile

# Local-dev friendly default, env-tunable; the point is that a hosted deployment can
# never be handed an unbounded body, a zip bomb, or XML entity tricks.
MAX_SCORE_MB = int(os.environ.get("TENTACLE_MAX_SCORE_MB", "5"))

# How far a .mxl may decompress, as a multiple of the body ceiling. MusicXML is
# verbose text and compresses ~10:1, so a real score needs several times its
# upload size — but only several. This used to be 8x (40 MB), which was enough
# headroom to hide the note bomb below.
MAX_SCORE_UNZIP_RATIO = int(os.environ.get("TENTACLE_MAX_SCORE_UNZIP_RATIO", "4"))

# The real ceiling on parser work. Bytes are the wrong unit for what music21
# costs: `converter.parse` builds an object graph per note, measured at ~7.6 KB
# and ~0.04 ms each, so cost tracks the NOTE COUNT, not the file size. A 143 KB
# .mxl of nothing but minimal <note> elements decompresses to ~40 MB, passes
# every byte check, and asks music21 for ~410,000 objects — about 3 GB, on a task
# limited to 2. The container is OOM-killed mid-parse, and because the API
# container is Essential with DesiredCount 1, the whole service restarts: a full
# outage from one unauthenticated request, repeatable.
#
# Counting `<note` before parsing is O(bytes) and costs nothing next to the parse
# it guards. The bound is deliberately generous — six times the ~10,000 notes
# that library/api.py already calls "too big to grade" — so it can only ever
# refuse a score this app was never going to handle, while keeping the worst case
# at roughly 380 MB rather than several GB.
MAX_SCORE_NOTES = int(os.environ.get("TENTACLE_MAX_SCORE_NOTES", "60000"))

# `<note ` / `<note>` / `<note/>` but NOT `<notations>`, which is far more common
# than notes in some engravers' output and would make the count meaningless.
_NOTE_TAG = re.compile(rb"<note[\s/>]")

# A zip member is inflated and scanned in pieces of this size, never in full, so the
# bound below is on bytes that actually come out of the inflater, not on what the
# archive's headers say will. The longest token the scan looks for is `<!ENTITY`
# (8 bytes); a token split across two pieces is found by carrying this many bytes
# of the previous piece into the next.
_INFLATE_CHUNK = 1 << 20
_SCAN_TAIL = 7

# The local file header that precedes each member's compressed bytes: signature,
# version, flags, method, time, date, crc, compressed size, uncompressed size, then
# the lengths of the name and extra field that sit between the header and the data.
_LOCAL_HEADER = struct.Struct("<4s2B4HL2L2H")
_LOCAL_MAGIC = b"PK\x03\x04"


# An absolute filesystem path as it appears inside a third-party error message —
# quoted or bare, with the extension the temp file was written under.
_PATH_TOKEN = re.compile(r"'?(?:/[\w.\-]+){2,}'?")


def public_reason(exc: BaseException, log: str | None = None) -> str:
    """A third-party exception's message, fit to show an anonymous caller.

    The 400s on the upload routes are DELIBERATELY specific — "syntax error: line 1,
    column 0", "Root tag was 'foo'" — because a musician fixing an export needs to know
    what was wrong, where the generic 500 says only that something was. But music21,
    soundfile and ffmpeg put the file they were given into the message ("Error
    opening '/tmp/tmpab12cd.musicxml'"), and that file is the server's own temp path:
    its layout and naming, offered to whoever cares to send a broken upload. Keep the
    reason, drop the paths, cap the length; the whole message goes to the log when a
    ``log`` line is given, so nothing is lost to whoever has to debug it.
    """
    if log:
        logging.getLogger("tentacle").info("%s: %s: %s", log, type(exc).__name__, exc)
    text = _PATH_TOKEN.sub("the file", str(exc)).strip()
    if len(text) > 200:
        text = text[:197] + "…"
    return text or type(exc).__name__


def score_temp_suffix(data: bytes) -> str:
    """The suffix an uploaded score is written to disk with, from its BYTES.

    music21 picks its parser by file extension, and the only extension an upload
    could otherwise supply is the client's own filename — so a body named `x.mid`
    (or .abc, .krn, .capx) would be handed to the MIDI (ABC, Humdrum, Capella)
    parser, none of which the note-count guard in check_score_payload knows how to
    bound: a MIDI file has no `<note` tags and is not a zip, so every check passes
    and the parser is free to build an unbounded object graph. A compressed
    MusicXML is a zip and gets .mxl; everything else is treated as plain MusicXML
    text, which a non-XML body fails fast and cheaply inside the XML parser.
    """
    return ".mxl" if data.startswith(b"PK") else ".musicxml"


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

    Bytes are not the only budget: bound the NOTE COUNT too, because that is what
    the parser's memory actually tracks (see MAX_SCORE_NOTES).
    """
    entity_msg = f"{what} contains XML entity definitions, which aren't accepted"
    too_many = (
        f"{what} has too many notes to process (limit {MAX_SCORE_NOTES:,})"
    )
    # Scan the WHOLE payload, not a prefix: a leading comment can push the
    # <!ENTITY past any bounded scan and still expand (billion-laughs). A bare
    # <!DOCTYPE (which legitimate MusicXML carries, pointing at partwise.dtd) is
    # harmless without entity definitions, so we reject only <!ENTITY.
    if data.startswith(b"PK"):
        cap = MAX_SCORE_MB * 1024 * 1024 * MAX_SCORE_UNZIP_RATIO
        too_big = HTTPException(status_code=413, detail=f"{what} decompresses too large")
        corrupt = HTTPException(status_code=400, detail=f"couldn't read {what} — corrupt .mxl?")
        buf = io.BytesIO(data)
        try:
            with zipfile.ZipFile(buf) as zf:
                infos = zf.infolist()
                # The declared sizes are a cheap first refusal, nothing more: they
                # come from the archive's own central directory, i.e. from the
                # uploader. The real bound is the walk below.
                if sum(i.file_size for i in infos) > cap:
                    raise too_big
                # Scan EVERY member, not just .xml-named ones. read_mxl extracts
                # whatever META-INF/container.xml points its `full-path` at — which
                # can be a member with any name (e.g. score.dat) — so filtering by
                # extension here let a payload smuggle <!ENTITY past the guard in a
                # member that the parser would then read.
                #
                # Count notes across the members for the same reason: the one that
                # gets parsed is whichever container.xml names, so bounding only a
                # member we guessed at would bound the wrong one.
                #
                # And never inflate a member in one piece — not here, and not by
                # trusting the header enough to let the parser do it. ZipFile.read
                # hands the WHOLE compressed member to zlib and only afterwards cuts
                # the result down to the declared file_size, so a 1 MB member whose
                # header claims ten bytes still costs its full gigabyte of zeros
                # before the claim is applied: a one-request OOM on the 2 GB task,
                # with `sum(file_size)` above reading a cheerful 10. Walking the raw
                # deflate stream ourselves, a bounded piece at a time, measures what
                # actually comes out; once that is known to fit under the cap, the
                # whole-member reads that read_mxl and music21 do afterwards are
                # bounded by the same number, whatever the headers say.
                notes = 0
                total = 0
                for info in infos:
                    tail = b""
                    for chunk in _inflate_member(buf, info, corrupt):
                        total += len(chunk)
                        if total > cap:
                            raise too_big
                        scan = tail + chunk
                        if b"<!ENTITY" in scan:
                            raise HTTPException(status_code=400, detail=entity_msg)
                        # A tag starting inside the final _SCAN_TAIL bytes may be cut
                        # off here; it is counted on the next round, when those bytes
                        # lead the scan, or in the flush below after the last piece.
                        edge = len(scan) - _SCAN_TAIL
                        notes += sum(1 for m in _NOTE_TAG.finditer(scan) if m.start() < edge)
                        tail = scan[-_SCAN_TAIL:]
                    notes += sum(1 for _ in _NOTE_TAG.finditer(tail))
                    if notes > MAX_SCORE_NOTES:
                        raise HTTPException(status_code=413, detail=too_many)
        except (zipfile.BadZipFile, zlib.error):
            raise corrupt
        return
    if b"<!ENTITY" in data:
        raise HTTPException(status_code=400, detail=entity_msg)
    if len(_NOTE_TAG.findall(data)) > MAX_SCORE_NOTES:
        raise HTTPException(status_code=413, detail=too_many)


def _inflate_member(buf: io.BytesIO, info: zipfile.ZipInfo, corrupt: HTTPException):
    """Yield a zip member's inflated bytes in pieces of at most _INFLATE_CHUNK.

    Deliberately not ZipFile.open(): that reader stops at the header's declared
    file_size, so it cannot see past a lie, and ZipFile.read() inflates the whole
    member before applying it. This walks the compressed bytes that actually follow
    the member's local header and asks zlib for at most one piece at a time, so
    what a member really inflates to is measured, never believed.
    """
    buf.seek(info.header_offset)
    header = buf.read(_LOCAL_HEADER.size)
    if len(header) != _LOCAL_HEADER.size or not header.startswith(_LOCAL_MAGIC):
        raise corrupt
    fields = _LOCAL_HEADER.unpack(header)
    buf.seek(fields[10] + fields[11], io.SEEK_CUR)  # past the name and the extra field
    if info.compress_type == zipfile.ZIP_STORED:
        # Stored bytes inflate to themselves, so the body ceiling already bounds
        # them; still hand them out in pieces so the scan's memory shape is the same.
        left = info.compress_size
        while left > 0:
            piece = buf.read(min(left, _INFLATE_CHUNK))
            if not piece:
                break
            left -= len(piece)
            yield piece
        return
    if info.compress_type != zipfile.ZIP_DEFLATED:
        # No MusicXML engraver writes bzip2 or lzma members, and the point of the
        # walk is a bound this module understands; refuse rather than guess.
        raise HTTPException(
            status_code=400, detail="that .mxl uses a compression this server doesn't accept"
        )
    inflater = zlib.decompressobj(-zlib.MAX_WBITS)
    left = info.compress_size
    pending = b""
    while True:
        if not pending and left > 0:
            pending = buf.read(min(left, _INFLATE_CHUNK))
            left -= len(pending)
        if not pending:
            break
        piece = inflater.decompress(pending, _INFLATE_CHUNK)
        pending = inflater.unconsumed_tail
        if piece:
            yield piece
        if inflater.eof:
            break
    # zlib may hold a little output back past max_length; drain it in pieces too.
    while True:
        piece = inflater.decompress(b"", _INFLATE_CHUNK)
        if not piece:
            break
        yield piece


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
            raise HTTPException(
                status_code=400,
                detail=f"couldn't read {what} — corrupt .mxl? ({public_reason(e, 'read_mxl')})",
            )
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
