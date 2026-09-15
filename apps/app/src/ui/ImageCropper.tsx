/**
 * A Google-style circular profile-picture cropper. Shows the chosen image in a
 * square stage with a circular mask; the user pans (drag) and zooms (slider /
 * wheel) to choose which part fills the circle. "Use photo" renders the visible
 * region to a small square JPEG data URL (the avatar holder masks it to a circle,
 * so what's inside the ring is exactly what shows on the profile).
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { useModalDialog } from "./useFocusTrap.ts";
import { useBackButton } from "./hardwareBack.ts";

const OUT_SIZE = 256; // px — crisp avatar without bloating the stored data URL
const JPEG_QUALITY = 0.85;
const MAX_ZOOM = 4;

export function ImageCropper({
  src,
  onCancel,
  onConfirm,
}: {
  src: string;
  onCancel: () => void;
  onConfirm: (dataUrl: string) => void;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState(0); // square stage side, in CSS px
  const [zoom, setZoom] = useState(1); // multiplier over the cover-fit base scale
  const [offset, setOffset] = useState({ x: 0, y: 0 }); // image top-left within the stage
  const drag = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  // A scrim over the profile editor: focus opens on the zoom slider (the first
  // control inside), Tab cannot walk out onto the form underneath it, and the
  // button that opened the picker gets the ring back.
  const rootRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(rootRef);
  // Android Back under this scrim is the Cancel button: the shell keeps its hands
  // off under any aria-modal surface, so without a claim of its own the press is
  // swallowed and the only way out is the button. Backing out discards the crop
  // exactly as Cancel does — nothing is written until "Use photo".
  useBackButton(onCancel);

  // Size the stage to fit the screen (and keep it square on rotate/resize).
  useEffect(() => {
    const compute = () =>
      setBox(Math.min(320, Math.round(Math.min(window.innerWidth, window.innerHeight) * 0.72)));
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, []);

  // Decode the image to learn its natural size.
  //
  // The error path is not theoretical: pickImage hands us whatever FileReader
  // base64'd, and FileReader succeeds on any bytes at all — a truncated JPEG, a
  // renamed file, a format WKWebView won't decode. Without onerror `img` stays
  // null for ever, so the stage is blank, the zoom slider does nothing and "Use
  // photo" is permanently disabled with nothing on screen saying why.
  useEffect(() => {
    const im = new Image();
    setFailed(false);
    im.onload = () => setImg(im);
    im.onerror = () => setFailed(true);
    im.src = src;
  }, [src]);

  const base = img && box ? box / Math.min(img.naturalWidth, img.naturalHeight) : 1;
  const scale = base * zoom;
  const dispW = img ? img.naturalWidth * scale : 0;
  const dispH = img ? img.naturalHeight * scale : 0;

  // Keep the image covering the stage — never let an edge fall inside the circle.
  const clamp = (o: { x: number; y: number }, dw = dispW, dh = dispH) => ({
    x: Math.min(0, Math.max(box - dw, o.x)),
    y: Math.min(0, Math.max(box - dh, o.y)),
  });

  // Centre the image once it (and the stage) are known.
  useEffect(() => {
    if (!img || !box) return;
    setOffset(clamp({ x: (box - dispW) / 2, y: (box - dispH) / 2 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, box]);

  const applyZoom = (next: number) => {
    const nz = Math.min(MAX_ZOOM, Math.max(1, next));
    if (!img) return setZoom(nz);
    const nScale = base * nz;
    const ndw = img.naturalWidth * nScale;
    const ndh = img.naturalHeight * nScale;
    // Hold the image point under the stage centre fixed while zooming.
    const cx = dispW ? (box / 2 - offset.x) / dispW : 0.5;
    const cy = dispH ? (box / 2 - offset.y) / dispH : 0.5;
    setZoom(nz);
    setOffset(clamp({ x: box / 2 - cx * ndw, y: box / 2 - cy * ndh }, ndw, ndh));
  };

  const onDown = (e: ReactPointerEvent) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, ox: offset.x, oy: offset.y };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setOffset(clamp({ x: d.ox + (e.clientX - d.px), y: d.oy + (e.clientY - d.py) }));
  };
  const onUp = (e: ReactPointerEvent) => {
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const onWheel = (e: ReactWheelEvent) => applyZoom(zoom * (e.deltaY < 0 ? 1.1 : 0.9));

  const confirm = () => {
    if (!img) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = OUT_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return onConfirm(src);
    // The stage shows source pixels [-offset / scale, box / scale] on each axis.
    const ss = box / scale;
    ctx.drawImage(img, -offset.x / scale, -offset.y / scale, ss, ss, 0, 0, OUT_SIZE, OUT_SIZE);
    onConfirm(canvas.toDataURL("image/jpeg", JPEG_QUALITY));
  };

  return (
    <div
      ref={rootRef}
      className="cropper-scrim"
      role="dialog"
      aria-modal="true"
      aria-label="Position your profile picture"
    >
      {/* No tap-outside-to-dismiss: on iOS a stray click fires right after the
          native picker closes and would instantly cancel the cropper. */}
      <div className="cropper-card">
        <h3 className="cropper-title">Position your photo</h3>
        <div
          className="cropper-stage"
          style={{ width: box, height: box }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={onWheel}
        >
          {img && (
            <img
              src={src}
              alt=""
              draggable={false}
              className="cropper-img"
              style={{ width: dispW, height: dispH, transform: `translate(${offset.x}px, ${offset.y}px)` }}
            />
          )}
          <div className="cropper-ring" aria-hidden="true" />
        </div>
        {failed && (
          <p className="form-error" role="alert">
            That image couldn&rsquo;t be opened — try another one.
          </p>
        )}
        <input
          className="cropper-zoom"
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          onChange={(e) => applyZoom(parseFloat(e.target.value))}
          aria-label="Zoom"
        />
        <div className="cropper-actions">
          <button type="button" className="tonal" onClick={onCancel}>
            Cancel
          </button>
          {/* On a failed decode the primary is the way OUT, not a dead button:
              closing the cropper is what lets the picker be opened again. */}
          <button
            type="button"
            className="primary"
            onClick={failed ? onCancel : confirm}
            disabled={!img && !failed}
          >
            {failed ? "Pick another" : "Use photo"}
          </button>
        </div>
      </div>
    </div>
  );
}
