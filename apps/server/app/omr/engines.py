"""OMR engines (Phase 1, accuracy layer 2).

An engine turns an image/PDF into MusicXML. They share one tiny interface so the
pipeline can swap or ensemble them:

    class OmrEngine(Protocol):
        name: str
        def available(self) -> bool: ...
        def run(self, image_path: Path) -> OmrResult: ...

Implementations:

  * ``OemerEngine``  — the PRIMARY engine (oemer, MIT-licensed, deep-learning).
    Invoked as an isolated subprocess via the ``oemer`` CLI so a model crash or
    a GPL-incompatible future dep can never be linked into our process. Matches
    the "process-isolated engine" design in docs/ARCHITECTURE.md.
  * ``StubEngine``   — deterministic, dependency-free. Returns a fixed MusicXML
    (a caller-supplied fixture) so the whole pipeline + job queue runs in CI and
    local dev without the heavy ML stack or a real image.

Audiveris (AGPL) is intentionally NOT here: it would be a separate, isolated CLI
engine added only after legal review (see docs/ARCHITECTURE.md → licensing).
"""

from __future__ import annotations

import collections
import importlib.util
import logging
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol, runtime_checkable

from ..library.mxl import read_mxl

log = logging.getLogger("tentacle.omr")

# Raster formats OpenCV (which oemer uses to read the page) can decode. PDF, SVG,
# and HEIC are intentionally excluded — they need a rasterization/conversion step
# (handled in pipeline.preprocess) before they can reach the engine.
SUPPORTED_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp", ".ppm", ".pgm"}

# Progress callback: (human-readable stage, fraction 0..1 or None).
ProgressCallback = Callable[[str, "float | None"], None]

# Map substrings of oemer's own log lines to friendly stages + a coarse progress
# fraction, so we can tell the user what oemer is actually doing.
_STAGES: list[tuple[str, tuple[str, float]]] = [
    ("download", ("Downloading OMR model (first run only)", 0.05)),
    ("loading", ("Loading OMR model", 0.12)),
    ("staffline", ("Detecting staff lines & symbols", 0.30)),
    ("extracting layers", ("Separating symbol layers", 0.50)),
    ("note", ("Extracting notes", 0.58)),
    ("dewarp", ("Dewarping page", 0.68)),
    ("building musicxml", ("Building MusicXML", 0.85)),
    ("writing", ("Writing MusicXML", 0.95)),
]


def _stage_for_line(line: str) -> tuple[str, float] | None:
    low = line.lower()
    for sub, stage in _STAGES:
        if sub in low:
            return stage
    return None


@dataclass
class OmrResult:
    musicxml: str
    engine: str
    warnings: list[str] = field(default_factory=list)


@runtime_checkable
class OmrEngine(Protocol):
    name: str

    def available(self) -> bool:
        """Whether this engine can actually run in the current environment."""
        ...

    def run(self, image_path: Path, on_progress: ProgressCallback | None = None) -> OmrResult:
        """Convert an image/PDF at ``image_path`` to a MusicXML string."""
        ...


class EngineUnavailableError(RuntimeError):
    pass


class OmrEngineError(RuntimeError):
    pass


class OemerEngine:
    """Primary engine: oemer, run as an isolated subprocess.

    We invoke oemer through ``_oemer_runner.py`` (same interpreter, separate
    process) rather than the bare ``oemer`` console script so a NumPy-compat shim
    is applied first — oemer 0.1.5 uses ``np.int``, removed in NumPy >= 1.24.
    """

    name = "oemer"
    _RUNNER = Path(__file__).with_name("_oemer_runner.py")

    def __init__(self, timeout_sec: int = 1800) -> None:
        self.timeout_sec = timeout_sec

    def available(self) -> bool:
        # The package must be importable; the runner uses it in a subprocess.
        return importlib.util.find_spec("oemer") is not None

    def _invoke(
        self, image_path: Path, out_dir: Path, without_deskew: bool, on_progress: ProgressCallback | None
    ) -> tuple[int, str]:
        """Run oemer once, streaming its output to the log + progress callback.

        Returns (returncode, last-lines-of-output). Reads stdout line by line so
        we report each stage live instead of buffering until the process exits.
        """
        cmd = [sys.executable, str(self._RUNNER), str(image_path), "-o", str(out_dir)]
        if without_deskew:
            cmd.append("--without-deskew")

        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1
        )
        tail: collections.deque[str] = collections.deque(maxlen=15)
        timed_out = {"v": False}

        def _kill() -> None:
            timed_out["v"] = True
            proc.kill()

        watchdog = threading.Timer(self.timeout_sec, _kill)
        watchdog.start()
        t0 = time.monotonic()
        try:
            assert proc.stdout is not None
            for raw in proc.stdout:
                line = raw.rstrip()
                if not line:
                    continue
                tail.append(line)
                log.info("oemer[%5.1fs]: %s", time.monotonic() - t0, line)
                stage = _stage_for_line(line)
                if stage and on_progress:
                    on_progress(stage[0], stage[1])
            proc.wait()
        finally:
            watchdog.cancel()

        if timed_out["v"]:
            raise OmrEngineError(f"oemer timed out after {self.timeout_sec}s")
        return proc.returncode, "\n".join(tail)[-600:]

    def run(self, image_path: Path, on_progress: ProgressCallback | None = None) -> OmrResult:
        if not self.available():
            raise EngineUnavailableError("oemer is not installed")
        image_path = Path(image_path)
        if not image_path.exists():
            raise OmrEngineError(f"image not found: {image_path}")
        suffix = image_path.suffix.lower()
        if suffix not in SUPPORTED_SUFFIXES:
            raise OmrEngineError(
                f"unsupported input format '{suffix or '(none)'}'. oemer reads raster "
                f"images ({', '.join(sorted(SUPPORTED_SUFFIXES))}); PDF/HEIC/SVG must be "
                "rasterized first (see pipeline.preprocess)."
            )

        warnings: list[str] = []
        last_err = ""
        returncode = -1
        # First attempt with deskew; if it produces nothing (oemer's dewarp stage
        # is known to assert-crash on some scans), retry once without deskew.
        for attempt, without_deskew in enumerate((False, True)):
            if without_deskew and on_progress:
                on_progress("Retrying without deskew", 0.15)
            elif on_progress:
                on_progress("Starting OMR engine", 0.12)
            log.info("oemer: starting (without_deskew=%s) on %s", without_deskew, image_path.name)

            with tempfile.TemporaryDirectory(prefix="oemer_") as tmp:
                out_dir = Path(tmp)
                returncode, last_err = self._invoke(image_path, out_dir, without_deskew, on_progress)
                produced = sorted(out_dir.glob("*.musicxml")) + sorted(out_dir.glob("*.xml"))
                if produced:
                    xml = produced[0].read_text(encoding="utf-8")
                    if without_deskew:
                        warnings.append("recovered without deskew (dewarp stage failed)")
                    if returncode != 0:
                        warnings.append(f"oemer exit {returncode}")
                    if on_progress:
                        on_progress("OMR engine done", 0.98)
                    log.info("oemer: produced MusicXML (%d bytes)", len(xml))
                    return OmrResult(musicxml=xml, engine=self.name, warnings=warnings)

            if attempt == 0 and "deskew" not in last_err.lower() and "dewarp" not in last_err.lower():
                break  # failure unrelated to deskew — retrying without it won't help

        raise OmrEngineError(f"oemer produced no MusicXML (exit {returncode}): {last_err}")


# Substrings of Audiveris' own step logs -> friendly stage + coarse progress.
_AUDIVERIS_STAGES: list[tuple[str, tuple[str, float]]] = [
    ("loading", ("Loading Audiveris", 0.14)),
    ("binary", ("Audiveris: binarizing", 0.25)),
    ("scale", ("Audiveris: measuring scale", 0.32)),
    ("grid", ("Audiveris: building staff grid", 0.40)),
    ("headers", ("Audiveris: reading headers", 0.50)),
    ("ledgers", ("Audiveris: ledger lines", 0.58)),
    ("heads", ("Audiveris: note heads", 0.66)),
    ("stems", ("Audiveris: stems & beams", 0.74)),
    ("symbols", ("Audiveris: symbols", 0.82)),
    ("export", ("Audiveris: exporting MusicXML", 0.92)),
]


def _audiveris_stage(line: str) -> tuple[str, float] | None:
    low = line.lower()
    for sub, stage in _AUDIVERIS_STAGES:
        if sub in low:
            return stage
    return None


def _discover_audiveris() -> list[str] | None:
    """Find an unmodified Audiveris launcher without importing any of its code.

    Resolution order (all arm's-length — a command we *exec*, never link):
      1. ``AUDIVERIS_CMD``  — full command line, shell-split (e.g. "java -jar x.jar")
      2. ``AUDIVERIS_PATH`` — a launcher script or a ``.jar`` (wrapped in ``java -jar``)
      3. ``audiveris`` on PATH
    Returns the argv prefix, or None if Audiveris isn't present.
    """
    cmd = os.environ.get("AUDIVERIS_CMD")
    if cmd:
        return shlex.split(cmd)
    path = os.environ.get("AUDIVERIS_PATH")
    if path:
        p = Path(path)
        return ["java", "-jar", str(p)] if p.suffix.lower() == ".jar" else [str(p)]
    found = shutil.which("audiveris")
    return [found] if found else None


def _read_musicxml_export(out_dir: Path) -> str | None:
    """Pull MusicXML text out of an export dir (plain .xml/.musicxml or .mxl zip)."""
    plain = (
        sorted(out_dir.rglob("*.musicxml"))
        + sorted(out_dir.rglob("*.xml"))
    )
    # Skip Audiveris' own .omr project file and any non-score xml side-files.
    for f in plain:
        if f.suffix.lower() == ".xml" and f.name.lower() in {"container.xml"}:
            continue
        text = f.read_text(encoding="utf-8")
        if "score-partwise" in text or "score-timewise" in text:
            return text
    # Compressed MusicXML: a zip whose META-INF/container.xml names the root score.
    # Shared reader with the library (see app/library/mxl.py).
    for mxl in sorted(out_dir.rglob("*.mxl")):
        try:
            return read_mxl(mxl)
        except (ValueError, zipfile.BadZipFile):
            continue
    return None


class AudiverisEngine:
    """Secondary engine: Audiveris (AGPL v3), run as an UNMODIFIED subprocess.

    *Licensing — read before touching this.* Audiveris is AGPL v3. We keep it at
    arm's length so its copyleft does not reach our code (see docs/ARCHITECTURE.md →
    Licensing): we exec an **official, unmodified** Audiveris build as a separate
    process and exchange only files (an image in, a MusicXML/MXL out). We never
    import, link, bundle, or patch it. That is the same "separate program / mere
    aggregation" boundary the FSF describes, so this module — and the rest of the
    server — stays under our own license. AGPL §13 obligations attach to
    *modified* network-served versions; ours is unmodified, so we satisfy them by
    pointing users at the upstream source. **Ship only after legal review.**

    Not installed by pip (it's a JVM app). Discovered via AUDIVERIS_CMD /
    AUDIVERIS_PATH / PATH; ``available()`` is False when absent, so the ensemble
    simply falls back to oemer alone.
    """

    name = "audiveris"

    def __init__(self, cmd: list[str] | None = None, timeout_sec: int = 1800) -> None:
        self._cmd = cmd if cmd is not None else _discover_audiveris()
        self.timeout_sec = timeout_sec

    def available(self) -> bool:
        return bool(self._cmd)

    def _invoke(
        self, image_path: Path, out_dir: Path, on_progress: ProgressCallback | None
    ) -> tuple[int, str]:
        # -batch: no GUI. -export: write MusicXML. -output: where. useCompression
        # =false asks for plain .xml; we also handle .mxl in case the option is
        # ignored on a given Audiveris version.
        cmd = [
            *self._cmd,  # type: ignore[misc]
            "-batch",
            "-export",
            "-option",
            "org.audiveris.omr.sheet.BookManager.useCompression=false",
            "-output",
            str(out_dir),
            str(image_path),
        ]
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1
        )
        tail: collections.deque[str] = collections.deque(maxlen=15)
        timed_out = {"v": False}

        def _kill() -> None:
            timed_out["v"] = True
            proc.kill()

        watchdog = threading.Timer(self.timeout_sec, _kill)
        watchdog.start()
        t0 = time.monotonic()
        try:
            assert proc.stdout is not None
            for raw in proc.stdout:
                line = raw.rstrip()
                if not line:
                    continue
                tail.append(line)
                log.info("audiveris[%5.1fs]: %s", time.monotonic() - t0, line)
                stage = _audiveris_stage(line)
                if stage and on_progress:
                    on_progress(stage[0], stage[1])
            proc.wait()
        finally:
            watchdog.cancel()

        if timed_out["v"]:
            raise OmrEngineError(f"audiveris timed out after {self.timeout_sec}s")
        return proc.returncode, "\n".join(tail)[-600:]

    def run(self, image_path: Path, on_progress: ProgressCallback | None = None) -> OmrResult:
        if not self.available():
            raise EngineUnavailableError(
                "Audiveris not found (set AUDIVERIS_CMD or AUDIVERIS_PATH, or put "
                "'audiveris' on PATH)"
            )
        image_path = Path(image_path)
        if not image_path.exists():
            raise OmrEngineError(f"image not found: {image_path}")
        suffix = image_path.suffix.lower()
        if suffix not in SUPPORTED_SUFFIXES:
            raise OmrEngineError(
                f"unsupported input format '{suffix or '(none)'}' for Audiveris; "
                "rasterize first (see pipeline.preprocess)."
            )

        if on_progress:
            on_progress("Starting Audiveris", 0.12)
        with tempfile.TemporaryDirectory(prefix="audiveris_") as tmp:
            out_dir = Path(tmp)
            returncode, last = self._invoke(image_path, out_dir, on_progress)
            xml = _read_musicxml_export(out_dir)
            if xml is None:
                raise OmrEngineError(
                    f"audiveris produced no MusicXML (exit {returncode}): {last}"
                )
            warnings: list[str] = []
            if returncode != 0:
                warnings.append(f"audiveris exit {returncode}")
            if on_progress:
                on_progress("Audiveris done", 0.96)
            log.info("audiveris: produced MusicXML (%d bytes)", len(xml))
            return OmrResult(musicxml=xml, engine=self.name, warnings=warnings)


class StubEngine:
    """Deterministic engine returning a fixed MusicXML (no dependencies).

    Used by the job queue/tests so the full pipeline runs without oemer or a real
    image. Construct with the MusicXML it should "recognize".
    """

    name = "stub"

    def __init__(self, musicxml: str) -> None:
        self._musicxml = musicxml

    @classmethod
    def from_file(cls, path: str | Path) -> "StubEngine":
        return cls(Path(path).read_text(encoding="utf-8"))

    def available(self) -> bool:
        return True

    def run(  # noqa: ARG002 - image ignored by design
        self, image_path: Path, on_progress: ProgressCallback | None = None
    ) -> OmrResult:
        if on_progress:
            on_progress("Stub engine", 0.5)
        return OmrResult(musicxml=self._musicxml, engine=self.name)
