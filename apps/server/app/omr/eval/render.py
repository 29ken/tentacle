"""Headless MusicXML -> image rendering for the OMR accuracy loop.

To feed a known score into the OMR engines we need a *picture* of it. MuseScore /
LilyPond would work but aren't always installed; this renders entirely in-process:

    MusicXML --(verovio)--> SVG --(resvg)--> PNG

Both are pip-installable, dependency-light wheels (verovio is the engraver behind
many web score viewers; resvg is a self-contained Rust SVG rasterizer), so the
whole loop runs on a laptop or in CI with no system packages.

``degrade`` optionally rough-ups the clean render to mimic a phone photo / scan
(rotation, blur, speckle, JPEG artifacts) so the benchmark can measure robustness,
not just performance on pristine engravings.
"""

from __future__ import annotations

import importlib.util
from dataclasses import dataclass
from pathlib import Path


class RenderError(RuntimeError):
    pass


def render_available() -> bool:
    """True when both the engraver (verovio) and rasterizer (resvg) are present."""
    return (
        importlib.util.find_spec("verovio") is not None
        and importlib.util.find_spec("resvg_py") is not None
    )


@dataclass(frozen=True)
class DegradeSpec:
    """How hard to rough-up a clean render (0 fields => clean)."""

    rotate_deg: float = 0.0     # max |rotation| applied (random sign)
    blur_radius: float = 0.0    # gaussian blur radius in px
    noise_sigma: float = 0.0    # gaussian pixel noise std-dev (0..255)
    jpeg_quality: int = 0       # 0 = keep PNG; 1..100 = round-trip through JPEG


# Named presets the benchmark exposes via --degrade.
PRESETS: dict[str, DegradeSpec] = {
    "clean": DegradeSpec(),
    "scan": DegradeSpec(rotate_deg=1.2, blur_radius=0.6, noise_sigma=6.0, jpeg_quality=85),
    "photo": DegradeSpec(rotate_deg=2.5, blur_radius=1.1, noise_sigma=12.0, jpeg_quality=70),
}


def _verovio_svg(xml_text: str, *, scale: int, page_width: int) -> str:
    import verovio

    tk = verovio.toolkit()
    # One tall page (adjustPageHeight) so a multi-system sample is a single image;
    # strip running header/footer so no title text becomes OMR noise.
    tk.setOptions(
        {
            "pageWidth": page_width,
            "pageHeight": 60000,
            "adjustPageHeight": True,
            "scale": scale,
            "header": "none",
            "footer": "none",
            "breaks": "auto",
        }
    )
    if not tk.loadData(xml_text):
        raise RenderError("verovio could not parse the MusicXML")
    pages = tk.getPageCount()
    if pages < 1:
        raise RenderError("verovio produced no pages")
    return tk.renderToSVG(1)


def _rasterize(svg: str, out_path: Path) -> None:
    import resvg_py

    png = resvg_py.svg_to_bytes(svg_string=svg, background="white")
    out_path.write_bytes(bytes(png))


def _degrade(path: Path, spec: DegradeSpec, seed: int) -> None:
    """Apply a scan/photo-like degradation to a PNG in place."""
    import random

    import numpy as np
    from PIL import Image, ImageFilter

    rng = random.Random(seed)
    im = Image.open(path).convert("L")

    if spec.rotate_deg:
        angle = rng.uniform(-spec.rotate_deg, spec.rotate_deg)
        im = im.rotate(angle, expand=False, fillcolor=255, resample=Image.BICUBIC)
    if spec.blur_radius:
        im = im.filter(ImageFilter.GaussianBlur(radius=spec.blur_radius))
    if spec.noise_sigma:
        arr = np.asarray(im).astype(np.float32)
        arr += np.random.default_rng(seed).normal(0, spec.noise_sigma, arr.shape)
        im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    if spec.jpeg_quality:
        import io

        buf = io.BytesIO()
        im.convert("RGB").save(buf, "JPEG", quality=spec.jpeg_quality)
        buf.seek(0)
        Image.open(buf).convert("L").save(path, "PNG")
    else:
        im.save(path, "PNG")


def render_png(
    xml_text: str,
    out_path: str | Path,
    *,
    scale: int = 40,
    page_width: int = 2100,
    degrade: DegradeSpec | None = None,
    seed: int = 0,
) -> Path:
    """Render MusicXML to a PNG at ``out_path``. Returns the path.

    ``scale`` is verovio's engraving scale (≈ staff size); ``page_width`` the SVG
    canvas width in px. ``degrade`` (or a PRESETS value) optionally roughs it up.
    """
    if not render_available():
        raise RenderError(
            "rendering needs 'verovio' and 'resvg_py' (pip install verovio resvg-py); "
            "both are in requirements.txt under Dev/test"
        )
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    svg = _verovio_svg(xml_text, scale=scale, page_width=page_width)
    _rasterize(svg, out)
    if degrade is not None and degrade != PRESETS["clean"]:
        _degrade(out, degrade, seed)
    return out
