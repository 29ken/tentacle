"""Derive a piece's **instrument** and **solo** category from the data we already have.

Two cheap, offline signals — no per-note analysis:

* **PDMX** ships ``n_tracks`` (part count) and ``tracks`` (dash-joined General MIDI
  *program numbers*, 0-based — ``0``=piano, ``40``=violin, ``42``=cello, ``52``=choir).
  So we read instrument + solo straight from the master CSV — no opening 222K files.
* Every other source has MusicXML text, so we parse its ``<part-list>``: instrument
  names + part count.

Caveat: GM program 0 (piano) is MuseScore's default when an uploader never set an
instrument, so "Piano" is over-represented in PDMX-derived data.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET

# Specific GM programs we want named precisely (the bowed-strings family matters most
# for a violin app); everything else falls back to its GM family below.
_GM_SPECIFIC = {
    6: "Harpsichord",
    40: "Violin", 41: "Viola", 42: "Cello", 43: "Contrabass",
    45: "Strings", 46: "Harp", 47: "Timpani",
    52: "Choir", 53: "Voice", 54: "Voice",
    56: "Trumpet", 57: "Trombone", 60: "Horn",
    65: "Saxophone", 68: "Oboe", 71: "Clarinet",
    73: "Flute", 74: "Recorder",
}


def gm_instrument_name(program: int) -> str:
    """General MIDI program number (0-127) -> a human instrument/family label."""
    if program in _GM_SPECIFIC:
        return _GM_SPECIFIC[program]
    for lo, hi, name in (
        (0, 7, "Piano"), (8, 15, "Mallet"), (16, 23, "Organ"), (24, 31, "Guitar"),
        (32, 39, "Bass"), (40, 51, "Strings"), (52, 55, "Voice"), (56, 63, "Brass"),
        (64, 71, "Reed"), (72, 79, "Flute"), (80, 103, "Synth"), (104, 111, "Ethnic"),
        (112, 119, "Percussion"), (120, 127, "Effects"),
    ):
        if lo <= program <= hi:
            return name
    return "Other"


def _join(names: list[str]) -> str | None:
    return ", ".join(names) or None


def from_pdmx_tracks(tracks: str | None, n_tracks: str | None) -> tuple[str | None, int | None]:
    """(instrument, is_solo) from PDMX's ``tracks`` (GM programs) + ``n_tracks`` columns."""
    names: list[str] = []
    for tok in str(tracks or "").split("-"):
        tok = tok.strip()
        if tok.isdigit():
            name = gm_instrument_name(int(tok))
            if name not in names:
                names.append(name)
    try:
        is_solo: int | None = 1 if int(str(n_tracks).strip()) == 1 else 0
    except (ValueError, TypeError):
        is_solo = 1 if len(names) == 1 else (0 if names else None)
    return _join(names), is_solo


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]  # strip any XML namespace


def _part_instrument(score_part: ET.Element) -> str | None:
    """Best instrument label for one <score-part>: instrument-name > part-name > GM program."""
    for want in ("instrument-name", "part-name"):
        for child in score_part.iter():
            if _local(child.tag) == want and (child.text or "").strip():
                return child.text.strip()
    for child in score_part.iter():
        if _local(child.tag) == "midi-program" and (child.text or "").strip():
            try:  # MusicXML midi-program is 1-128; GM table is 0-127
                return gm_instrument_name(int(child.text.strip()) - 1)
            except ValueError:
                return None
    return None


def from_musicxml(text: str) -> tuple[str | None, int]:
    """(instrument, part_count) parsed from a MusicXML document's <part-list>."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None, 0
    names: list[str] = []
    n_parts = 0
    for el in root.iter():
        if _local(el.tag) != "score-part":
            continue
        n_parts += 1
        name = _part_instrument(el)
        if name and name not in names:
            names.append(name)
    return _join(names), n_parts


def solo_flag(n_parts: int) -> int | None:
    """1 if a single part, 0 if more, None if unknown (no parts parsed)."""
    if n_parts <= 0:
        return None
    return 1 if n_parts == 1 else 0
