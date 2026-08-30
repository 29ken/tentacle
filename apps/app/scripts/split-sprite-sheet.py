#!/usr/bin/env python3
"""
Cut one generated contact sheet into named, tight-cropped Inky part sprites.

WHY THIS EXISTS. The cosmetics art brief (docs/INKY_COSMETICS_PROMPTS.md) asks
ChatGPT for a GRID of parts per generation rather than one part per generation —
117 items become ~25 images. That is only worth doing if turning a sheet back
into individually named sprites is one command instead of an afternoon in an
image editor.

WHY BLOBS ARE CLUSTERED INTO CELLS RATHER THAN CROPPED ON A RULER. A generated
sheet is never on an exact ruler: rows drift, objects sit off-centre in their
cell, and the margins are uneven. Slicing at fixed grid lines therefore clips
ears off hats. But pure connected-component detection is wrong in the other
direction — plenty of parts ARE several disconnected pieces (three bubbles, six
whiskers, two hearts), and that would emit each speck as its own sprite.

So: find every blob, assign each to the nearest cell centre, and union the blobs
that landed in the same cell. Layout decides GROUPING; the pixels decide the
CROP. Both failure modes go away, and the report says which cell each sprite
came from so a bad generation is obvious.

The crop is masked, not just a bounding box: only the blobs belonging to that
cell survive into the file, so a neighbour leaning over the line cannot bleed in.

USAGE

    python3 split-sprite-sheet.py sheet.png --rows 3 --cols 3 \
        --names pt-eye-content-l,pt-eye-shy-l,pt-eye-shy-r,... \
        --out apps/app/src/skins/deep/img --width 150

    # background came back magenta instead of transparent
    python3 split-sprite-sheet.py sheet.png --rows 3 --cols 2 --key magenta ...

    # look before you write anything
    python3 split-sprite-sheet.py sheet.png --rows 3 --cols 3 --dry-run

Names are given in READING ORDER — left to right, top to bottom — which is the
order the prompt asks the objects to be drawn in. Fewer names than cells is fine
(trailing cells are expected to be empty); a name for a cell that turned out
empty is reported as a MISS, which is the signal to re-run that one item alone.

Requires Pillow, numpy and scipy.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
    from scipy import ndimage
except ImportError as exc:  # pragma: no cover - environment problem, not logic
    sys.exit(f"missing dependency: {exc}. Try: python3 -m pip install pillow numpy scipy")


KEYS = {
    "magenta": (255, 0, 255),
    "green": (0, 255, 0),
    "white": (255, 255, 255),
}

# Alpha at or below this is background. Generated edges are soft, so this is
# deliberately low — a hard threshold eats the anti-aliased rim that makes a
# sprite sit on his vinyl without a stair-stepped edge.
ALPHA_FLOOR = 16

# A blob smaller than this fraction of the sheet is a speck: a stray dot of
# noise, or the remains of a despilled edge. Real parts — even a cheek fleck
# drawn in its own cell — are orders of magnitude bigger than this.
MIN_BLOB_FRACTION = 0.00002


def key_to_alpha(rgb: np.ndarray, key: tuple[int, int, int], tol: int, soft: int) -> np.ndarray:
    """Alpha from distance to a flat key colour, with a soft edge band.

    Fully keyed inside `tol`, fully opaque beyond `tol + soft`, ramped between —
    which is what keeps the anti-aliased rim rather than cutting a jagged hole.
    """
    dist = np.sqrt(((rgb.astype(np.float32) - np.array(key, dtype=np.float32)) ** 2).sum(axis=2))
    alpha = (dist - tol) / max(soft, 1)
    return (np.clip(alpha, 0.0, 1.0) * 255).astype(np.uint8)


def despill(rgb: np.ndarray, alpha: np.ndarray, key: tuple[int, int, int]) -> np.ndarray:
    """Pull the key colour out of soft edge pixels only.

    Restricted to partially transparent pixels on purpose: a global despill
    would drain the pink out of a rose-pink heart, which is a real part in this
    set. The fringe only ever lives where alpha is partial.
    """
    out = rgb.astype(np.int16)
    edge = (alpha > 0) & (alpha < 250)
    if not edge.any():
        return rgb
    r, g, b = out[..., 0], out[..., 1], out[..., 2]
    if key == KEYS["magenta"]:
        spill = np.minimum(r, b) - g
        m = edge & (spill > 0)
        r[m] -= spill[m]
        b[m] -= spill[m]
    elif key == KEYS["green"]:
        spill = g - np.maximum(r, b)
        m = edge & (spill > 0)
        g[m] -= spill[m]
    return np.clip(out, 0, 255).astype(np.uint8)


def load(path: Path, key_name: str | None, tol: int, soft: int) -> np.ndarray:
    img = Image.open(path).convert("RGBA")
    arr = np.array(img)
    if key_name:
        key = KEYS[key_name]
        alpha = key_to_alpha(arr[..., :3], key, tol, soft)
        rgb = despill(arr[..., :3], alpha, key)
        arr = np.dstack([rgb, alpha])
    return arr


def cell_of(cy: float, cx: float, h: int, w: int, rows: int, cols: int) -> int:
    """Nearest cell by centroid. Nearest, not floor-divide: an object drawn a
    little over its own gridline still belongs to the cell it is closest to."""
    row = min(rows - 1, max(0, int(round((cy / h) * rows - 0.5))))
    col = min(cols - 1, max(0, int(round((cx / w) * cols - 0.5))))
    return row * cols + col


def split(
    arr: np.ndarray,
    rows: int,
    cols: int,
    names: list[str],
    pad: int,
) -> tuple[list[tuple[int, str, np.ndarray, tuple[int, int, int, int]]], list[str]]:
    h, w = arr.shape[:2]
    mask = arr[..., 3] > ALPHA_FLOOR
    labels, n = ndimage.label(mask)
    if n == 0:
        return [], list(names)

    min_area = max(16, int(h * w * MIN_BLOB_FRACTION))
    areas = ndimage.sum(mask, labels, range(1, n + 1))
    centroids = ndimage.center_of_mass(mask, labels, range(1, n + 1))

    # blob id -> cell, dropping specks
    by_cell: dict[int, list[int]] = {}
    for i in range(n):
        if areas[i] < min_area:
            continue
        cy, cx = centroids[i]
        by_cell.setdefault(cell_of(cy, cx, h, w, rows, cols), []).append(i + 1)

    found: list[tuple[int, str, np.ndarray, tuple[int, int, int, int]]] = []
    missed: list[str] = []

    for idx, name in enumerate(names):
        blobs = by_cell.get(idx)
        if not blobs:
            missed.append(name)
            continue
        keep = np.isin(labels, blobs)
        ys, xs = np.nonzero(keep)
        y0, y1 = max(0, ys.min() - pad), min(h, ys.max() + 1 + pad)
        x0, x1 = max(0, xs.min() - pad), min(w, xs.max() + 1 + pad)

        # mask first, THEN crop: a neighbour overhanging this cell's bounding
        # box would otherwise be baked into the sprite.
        cut = arr[y0:y1, x0:x1].copy()
        cut[..., 3] = np.where(keep[y0:y1, x0:x1], cut[..., 3], 0)
        found.append((idx, name, cut, (x0, y0, x1 - x0, y1 - y0)))

    return found, missed


def save(cut: np.ndarray, dest: Path, width: int, quality: int, flip: bool = False) -> tuple[int, int]:
    img = Image.fromarray(cut, "RGBA")
    if flip:
        img = img.transpose(Image.FLIP_LEFT_RIGHT)
    if width and img.width != width:
        height = max(1, round(img.height * width / img.width))
        img = img.resize((width, height), Image.LANCZOS)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.suffix.lower() == ".webp":
        img.save(dest, "WEBP", quality=quality, method=6, exact=False)
    else:
        img.save(dest)
    return img.width, img.height


def parse_ar(spec: str, n: int) -> list[float | None]:
    """Target height/width per sprite: one value for all, or a list matching --names.

    A generated part can come back the right subject in the wrong PROPORTIONS —
    an eye lens drawn as a tall egg instead of the near-circle the real art uses
    — and that is invisible in a contact sheet but obvious the moment it lands
    on his face at a fixed anchor width. Checking it here turns a subjective
    "does that look right?" into a number the run reports on its own.
    """
    if not spec:
        return [None] * n
    parts = [p.strip() for p in spec.split(",") if p.strip()]
    if len(parts) == 1:
        return [float(parts[0])] * n
    if len(parts) != n:
        raise ValueError(f"--ar has {len(parts)} values for {n} names")
    return [None if p == "-" else float(p) for p in parts]


def mirror_target(name: str, names: list[str]) -> str | None:
    """The `-r` twin to write for a `-l` sprite, or None to leave it alone.

    Eyes and cheeks are worn as a pair and most of them are simply mirrored, so
    one drawn cell yields both files. The exceptions are the parts whose two
    sides genuinely differ — a wink, a sideways glance, a brow that slopes one
    way — and those are drawn as their OWN cells. So the rule reads itself off
    the sheet: mirror a left part only when the sheet did not already draw its
    right. Nothing has to be listed twice, and adding an asymmetric part later
    cannot silently overwrite its hand-drawn side.
    """
    if not name.endswith("-l"):
        return None
    twin = name[:-2] + "-r"
    return None if twin in names else twin


def main() -> int:
    ap = argparse.ArgumentParser(description="Cut a contact sheet into named sprites.")
    ap.add_argument("sheet", type=Path)
    ap.add_argument("--rows", type=int, required=True)
    ap.add_argument("--cols", type=int, required=True)
    ap.add_argument("--names", default="", help="comma-separated, in reading order")
    ap.add_argument("--out", type=Path, default=Path("."))
    ap.add_argument("--width", type=int, default=0, help="resize each sprite to this width (0 = leave)")
    ap.add_argument("--pad", type=int, default=0, help="transparent pixels to keep around the ink")
    ap.add_argument("--key", choices=sorted(KEYS), help="flat background colour to key out")
    ap.add_argument("--tol", type=int, default=60, help="key: distance that is fully background")
    ap.add_argument("--soft", type=int, default=45, help="key: width of the soft edge band")
    ap.add_argument("--quality", type=int, default=85)
    ap.add_argument("--ext", default=".webp")
    ap.add_argument(
        "--pair",
        action="store_true",
        help="also write the mirrored -r twin of every -l sprite the sheet did not draw itself",
    )
    ap.add_argument(
        "--ar",
        default="",
        help="expected height/width — one value for every sprite, or a comma list matching --names ('-' to skip one)",
    )
    ap.add_argument("--ar-tol", type=float, default=0.22, help="fractional slack before an aspect warning")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not args.sheet.exists():
        return _fail(f"no such sheet: {args.sheet}")

    arr = load(args.sheet, args.key, args.tol, args.soft)
    if arr[..., 3].max() <= ALPHA_FLOOR:
        return _fail(
            "the sheet is fully opaque — nothing to cut apart.\n"
            "Re-run the generation asking for a transparent background, or pass "
            "--key magenta / --key white to key a flat background out."
        )

    cells = args.rows * args.cols
    names = [n.strip() for n in args.names.split(",") if n.strip()]
    if not names:
        names = [f"{args.sheet.stem}-{i + 1:02d}" for i in range(cells)]
    if len(names) > cells:
        return _fail(f"{len(names)} names for a {args.rows}×{args.cols} sheet ({cells} cells)")

    try:
        targets = parse_ar(args.ar, len(names))
    except ValueError as exc:
        return _fail(str(exc))

    found, missed = split(arr, args.rows, args.cols, names, args.pad)

    print(f"{args.sheet.name} — {args.rows}×{args.cols}, {len(found)}/{len(names)} cells filled")
    off_shape: list[str] = []
    for idx, name, cut, (x, y, w, h) in found:
        r, c = divmod(idx, args.cols)
        twin = mirror_target(name, names) if args.pair else None

        flag = ""
        want = targets[idx]
        if want:
            got = h / w
            if abs(got - want) / want > args.ar_tol:
                flag = f"  ⚠ h/w {got:.2f}, expected ~{want:.2f}"
                off_shape.append(f"{name} — drawn {got:.2f}, wanted ~{want:.2f}")

        if args.dry_run:
            also = f"  (+ mirrored {twin})" if twin else ""
            print(f"  r{r + 1}c{c + 1}  {name:<28} {w}×{h} at ({x},{y}){also}{flag}")
            continue
        dest = args.out / f"{name}{args.ext}"
        ow, oh = save(cut, dest, args.width, args.quality)
        size = dest.stat().st_size
        note = ""
        if twin:
            save(cut, args.out / f"{twin}{args.ext}", args.width, args.quality, flip=True)
            note = f"  (+ {twin})"
        print(f"  r{r + 1}c{c + 1}  {name:<28} {w}×{h} → {ow}×{oh}  {size:,}B{note}{flag}")

    if missed:
        print(f"\n  MISS ({len(missed)}) — the cell came back empty, re-run these alone:")
        for m in missed:
            print(f"       {m}")
    if off_shape:
        print(f"\n  WRONG SHAPE ({len(off_shape)}) — right subject, wrong proportions:")
        for s in off_shape:
            print(f"       {s}")
        print("       These are written anyway; re-run them solo if the silhouette matters.")
    return 1 if (missed or off_shape) else 0


def _fail(msg: str) -> int:
    print(f"error: {msg}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
