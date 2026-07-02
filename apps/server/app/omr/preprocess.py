"""OMR input preprocessing (Phase 1, accuracy layer 1).

Turns whatever the user uploaded — PDF, HEIC (iPhone), or any common raster —
into a single clean PNG the OMR engines can read. oemer and Audiveris both read
raster images, so this is what lets us accept PDFs and phone photos.

Two jobs:

  1. **Format normalize.**
       * PDF  -> render every page at high DPI (PyMuPDF) and stack them vertically
                 into one tall image, so a multi-page piece becomes one score.
       * HEIC -> decoded via pillow-heif (registered with Pillow on import).
       * other raster -> opened with Pillow and normalized.
  2. **Clean** (accuracy layer 1, OpenCV). A real-world phone photo or scan is
     skewed, noisy, and unevenly lit — all of which wreck staff-line detection.
     We deskew (rotate so staves are horizontal), denoise (kill scanner speckle),
     and equalize local contrast (CLAHE) so faint print is recoverable. We do
     *not* hard-binarize by default: oemer is a CNN that prefers grayscale to a
     crushed bitmap, and Audiveris binarizes internally. A binarized variant is
     available behind a flag for engines that want it.

All outputs are written as a fresh temp PNG (RGB), returned to the caller, which
is responsible for deleting it.

Tunables (env overrides, accuracy-first defaults):
  TENTACLE_OMR_DPI         PDF render DPI                    (default 300)
  TENTACLE_OMR_MAX_WIDTH   downscale cap in px              (default 2480)
  TENTACLE_OMR_CLEAN       "0" disables the cleanup stage   (default on)
"""

from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image

log = logging.getLogger("tentacle.omr")

try:  # OpenCV ships transitively with oemer; cleanup degrades to a no-op without it.
    import cv2
    import numpy as np

    _CV2_OK = True
except Exception:  # pragma: no cover - environment dependent
    _CV2_OK = False

try:  # HEIC/HEIF support (iPhone photos). Optional but installed by default.
    import pillow_heif

    pillow_heif.register_heif_opener()
    _HEIC_OK = True
except Exception:  # pragma: no cover - environment dependent
    _HEIC_OK = False

# Formats Pillow can open for us (after HEIC registration). PDF is handled
# separately via PyMuPDF. This is intentionally broad — we re-encode to PNG.
RASTER_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp", ".gif", ".ppm", ".pgm",
    ".heic", ".heif",
}
SUPPORTED_SUFFIXES = RASTER_SUFFIXES | {".pdf"}

# Accuracy-first defaults. 300 DPI gives oemer/Audiveris ~2x the staff-line
# detail of the old 150 DPI (slower, but the user chose accuracy over speed);
# MAX_WIDTH still caps oversized phone photos so runtime stays bounded.
PDF_RENDER_DPI = int(os.environ.get("TENTACLE_OMR_DPI", "300"))
MAX_WIDTH = int(os.environ.get("TENTACLE_OMR_MAX_WIDTH", "2480"))  # ~A4 width @300dpi
ENABLE_CLEANUP = os.environ.get("TENTACLE_OMR_CLEAN", "1") != "0"

# Deskew only acts on a real, small rotation: below MIN we treat it as noise,
# above MAX it's more likely a bad line estimate than a genuinely rotated page.
_DESKEW_MIN_DEG = 0.1
_DESKEW_MAX_DEG = 15.0


def _cap_width(im: Image.Image) -> Image.Image:
    """Downscale an image to MAX_WIDTH (preserving aspect) if it's wider."""
    if im.width <= MAX_WIDTH:
        return im
    h = round(im.height * MAX_WIDTH / im.width)
    return im.resize((MAX_WIDTH, h), Image.LANCZOS)


def _estimate_skew_deg(gray: "np.ndarray") -> float | None:
    """Estimate page skew from staff lines (long, near-horizontal segments).

    Music has the strongest horizontal features on the page — the staff lines —
    so we Hough-detect long near-horizontal segments and take their median
    angle. Returns None when nothing line-like is found (e.g. a blank page),
    which the caller reads as "don't rotate".
    """
    edges = cv2.Canny(gray, 50, 150, apertureSize=3)
    min_len = max(50, gray.shape[1] // 3)  # a staff line spans much of the width
    lines = cv2.HoughLinesP(
        edges, 1, np.pi / 180, threshold=200, minLineLength=min_len, maxLineGap=20
    )
    if lines is None:
        return None
    angles: list[float] = []
    # HoughLinesP output shape varies by OpenCV version ((N, 1, 4) vs (N, 4));
    # flatten to one segment per row before unpacking.
    for x1, y1, x2, y2 in np.asarray(lines).reshape(-1, 4):
        a = float(np.degrees(np.arctan2(y2 - y1, x2 - x1)))
        if abs(a) < 20.0:  # consider only near-horizontal lines (staves, not stems)
            angles.append(a)
    if not angles:
        return None
    return float(np.median(angles))


def _rotate(gray: "np.ndarray", angle_deg: float) -> "np.ndarray":
    """Rotate about center, filling exposed corners with white (paper)."""
    h, w = gray.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), angle_deg, 1.0)
    return cv2.warpAffine(
        gray, m, (w, h), flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT, borderValue=255,
    )


def _clean_image(im: Image.Image, *, binarize: bool = False) -> Image.Image:
    """Deskew + denoise + local-contrast a page for OMR. No-op without OpenCV.

    Returns an RGB PNG-ready image. The pipeline runs this on the page before it
    reaches any engine; both oemer and Audiveris benefit from a level, despeckled,
    contrast-normalized page.
    """
    if not (_CV2_OK and ENABLE_CLEANUP):
        return im
    try:
        gray = np.asarray(im.convert("L"))
        # 1. Denoise: kill scanner/JPEG speckle that fragments staff lines.
        gray = cv2.fastNlMeansDenoising(gray, None, h=10, templateWindowSize=7, searchWindowSize=21)
        # 2. Local contrast: recover faint print without blowing out dark areas.
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        gray = clahe.apply(gray)
        # 3. Deskew: rotate so staff lines are horizontal (engine assumption).
        angle = _estimate_skew_deg(gray)
        if angle is not None and _DESKEW_MIN_DEG <= abs(angle) <= _DESKEW_MAX_DEG:
            gray = _rotate(gray, angle)
            log.info("preprocess: deskewed %.2f deg", angle)
        # 4. Optional hard binarization (off by default — see module docstring).
        if binarize:
            gray = cv2.adaptiveThreshold(
                gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 10
            )
        return Image.fromarray(gray).convert("RGB")
    except Exception as e:  # noqa: BLE001 - cleanup must never block recognition
        log.warning("preprocess: cleanup skipped (%s); using uncleaned image", e)
        return im


class UnsupportedInputError(ValueError):
    pass


def _new_png_path() -> Path:
    fd, name = tempfile.mkstemp(suffix=".png", prefix="omr_pre_")
    os.close(fd)
    Path(name).unlink(missing_ok=True)  # we only wanted a unique name
    return Path(name)


def _rasterize_pdf(pdf_path: Path) -> Path:
    """Render all PDF pages and stack them vertically into one cleaned PNG."""
    doc = fitz.open(pdf_path)
    try:
        if doc.page_count == 0:
            raise UnsupportedInputError("PDF has no pages")
        zoom = PDF_RENDER_DPI / 72.0  # PDF user space is 72 dpi
        matrix = fitz.Matrix(zoom, zoom)
        pages: list[Image.Image] = []
        for page in doc:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            pages.append(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
    finally:
        doc.close()

    if len(pages) == 1:
        merged = pages[0]
    else:
        width = max(p.width for p in pages)
        gap = 40  # white gutter between pages so staves don't touch
        height = sum(p.height for p in pages) + gap * (len(pages) - 1)
        merged = Image.new("RGB", (width, height), (255, 255, 255))
        y = 0
        for p in pages:
            merged.paste(p, (0, y))
            y += p.height + gap

    merged = _cap_width(merged)
    merged = _clean_image(merged)
    out = _new_png_path()
    merged.save(out, "PNG")
    log.info(
        "preprocess: PDF %d page(s) @ %ddpi -> %dx%d PNG", len(pages), PDF_RENDER_DPI, merged.width, merged.height
    )
    return out


def _normalize_raster(image_path: Path) -> Path:
    """Open any supported raster with Pillow, clean it, re-encode to RGB PNG."""
    try:
        with Image.open(image_path) as im:
            im = im.convert("RGB")
            orig = im.size
            im = _cap_width(im)
            im = _clean_image(im)
            out = _new_png_path()
            im.save(out, "PNG")
            log.info("preprocess: image %dx%d -> %dx%d PNG", orig[0], orig[1], im.width, im.height)
            return out
    except UnsupportedInputError:
        raise
    except Exception as e:  # noqa: BLE001
        raise UnsupportedInputError(f"could not read image '{image_path.name}': {e}") from e


def preprocess(image_path: str | Path) -> Path:
    """Normalize + clean an upload to a single PNG. Returns a NEW temp path.

    Raises UnsupportedInputError for formats we can't decode (e.g. HEIC when
    pillow-heif is missing, or a corrupt file).
    """
    p = Path(image_path)
    if not p.exists():
        raise UnsupportedInputError(f"file not found: {p}")
    suffix = p.suffix.lower()

    if suffix == ".pdf":
        return _rasterize_pdf(p)
    if suffix in {".heic", ".heif"} and not _HEIC_OK:
        raise UnsupportedInputError("HEIC upload but pillow-heif is not installed")
    if suffix in RASTER_SUFFIXES or suffix == "":
        # Unknown/empty suffix: still try Pillow (it sniffs the real format).
        return _normalize_raster(p)
    raise UnsupportedInputError(
        f"unsupported input format '{suffix}'. Accepted: PDF + "
        f"{', '.join(sorted(RASTER_SUFFIXES))}."
    )
