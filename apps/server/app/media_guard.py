"""Keep ffmpeg/ffprobe from reading anything but the upload they were handed.

A "media file" can be a script rather than a recording: an HLS/M3U playlist, a
concat list, an image sequence or an SDP description name OTHER files for ffmpeg
to open on the uploader's behalf. Fed to an unauthenticated decode, that turns the
server's filesystem into a blind existence-and-timing oracle. A phone never records
one of those, so they are refused by what ffprobe says the container IS — before
ffmpeg is asked to decode it — and both tools are pinned to the ``file`` protocol so
nothing a container names can reach the network either.

Shared by every ffmpeg call site (scoring's decode, the lesson audio strip) so one
list of demuxers is maintained, not two that drift.
"""

from __future__ import annotations

import json
import subprocess
from typing import Any

# ffprobe reports `format_name` as a comma list of demuxer aliases, e.g.
# "mov,mp4,m4a,3gp,3g2,mj2". These are the demuxers that resolve references to other
# inputs instead of decoding the bytes they were given.
REFERENCING_DEMUXERS = frozenset(
    {
        "hls",
        "applehttp",
        "concat",
        "dash",
        "image2",
        "image2pipe",
        "sdp",
        "rtsp",
        "rtp",
        "mpjpeg",
        "ffmetadata",
        "avisynth",
        "vapoursynth",
    }
)

# The upload is a file on disk and nothing it names may leave that: `file` only.
# `crypto` and `data` are inert helpers some containers ask for. Passed as an INPUT
# option (before the path) on both ffprobe and ffmpeg.
PROTOCOL_WHITELIST = "file,crypto,data"


class UnsafeMediaError(ValueError):
    """The upload is a playlist/reference list, not a recording. Deliberately a
    distinct type: a decoder that falls back to another decoder on failure must NOT
    fall back on this one (librosa's audioread spawns its own, un-pinned ffmpeg)."""


# Text signatures that open a reference list: an M3U/HLS playlist, an ffconcat script,
# an SDP description, and anything XML — a DASH manifest (`<?xml …?><MPD`), a SMIL or
# XSPF playlist. Checked on the raw bytes BEFORE ffprobe runs, because probing a
# playlist is itself a nested open — ffprobe reads the segments to type them — and the
# point is that nothing named inside an upload is ever opened at all. No recording a
# phone makes starts with any of these (m4a "ftyp", RIFF, OggS, fLaC, ID3, ADTS, EBML),
# and no audio container starts with `<`: the `dash` demuxer was on the list below but
# had no signature here, so an .mpd reached ffprobe, which opened the segments it named
# to type them — exactly the nested open this net exists to prevent.
REFERENCE_SIGNATURES = (b"#EXTM3U", b"ffconcat version", b"v=0\r\n", b"v=0\n", b"<")


def looks_like_reference_list(head: bytes) -> bool:
    text = head.lstrip(b"\xef\xbb\xbf \t\r\n")
    return any(text.startswith(sig) for sig in REFERENCE_SIGNATURES)


def is_referencing_format(format_name: str | None) -> bool:
    if not format_name:
        return False
    return any(tok.strip().lower() in REFERENCING_DEMUXERS for tok in format_name.split(","))


def probe(path: str, timeout: float = 30.0) -> dict[str, Any]:
    """What ffprobe makes of ``path``: its `format` and the first audio stream, as the
    JSON dict ffprobe emits — ``{}`` when it cannot tell (or is not installed)."""
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "quiet",
                "-protocol_whitelist",
                PROTOCOL_WHITELIST,
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=sample_rate:format=format_name",
                "-of",
                "json",
                path,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return json.loads(proc.stdout or "{}")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {}


def ensure_not_referencing(info: dict[str, Any], what: str = "recording") -> None:
    """Raise ``UnsafeMediaError`` when a probe says the upload is a reference list."""
    name = (info.get("format") or {}).get("format_name")
    if is_referencing_format(name):
        raise UnsafeMediaError(f"{what} is a playlist or reference list ({name}), not audio")


def guard(path: str, what: str = "recording") -> dict[str, Any]:
    """Refuse a reference list at ``path``; otherwise return ffprobe's info for it.

    Two nets, in order: the byte signature (so a playlist is never even probed), then
    what ffprobe says the container is (for the demuxers with no text signature).
    Call this before any ffmpeg/ffprobe invocation on an upload.
    """
    try:
        with open(path, "rb") as f:
            head = f.read(512)
    except OSError:
        head = b""
    if looks_like_reference_list(head):
        raise UnsafeMediaError(f"{what} is a playlist or reference list, not audio")
    info = probe(path)
    ensure_not_referencing(info, what)
    return info
