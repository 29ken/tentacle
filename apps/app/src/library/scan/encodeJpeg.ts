/**
 * Turning a finished page of pixels into JPEG bytes — the one step of a save whose failure
 * is INVISIBLE.
 *
 * Every other step of a scan announces itself when it goes wrong: a degenerate quad falls out
 * of the homography solve, a photo that will not decode rejects, a missing 2d context is a
 * thrown "can't process images". A canvas whose backing store the system declined to give us
 * does none of that. `putImageData` succeeds, `toBlob` succeeds, and a perfectly valid JPEG of
 * a perfectly blank page comes back. It is pinned, it opens, it has the right number of pages,
 * and every one of them is white — and the reader then does exactly what it should, which is
 * to show the blank page it was given, for ever, with nothing to report. From the user's side
 * a scan they watched succeed is simply empty, and the photographs it was made from are gone.
 *
 * So this lives on its own, away from the component, for two reasons: the check below is worth
 * reading as the deliberate thing it is rather than as glue, and a dev probe can fault-inject
 * a blank encode against the REAL encoder instead of a copy of it that might drift.
 */
import type { RgbaImage } from "./geom.ts";
import { blobHasInk, rgbaHasInk } from "../pageInk.ts";

/**
 * JPEG quality for the flattened page. 0.82 sits just above the knee where JPEG starts
 * ringing around high-contrast thin strokes — and a staff line is exactly that, so the
 * artefacts would land on the one thing the page is for. Below ~0.75 stems and ledger
 * lines visibly fringe; above ~0.9 the file grows fast for detail that is camera noise
 * on paper texture, and these are stored on the device.
 */
export const JPEG_QUALITY = 0.82;

/** How long to wait for `canvas.toBlob` before treating silence as failure — see `encodeOnce`. */
export const JPEG_ENCODE_TIMEOUT_MS = 20_000;

/**
 * Above this many bytes an encoded page cannot be blank, so `encodeJpeg`'s check costs nothing.
 *
 * MEASURED in webkit at the size and quality this module actually emits — a 1650x2200 page at
 * q0.82: pure white **59KB**, one ruled staff **81KB**, a full page of music **410KB**. Note how
 * much larger the white figure is than intuition (and than the reader's own
 * `INK_SCREEN_MAX_BYTES`, which is calibrated against different surfaces): JPEG spends real
 * bytes on headers and DC coefficients however empty the image is, so a threshold set by
 * analogy rather than measurement would sit BELOW the white page and screen out the exact case
 * this exists to catch.
 *
 * 160KB clears white by a wide margin — chroma subsampling and quantisation tables vary between
 * engines and a screen this must not slip past deserves the room — while a real page of music
 * sits well above it. Everything in between is simply examined, which is cheap and harmless: a
 * sparse but genuine page (a title, a two-bar ending) pays one small decode and passes.
 */
const BLANK_SUSPECT_MAX_BYTES = 160 * 1024;

/**
 * Hand a canvas's backing store back BEFORE the element is collected.
 *
 * Every canvas in the scanner is a scratch surface: it exists to hold one page's pixels for
 * one operation, and the result is a typed array or a data URL that outlives it. Dropping the
 * reference is not enough on iOS — WebKit keeps the backing store charged against the web
 * content process until a GC that, under exactly the pressure this creates, arrives after the
 * memory killer does. (`pageInk.ts` keeps a single scratch canvas alive for the same reason,
 * from the other direction.) Scanning is the heaviest thing this app asks of canvas: a
 * full-resolution photo decode and a 2200px page encode PER PAGE, on top of a preview that
 * re-warps on every corner drag. Resizing to 0x0 releases the pixels at once, which is the
 * documented way to stop that stack accumulating.
 */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/** One attempt at the canvas encode. Always gives its surface back. */
async function encodeOnce(img: RgbaImage): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This device can't process images.");
  try {
    const bitmap = ctx.createImageData(img.width, img.height);
    bitmap.data.set(img.data);
    ctx.putImageData(bitmap, 0, 0);
    // Bounded, because `toBlob`'s contract is a CALLBACK and a callback that is never invoked
    // is indistinguishable from one that is slow. Under memory pressure on a multi-page scan
    // that is a real outcome, and it lands in the one phase where the UI has disabled both
    // Cancel and Save — so an un-timed wait here is not a slow save, it is a session the user
    // can only escape by force-quitting, losing every page they photographed. Resolving null
    // instead routes into the throw below, and `save`'s catch puts the editor back with the
    // pages intact. Generous enough (20s) that no honest encode can trip it: a 2200px page is
    // a few hundred milliseconds even on old hardware.
    const blob = await new Promise<Blob | null>((resolve) => {
      const timer = window.setTimeout(() => resolve(null), JPEG_ENCODE_TIMEOUT_MS);
      canvas.toBlob(
        (b) => {
          window.clearTimeout(timer);
          resolve(b);
        },
        "image/jpeg",
        JPEG_QUALITY,
      );
    });
    if (!blob) throw new Error("Couldn't compress the scanned page.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * The canvas-backed JPEG encoder injected into the (DOM-free) pipeline, WITH the check that
 * the encoder actually reproduced the page.
 *
 * The encode is asked to prove itself: if the page HAS ink and what came back does not, the
 * surface failed rather than the page being empty. The comparison is only meaningful in that
 * direction — a genuinely blank leaf (a rest page, a blank verso) is checked, agrees, and
 * passes — which is what makes it safe to act on. It is the same asymmetry `pageInk.ts` is
 * built around, applied one step earlier: there it stops a blank render being CACHED, here it
 * stops a blank encode being SAVED.
 *
 * The retry is the actual repair, and it is not hope: `encodeOnce` releases its canvas on the
 * way out, so the second attempt asks for its pixels from a process that has just handed a
 * page's worth back. If it fails twice the save FAILS — loudly, with the pages still in the
 * editor to try again — because pinning a blank scan is by far the worse outcome.
 *
 * COSTS NOTHING WHEN NOTHING IS WRONG, which is what makes it acceptable on a path the user is
 * already waiting on: an ordinary page of music is far too big to be blank and is returned
 * without a pixel being read (see `BLANK_SUSPECT_MAX_BYTES`). Only a suspiciously small page
 * pays for the two readings, and only then is the source consulted about what it should have
 * contained. Same shape as the reader's own screen before it ink-checks a page off disk.
 */
export async function encodeJpeg(img: RgbaImage): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    const jpeg = await encodeOnce(img);
    if (jpeg.length > BLANK_SUSPECT_MAX_BYTES) return jpeg;
    // Small enough to be a blank page. Is it MEANT to be one? A blank verso is a page the
    // user photographed on purpose and it must save exactly as it looks.
    if (!rgbaHasInk(img.data, img.width, img.height)) return jpeg;
    // `blobHasInk` errs towards TRUE when it cannot read the bytes at all, so a device that
    // cannot decode its own JPEG is never told its scan came out blank.
    if (await blobHasInk(new Blob([jpeg as BlobPart], { type: "image/jpeg" }))) return jpeg;
    if (attempt > 0) {
      throw new Error(
        "This page came out blank when it was saved. Close other apps and try Save again.",
      );
    }
  }
}
