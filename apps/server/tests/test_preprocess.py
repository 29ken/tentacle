"""Tests for OMR input preprocessing (PDF / HEIC / raster -> clean PNG)."""

import fitz  # PyMuPDF
import pytest
from PIL import Image, ImageDraw

from app.omr.preprocess import _CV2_OK, UnsupportedInputError, preprocess


def _make_pdf(path, pages=1):
    doc = fitz.open()
    for i in range(pages):
        page = doc.new_page(width=612, height=792)  # US Letter @72dpi
        page.insert_text((72, 72 + i), f"page {i + 1}")
    doc.save(str(path))
    doc.close()


def test_pdf_single_page_becomes_png(tmp_path):
    pdf = tmp_path / "score.pdf"
    _make_pdf(pdf, pages=1)
    out = preprocess(pdf)
    try:
        assert out.suffix == ".png"
        assert out != pdf
        with Image.open(out) as im:
            assert im.format == "PNG"
            # 612pt @150dpi ≈ 1275px wide (DPI lowered for OMR speed).
            assert im.width > 1000
    finally:
        out.unlink(missing_ok=True)


def test_pdf_multipage_is_stacked_vertically(tmp_path):
    pdf = tmp_path / "multi.pdf"
    _make_pdf(pdf, pages=3)
    out = preprocess(pdf)
    try:
        with Image.open(out) as im:
            # Three stacked Letter pages (+gutters) -> tall image.
            assert im.height > im.width
    finally:
        out.unlink(missing_ok=True)


def test_jpeg_is_normalized_to_png(tmp_path):
    jpg = tmp_path / "photo.jpg"
    Image.new("RGB", (64, 48), "white").save(jpg, "JPEG")
    out = preprocess(jpg)
    try:
        assert out.suffix == ".png"
        with Image.open(out) as im:
            assert im.format == "PNG"
            assert im.mode == "RGB"
    finally:
        out.unlink(missing_ok=True)


def test_oversized_image_is_downscaled(tmp_path):
    from app.omr.preprocess import MAX_WIDTH

    big = tmp_path / "big.png"
    Image.new("RGB", (3000, 2000), "white").save(big, "PNG")
    out = preprocess(big)
    try:
        with Image.open(out) as im:
            assert im.width == MAX_WIDTH  # capped for OMR speed
    finally:
        out.unlink(missing_ok=True)


def test_missing_file_raises(tmp_path):
    with pytest.raises(UnsupportedInputError):
        preprocess(tmp_path / "nope.png")


# --- Layer 1 cleanup (deskew / denoise / contrast) ---


def _staff_like(width=1200, height=400) -> Image.Image:
    """A white page with long horizontal 'staff' lines — strong skew signal."""
    im = Image.new("RGB", (width, height), "white")
    d = ImageDraw.Draw(im)
    for y in range(80, height - 80, 24):
        d.line([(60, y), (width - 60, y)], fill="black", width=2)
    return im


@pytest.mark.skipif(not _CV2_OK, reason="OpenCV not available")
def test_deskew_estimates_known_rotation():
    from app.omr.preprocess import _estimate_skew_deg
    import numpy as np

    rotated = _staff_like().rotate(5.0, expand=False, fillcolor="white")
    gray = np.asarray(rotated.convert("L"))
    angle = _estimate_skew_deg(gray)
    assert angle is not None
    # Sign depends on rotation convention; magnitude must track the 5deg tilt.
    assert 3.0 <= abs(angle) <= 8.0


@pytest.mark.skipif(not _CV2_OK, reason="OpenCV not available")
def test_blank_page_has_no_skew_estimate():
    from app.omr.preprocess import _estimate_skew_deg
    import numpy as np

    blank = np.full((400, 600), 255, dtype="uint8")
    assert _estimate_skew_deg(blank) is None


@pytest.mark.skipif(not _CV2_OK, reason="OpenCV not available")
def test_cleanup_keeps_image_engine_readable(tmp_path):
    # A skewed photo should come out as a level, RGB PNG the engines can read.
    src = tmp_path / "skewed.png"
    _staff_like().rotate(4.0, expand=False, fillcolor="white").save(src, "PNG")
    out = preprocess(src)
    try:
        with Image.open(out) as im:
            assert im.format == "PNG"
            assert im.mode == "RGB"
    finally:
        out.unlink(missing_ok=True)
