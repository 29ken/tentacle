"""Vision OMR engine — the "AI reads the page" method (Phase 1, primary engine).

This is the approach the commercial tools (ACE Studio et al.) use: a strong
deep-learning model looks at the *actual page image* and transcribes it. We can't
copy their proprietary, custom-trained model, but we replicate the *method* with
the strongest general model we can call — Claude Opus 4.8, which has high-res
vision — as the PRIMARY OMR engine. oemer + Audiveris then run as cross-checks /
grounding (see reconcile.py), and disagreements + rule violations flow to the
review step.

Why this beats the old setup: the previous "AI" layer (repair.py) never saw the
image — it guessed plausible notes from neighbouring measures. Here Claude reads
the pixels, which is what actually makes AI OMR accurate.

Output is a structured per-measure transcription (validated by the SDK against a
JSON schema), which we build into MusicXML deterministically with music21 — far
more robust than asking the model to emit raw MusicXML.

Scope (v1): monophonic single-staff string music (Tentacle's target), one part.
The model sees the preprocessed page (deskewed/denoised). Multi-part / very dense
orchestral scores are a later refinement. Needs ANTHROPIC_API_KEY; ``available()``
is False without it, so the ensemble falls back to oemer/Audiveris.
"""

from __future__ import annotations

import base64
import json
import logging
import os

from music21 import clef, key, meter
from music21.chord import Chord
from music21.note import Note, Rest
from music21.stream import Measure, Part, Score

from .engines import EngineUnavailableError, OmrEngineError, OmrResult, ProgressCallback
from .musicxml import normalize

log = logging.getLogger("tentacle.omr")

DEFAULT_VISION_MODEL = os.environ.get("TENTACLE_OMR_VISION_MODEL", "claude-opus-4-8")

# Detected clef -> music21 clef class + a representative string part name. The
# model reports the clef it read; we notate the transcription in that clef
# instead of forcing treble (which would bury a cello/bass line under ledger
# lines). Pitches are already absolute MIDI, so the clef only affects notation.
_CLEF_OBJ = {
    "treble": clef.TrebleClef,
    "alto": clef.AltoClef,
    "bass": clef.BassClef,
    "tenor": clef.TenorClef,
}
_CLEF_PART = {"treble": "Violin", "alto": "Viola", "bass": "Cello", "tenor": "Cello"}

# Schema the model's structured output must satisfy: the score as parts → measures
# → notes. Each note is a list of MIDI ``pitches`` (one = single note, two+ = a
# double stop/chord, empty = a rest) plus a ``duration_ql`` (quarter = 1.0).
_VISION_SCHEMA = {
    "type": "object",
    "properties": {
        "time_signature": {"type": "string"},          # e.g. "4/4", "3/4", "6/8"
        "key_sharps": {"type": "integer"},              # -7..7 (negative = flats)
        "clef": {"type": "string", "enum": ["treble", "alto", "bass", "tenor"]},
        "has_pickup": {"type": "boolean"},              # anacrusis / partial first bar
        "measures": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "notes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                # MIDI pitches sounding together: [] = rest, one =
                                # single note, two+ = double stop / chord.
                                "pitches": {"type": "array", "items": {"type": "integer"}},
                                "duration_ql": {"type": "number"},
                            },
                            "required": ["pitches", "duration_ql"],
                            "additionalProperties": False,
                        },
                    }
                },
                "required": ["notes"],
                "additionalProperties": False,
            },
        },
        "confidence": {"type": "number"},
    },
    "required": ["time_signature", "key_sharps", "clef", "has_pickup", "measures", "confidence"],
    "additionalProperties": False,
}

_SYSTEM = (
    "You are a precise optical music recognition (OMR) engine for single-staff "
    "string-instrument sheet music (violin, viola, cello, or double bass), which may "
    "include double stops (two notes played together). The staff may be written in "
    "treble, alto, bass, or tenor clef — FIRST identify the clef, report it as `clef`, "
    "and read every pitch relative to it (a mis-read clef shifts the whole line by a "
    "third, sixth, or octave). Read the score in the image and transcribe EVERY measure "
    "exactly as printed. For each event give `pitches` — the list of MIDI numbers "
    "sounding together (middle C = 60; account for the clef, key signature, and any "
    "accidentals, which persist to the end of the measure they appear in) — and `duration_ql` in "
    "quarterLengths (whole=4.0, half=2.0, quarter=1.0, eighth=0.5, sixteenth=0.25; a dot "
    "adds half, so a dotted quarter=1.5). Use ONE pitch for a normal note, TWO OR MORE "
    "(low to high) for a double stop or chord, and an EMPTY list for a rest. Each "
    "measure's durations must sum to the time signature's beat capacity (except a "
    "pickup/anacrusis). Ignore lyrics, dynamics, fingerings, and bowings. Do not invent "
    "or omit notes — accuracy to the page is the only goal."
)

_INSTRUCTION = (
    "Transcribe this sheet music to the structured format. Read left-to-right, "
    "top-to-bottom across all systems and pages. Return one entry in `measures` per "
    "printed measure, in order."
)


def _media_type(path: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    return {
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".gif": "image/gif", ".webp": "image/webp",
    }.get(ext, "image/png")


def _note_pitches(n: dict) -> list[int]:
    """MIDI pitches of a transcribed event: new ``pitches`` list, or legacy ``midi``.

    Empty list => rest. Accepting the old single-``midi`` shape keeps any cached
    transcription / older prompt working.
    """
    if n.get("pitches") is not None and "pitches" in n:
        return [int(p) for p in n["pitches"]]
    midi = n.get("midi")
    return [] if midi is None else [int(midi)]


def build_musicxml(transcription: dict) -> str:
    """Turn a validated vision transcription into canonical MusicXML (music21).

    Single pitch => Note, two or more => Chord (double stop), none => Rest.
    """
    score = Score()
    part = Part()
    clef_name = (transcription.get("clef") or "treble").lower()
    clef_cls = _CLEF_OBJ.get(clef_name, clef.TrebleClef)
    part.partName = _CLEF_PART.get(clef_name, "Violin")

    ts_str = transcription.get("time_signature") or "4/4"
    sharps = int(transcription.get("key_sharps") or 0)
    measures = transcription.get("measures") or []

    for i, m in enumerate(measures):
        measure = Measure(number=i + 1)
        if i == 0:
            measure.append(clef_cls())
            measure.append(meter.TimeSignature(ts_str))
            measure.append(key.KeySignature(sharps))
        for n in m.get("notes", []):
            dur = float(n.get("duration_ql", 0) or 0)
            if dur <= 0:
                continue
            pitches = _note_pitches(n)
            if not pitches:
                measure.append(Rest(quarterLength=dur))
            elif len(pitches) == 1:
                note = Note()
                note.pitch.midi = pitches[0]
                note.quarterLength = dur
                measure.append(note)
            else:
                ch = Chord(sorted(pitches))
                ch.quarterLength = dur
                measure.append(ch)
        part.append(measure)

    score.append(part)
    return normalize(score)


class VisionEngine:
    """Primary engine: Claude vision transcribes the page image to MusicXML.

    Construct with an injected client in tests; in production it builds an
    Anthropic client from the environment.
    """

    name = "vision"

    def __init__(self, client=None, model: str | None = None, timeout_sec: int = 300) -> None:
        self._client = client
        self._model = model or DEFAULT_VISION_MODEL
        self._timeout_sec = timeout_sec

    def available(self) -> bool:
        if self._client is not None:
            return True
        import importlib.util

        if importlib.util.find_spec("anthropic") is None:
            return False
        return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))

    def _client_or_build(self):
        if self._client is not None:
            return self._client
        if not self.available():
            raise EngineUnavailableError(
                "VisionEngine needs anthropic + ANTHROPIC_API_KEY (the AI OMR method)."
            )
        import anthropic

        return anthropic.Anthropic()

    def run(self, image_path, on_progress: ProgressCallback | None = None) -> OmrResult:
        client = self._client_or_build()
        path = str(image_path)
        if not os.path.exists(path):
            raise OmrEngineError(f"image not found: {path}")

        if on_progress:
            on_progress("AI reading the page", 0.3)
        with open(path, "rb") as f:
            b64 = base64.standard_b64encode(f.read()).decode("utf-8")

        output_config: dict = {"format": {"type": "json_schema", "schema": _VISION_SCHEMA}}
        if self._model.startswith("claude-opus"):
            output_config["effort"] = "high"
        kwargs: dict = {
            "model": self._model,
            "max_tokens": 16000,
            "system": _SYSTEM,
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "image", "source": {
                        "type": "base64", "media_type": _media_type(path), "data": b64,
                    }},
                    {"type": "text", "text": _INSTRUCTION},
                ],
            }],
            "output_config": output_config,
        }
        if self._model.startswith(("claude-opus", "claude-sonnet")):
            kwargs["thinking"] = {"type": "adaptive"}

        try:
            resp = client.messages.create(**kwargs)
        except Exception as exc:  # noqa: BLE001
            raise OmrEngineError(f"vision request failed: {exc}") from exc

        text = next((b.text for b in resp.content if getattr(b, "type", None) == "text"), None)
        if not text:
            raise OmrEngineError("vision returned no text content")
        try:
            transcription = json.loads(text)
        except json.JSONDecodeError as exc:
            raise OmrEngineError(f"vision returned invalid JSON: {exc}") from exc

        measures = transcription.get("measures") or []
        if not measures:
            raise OmrEngineError("vision found no measures in the image")

        if on_progress:
            on_progress("Building MusicXML from AI transcription", 0.9)
        musicxml = build_musicxml(transcription)
        warnings: list[str] = []
        conf = transcription.get("confidence")
        if conf is not None and conf < 0.6:
            warnings.append(f"vision low confidence ({conf:.2f})")
        log.info("vision: transcribed %d measures (confidence %s)", len(measures), conf)
        return OmrResult(musicxml=musicxml, engine=self.name, warnings=warnings)
