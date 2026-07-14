"""Instrument samples for the Listen preview.

The preview used to be a hand-rolled subtractive synth — two detuned sawtooth oscillators
and a burst of bow noise — which sounds like a synthesizer imitating a violin, and like
nothing at all when the piece is for piano. Real notes need real recordings.

These are served from the API rather than a CDN on purpose: iOS's WKWebView rejects
CloudFront's wildcard CORS (the same thing that forced the MusicXML fetch onto the API
path), and the samples are small enough to ride along in the server image.

Only a PITCH GRID is shipped — one sample every 3 semitones. The client resamples to the
neighbouring semitones by playback rate, so ±1 semitone of shift covers everything while a
full 88-key set would be ~4× the bytes for no audible gain.
"""

from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

router = APIRouter(prefix="/audio", tags=["audio"])

SAMPLES_DIR = Path(__file__).parent / "samples"

# The instruments we ship samples for. Anything else falls back to the synth client-side.
INSTRUMENTS = ("piano", "violin")

# A sample file name is a note like "C4", "Eb3" — nothing else may reach the filesystem.
_ALLOWED = set("ABCDEFG") | {"b", "#"} | set("0123456789")


@router.get("/samples")
def list_samples() -> dict:
    """Which instruments have samples, and which notes each ships.

    The client asks once, then knows the grid it can resample from — so it never has to
    guess a URL and 404 mid-phrase.
    """
    out: dict[str, list[str]] = {}
    for inst in INSTRUMENTS:
        d = SAMPLES_DIR / inst
        if d.is_dir():
            out[inst] = sorted(p.stem for p in d.glob("*.mp3"))
    return {"instruments": out}


@router.get("/samples/{instrument}/{note}.mp3")
def get_sample(instrument: str, note: str) -> FileResponse:
    """One recorded note. Immutable, so it caches hard — a piece re-listened costs nothing."""
    if instrument not in INSTRUMENTS:
        raise HTTPException(404, "no samples for that instrument")
    # Path traversal guard: the note is interpolated into a filesystem path, so it is
    # whitelisted rather than merely escaped ("../../etc/passwd" must never resolve).
    if not note or len(note) > 4 or not set(note) <= _ALLOWED:
        raise HTTPException(404, "not a note")

    path = SAMPLES_DIR / instrument / f"{note}.mp3"
    if not path.is_file():
        raise HTTPException(404, "no sample for that note")
    return FileResponse(
        path,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )
