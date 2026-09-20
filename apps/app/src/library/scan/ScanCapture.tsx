/**
 * Photograph a page of sheet music and keep it as a readable scan.
 *
 * WHY this exists: most of the music a student actually plays is on paper — a
 * teacher's photocopy, an exam book, a hand-written arrangement — and none of it is in
 * the corpus or downloadable as MusicXML. Before this, that music simply could not enter
 * the app. A phone photo, flattened, is the only supply path that costs the user nothing.
 * It lands as a PDF on purpose (see pdfEncode.ts): the reader, the content-addressed pin
 * and the dedup already exist for PDFs, so a scan rides finished rails.
 *
 * The component owns exactly the two things that need a DOM — pointer drags on the corner
 * handles, and canvas for decode/encode — and hands everything else to tested modules
 * (detectPage, warp, pipeline, stageLayout). That split is deliberate: the geometry is the
 * part that breaks subtly, so it lives where vitest can reach it.
 *
 * WHY THE SCANNER IS FULL-SCREEN. It used to render inside the profile-picture cropper's
 * modal card — a ~380px panel centred in the viewport. On a phone that is merely tight; on
 * an iPad it is a postage stamp floating in the middle of a large screen, which is exactly
 * how it was reported. Both jobs the scanner does are *aiming* jobs: framing a page in a
 * viewfinder, and dropping four corners onto page edges to within a few pixels. Screen area
 * is not decoration for either — it is precision. The card is gone; the scanner is a fixed
 * full-viewport surface sized in `100dvh` (iOS's collapsing toolbars make `100vh` overshoot
 * by the toolbar height, which puts the action bar off the bottom of the screen), with the
 * IMAGE full-bleed and only the CONTROLS held inside `env(safe-area-inset-*)`. Landscape
 * needs no special case because nothing is sized against a fixed aspect: the stage is
 * measured and the image is fitted into whatever it turns out to be.
 *
 * THREE COORDINATE SPACES exist here and confusing them is the easiest way to ship a
 * silently mis-cropped scan, so each is named and converted at exactly one place:
 *
 *   SOURCE  — pixels of the full-resolution photo (`Captured.width/height`). The warp,
 *             and only the warp, works here.
 *   NORM    — 0..1 fractions of the photo. The quad is STORED in this space, which is
 *             what makes it survive a rotation, a resize, or the difference between the
 *             detector's downscaled working copy and the real photo, with no rescaling
 *             bookkeeping anywhere.
 *   DISPLAY — CSS pixels inside the on-screen stage. Derived from NORM every render;
 *             never stored, so it can never drift. On a full-bleed stage the image no
 *             longer fills its container, so this conversion goes through `containRect`
 *             and must use the LETTERBOXED rect, not the container — see stageLayout.ts.
 *
 * RESOLUTION, similarly: detection runs on a downscaled copy (a 12MP photo is 48MB as
 * RGBA and `getImageData` on it stalls a phone), but the final warp re-decodes the
 * original data URL at FULL resolution. Warping the downscaled copy would be the easy
 * shortcut and it is the difference between a crisp scan and a blurry one — the whole
 * point of the feature is that the result stays legible when you zoom in on a semiquaver.
 * Only one page is decoded at a time (pipeline takes a thunk) so a five-page scan doesn't
 * hold five 48MB buffers and get the tab killed.
 *
 * WHY THERE IS A FLATTENED PREVIEW. Until now the perspective correction was invisible
 * until after Save: the user cropped, saved, waited, opened the PDF, and only then found
 * out the page came out as a trapezoid or with the wrong proportions — at which point the
 * scan is already pinned in the library and the fix is to do the whole thing again. The
 * corner outline does not answer this, because a correct-looking outline and a wrong
 * OUTPUT are different failures (the aspect ratio is recovered from the quad, and that
 * recovery is sensitive to a few pixels of corner error). So the editor renders the actual
 * rectified page, continuously, using the same `cappedOutputSize` shape the save will use —
 * at ~720px rather than 2200px, because the question "is this a rectangle of music or a
 * stretched trapezoid" is answerable at thumbnail size and warping 30x the pixels on every
 * corner drag is not. It shares the shape function with the real pipeline deliberately: a
 * preview that computed its own aspect could look right on a page that saves out wrong,
 * which would launder the exact defect it exists to expose.
 *
 * NOTE ON DYNAMIC IMPORTS: this component performs NONE. It is itself lazily loaded by
 * LibrarySearch, and in WKWebView a dynamic import nested inside a lazy chunk can never
 * settle — the promise just hangs, with no error and no timeout. `acquireImage` handles its
 * own plugin loading from an eagerly-loaded module.
 *
 * Save used to `await import("../pdfjs.ts")` to read the finished PDF's page count back.
 * That was the worst possible placement for the hazard: the phase it ran in disables both
 * Cancel and Save, so a hang left the user staring at "Saving…" holding several unsaved
 * photographs with force-quit — which destroys the session — the only way out. The argument
 * for it being safe was that pdf.js is not a Capacitor module, which is an argument and not
 * a guarantee. It is gone: `scanPagesToPdf` returns the page geometry it just computed and
 * `scannedPdfMeta` answers from that, so the question is never asked of a parser at all.
 * Do not reintroduce a dynamic import here — thread what you need through instead.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { acquireImage, type ImageSource } from "../../ui/pickImage.ts";
import { captureBytes } from "../importCapture.ts";
import type { SavedImport } from "../../state/useImports.ts";
import type { Pt, Quad, RgbaImage } from "./geom.ts";
import { orderCorners } from "./perspective.ts";
import { detectPageQuad } from "./detectPage.ts";
import { docScanAvailable, presentDocScan } from "./docScan.ts";
import type { EnhanceMode } from "./enhance.ts";
import { BLURRY_BELOW, sharpnessScore } from "./sharpness.ts";
import { GLARY_ABOVE, glareFraction } from "./glare.ts";
import {
  containRect,
  dragToNorm,
  grabOffset,
  previewOutputSize,
  type DragGrab,
} from "./stageLayout.ts";
import { CameraStage } from "./CameraStage.tsx";
import { Segmented } from "../../ui/Segmented.tsx";
import { encodeJpeg, releaseCanvas } from "./encodeJpeg.ts";
import {
  flattenScanPage,
  looksPainted,
  scanPagesToPdf,
  scannedPdfMeta,
  sourceDecodeSize,
  type ScanPage,
  type ScanProcessing,
} from "./pipeline.ts";
import {
  backDecision,
  beginPage,
  beginPages,
  collectPages,
  commitDraft,
  decideDraft,
  discardDraft,
  editPage,
  emptySession,
  hasUnsavedWork,
  nextPage,
  pageCount,
  removePage,
  setDraftQuad,
  splitShown,
  type CapturedShot,
  type NormQuad,
  type ScanSession,
} from "./scanSession.ts";
import { useBackButton } from "../../ui/hardwareBack.ts";
import { useTf } from "../../i18n.ts";

/**
 * Long edge of the copy we run detection on. Not about accuracy — detectPageQuad
 * downsamples to 256px internally regardless — but about the cost of getting there:
 * `getImageData` on a full 12MP frame allocates ~48MB and blocks the main thread long
 * enough to drop the capture animation. 1600px is far more than the detector can use and
 * decodes in a few milliseconds.
 */
const DETECT_MAX_EDGE = 1600;

/**
 * Long edge of the SOURCE copy the flattened preview samples from.
 *
 * The preview's output is ~720px, and sampling a 720px result out of a 1200px source is
 * already oversampled — going to the full 12MP original would cost a 48MB allocation and a
 * multi-hundred-millisecond decode every time the user lifts a finger off a corner handle,
 * to produce pixels indistinguishable at preview size. This copy is cached per photo, so a
 * drag re-warps but never re-decodes.
 */
const PREVIEW_SRC_EDGE = 1200;

/**
 * How long the corners must sit still before the flattened preview re-warps.
 *
 * The warp is synchronous and on the main thread, so running it per pointermove would
 * fight the drag it is meant to illustrate. A corner drag emits events continuously and
 * the user is not reading the preview mid-gesture anyway — they look at it when they stop.
 * Long enough to coalesce a gesture, short enough to feel like a response to it.
 */
const PREVIEW_DEBOUNCE_MS = 200;

/** Fraction inset from each edge for the fallback quad when detection declines. */
const DEFAULT_INSET = 0.08;

/** Drawn radius of a corner handle, and the invisible radius that actually catches a
 *  finger. 24px gives a 48px target — above the 44px minimum — without a blob on screen
 *  that hides the page corner you are trying to line up. */
const HANDLE_R = 9;
const HIT_R = 24;

/**
 * The finish row's layout, as a stylesheet because the shared segmented control takes
 * a class for its group and not a style — and everything else on this screen is
 * inline, so this is the one rule that has to live somewhere. Two classes: the row
 * that holds the finish group beside the (optional) split-spreads switch, and the
 * group itself, which lays its three pills out exactly as the row does so the switch
 * reads as a fourth pill on the same line.
 */
const FINISH_CSS = `
.scan-finish-row, .scan-finish-modes { display: flex; gap: 8px; }
`;

const DEFAULT_QUAD: NormQuad = [
  { x: DEFAULT_INSET, y: DEFAULT_INSET },
  { x: 1 - DEFAULT_INSET, y: DEFAULT_INSET },
  { x: 1 - DEFAULT_INSET, y: 1 - DEFAULT_INSET },
  { x: DEFAULT_INSET, y: 1 - DEFAULT_INSET },
];

/** The whole image. The right starting quad for a page the SYSTEM scanner already
 *  cropped and perspective-corrected — an inset box would trim real content. */
const FULL_QUAD: NormQuad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** JPEG bytes → a data URL, the same storage form every other captured page uses. */
function bytesToDataUrl(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("couldn't read a scanned page"));
    reader.readAsDataURL(new Blob([bytes], { type: "image/jpeg" }));
  });
}

function decodeImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("That photo couldn't be opened."));
    im.src = dataUrl;
  });
}

/** Draw `im` into a fresh canvas at `w` x `h` and read the pixels back. */
function pixelsAt(im: HTMLImageElement, w: number, h: number): RgbaImage {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This device can't process images.");
  try {
    ctx.drawImage(im, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  } finally {
    releaseCanvas(canvas);
  }
}

/** A copy of `im` whose long edge is at most `maxEdge` — never enlarged. */
function scaledPixels(im: HTMLImageElement, maxEdge: number): RgbaImage {
  const long = Math.max(im.naturalWidth, im.naturalHeight);
  const scale = long > maxEdge ? maxEdge / long : 1;
  return pixelsAt(
    im,
    Math.max(1, Math.round(im.naturalWidth * scale)),
    Math.max(1, Math.round(im.naturalHeight * scale)),
  );
}

/** A downscaled copy for detection — see DETECT_MAX_EDGE. */
function detectionPixels(im: HTMLImageElement): RgbaImage {
  return scaledPixels(im, DETECT_MAX_EDGE);
}

/**
 * Re-decode a captured photo for the final warp, at `width` x `height` — its own size, or
 * the budget-capped one `sourceDecodeSize` chose for it (see `MAX_SOURCE_PX`). The read-back
 * is checked because the failure it guards against is silent: a canvas the WebView refused
 * returns zeros instead of throwing, and zeros would be saved as a black page.
 */
async function fullPixels(dataUrl: string, width: number, height: number): Promise<RgbaImage> {
  const im = await decodeImage(dataUrl);
  const img = pixelsAt(im, width, height);
  if (!looksPainted(img)) {
    throw new Error("That photo is too large for this device to process — try a smaller one.");
  }
  return img;
}

/** RGBA -> a data URL, for showing an in-memory warp result in an <img>. */
function pixelsToDataUrl(img: RgbaImage, quality: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This device can't process images.");
  try {
    const bitmap = ctx.createImageData(img.width, img.height);
    bitmap.data.set(img.data);
    ctx.putImageData(bitmap, 0, 0);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    releaseCanvas(canvas);
  }
}

/** NORM -> SOURCE, then back into the canonical corner order. Re-ordering matters: the
 *  user is free to drag the "top-left" handle past the others, and every downstream
 *  function assumes TL, TR, BR, BL. */
function toSourceQuad(quad: NormQuad, width: number, height: number): Quad {
  return orderCorners(quad.map((p) => ({ x: p.x * width, y: p.y * height })));
}

/** Turn a thrown value into something a player can act on. Degenerate-quad errors from
 *  the homography solve are the one failure the user can actually fix themselves, so
 *  they get their own wording instead of "singular system". */
function readableError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/degenerate|singular|infinity/i.test(msg)) {
    return "Those corners don't outline a page — drag them apart and try again.";
  }
  return msg || "Something went wrong saving that scan.";
}

function todayStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type Phase =
  /** The live viewfinder — the default way in, and where Retake/Add page return to. */
  | "camera"
  /** Waiting on the OS camera sheet or photo picker. */
  | "acquiring"
  | "editing"
  | "review"
  | "saving";

/** The rectified page as currently cropped, ready to put in an <img>. */
interface FlatPreview {
  dataUrl: string;
  width: number;
  height: number;
  /** Fraction of the width where a book fold was found, or null — drives the
   *  split chip and the dashed fold line drawn into the preview. */
  gutterFrac: number | null;
  /** The photo this preview was warped FROM. The stage stays in the editing phase from
   *  one queued page to the next, so a preview can outlive its photo by the length of a
   *  full-resolution decode; the fold it found belongs to that photo and no other. */
  srcUrl: string;
}

/** Draw the dashed fold indicator into preview pixels — drawn INTO the bitmap
 *  rather than overlaid in CSS, because the preview letterboxes with
 *  object-fit and a CSS overlay would need the letterbox geometry to agree;
 *  pixels can't disagree with themselves. */
function drawFoldLine(img: RgbaImage, x: number): void {
  const xi = Math.max(1, Math.min(img.width - 2, Math.round(x)));
  for (let y = 0; y < img.height; y++) {
    if (y % 16 >= 10) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const i = (y * img.width + xi + dx) * 4;
      img.data[i] = 64;
      img.data[i + 1] = 140;
      img.data[i + 2] = 255;
    }
  }
}

/**
 * Render the scanner at the document root instead of where it sits in the tree.
 *
 * `main` is `position: relative; z-index: 1` (styles.css), which makes it a STACKING
 * CONTEXT: every descendant is flattened into that one level however high its own z-index,
 * so the bottom nav — z-index 50, a SIBLING of `main` — painted over the scanner's shutter
 * and Cancel buttons even with the stage at 1100. The giveaway was that the scanner still
 * covered the whole screen while losing the layer fight: `position: fixed` escapes the
 * ancestor for LAYOUT but not for STACKING, and those are separate containments. Raising
 * the z-index inside the context therefore cannot fix it at any value; leaving the context
 * is the only fix.
 */
function AtRoot({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

/**
 * Full-screen scanner.
 *
 * `onCancel` fires when the user backs out with nothing saved — including an immediate
 * cancel at the camera, so backing out of the OS sheet exits the scanner rather than
 * stranding them on an empty editor. `onSaved` fires exactly once, with the pinned
 * import, and the caller (MyImports) opens it straight in the reader.
 */
export function ScanCapture({
  onCancel,
  onSaved,
}: {
  onCancel: () => void;
  onSaved: (saved: SavedImport) => void;
}) {
  const tf = useTf();
  // Start in the live viewfinder. Tapping "Scan" IS the intent to shoot, and the live
  // stage shows the page outline BEFORE the shutter — which is the whole point of it.
  const [phase, setPhase] = useState<Phase>("camera");
  // Every captured page lives in here, and nothing is persisted until Save — see
  // scanSession.ts for why the transitions are a tested value rather than useStates.
  const [session, setSession] = useState<ScanSession>(emptySession);
  // A mirror of `session` for callbacks that must NOT change identity per render.
  // CameraStage owns a MediaStream in an effect, and an unstable prop in that effect's
  // dependencies would stop and re-acquire the camera on every keystroke in the name
  // field — visible as a flickering preview and a re-prompt on some devices.
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const [detected, setDetected] = useState(false);
  const [title, setTitle] = useState(() => `Scan ${todayStamp()}`);
  const [error, setError] = useState<string | null>(null);
  /**
   * A standing explanation of a DEGRADED mode, as distinct from `error`'s "this attempt
   * failed". Kept separate because `runCapture` clears `error` on every attempt, which
   * would wipe the "the live view isn't available here" note in the same tick it was set
   * — leaving the user with a system camera sheet and no idea why the viewfinder went
   * away.
   */
  const [notice, setNotice] = useState<string | null>(null);
  // Cancel destroys unsaved, unrecoverable work, so it asks once. Armed rather than a
  // window.confirm: a native dialog on iOS steals the WKWebView focus and the "are you
  // sure" is exactly as clear inline.
  const [confirmCancel, setConfirmCancel] = useState(false);
  /**
   * Android Back means what the ✕ and the viewfinder's own button mean — see `backDecision`.
   * It used to call `onCancel` outright, which unmounts the scanner and every page in it,
   * from a viewfinder whose on-screen button reads "Back" once there are pages in hand.
   * The ✕ is disabled while the save runs, so the key holds for the same stretch.
   */
  useBackButton(() => {
    const d = backDecision(phase === "saving", phase === "camera", session, confirmCancel);
    if (d.kind === "hold") return;
    if (d.kind === "cancel") onCancel();
    else if (d.kind === "arm") setConfirmCancel(true);
    else setPhase(d.phase);
  });

  const stageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const drag = useRef<DragGrab | null>(null);

  const shot = session.draft?.shot ?? null;
  const quad = session.draft?.quad ?? DEFAULT_QUAD;
  const totalPages = pageCount(session);

  /**
   * A photo arrived — from the live stage or from the OS — so find its corners and put it
   * under the handles.
   *
   * Shared by BOTH capture routes on purpose. The live path and the picker path differ
   * only in how the bytes are obtained; everything after that (detect, normalise, seed the
   * draft) must behave identically, or the same page would crop differently depending on
   * which button the user happened to press.
   */
  const beginFromDataUrl = useCallback(async (
    dataUrl: string,
    replaceDraft: boolean,
    /**
     * Corners the LIVE preview had already locked onto, if this photo came from the camera
     * stage. Used only when detection on the still declines — see the fallback below.
     */
    liveQuad: NormQuad | null = null,
  ) => {
    const im = await decodeImage(dataUrl);
    let found: Quad | null = null;
    let nextQuad: NormQuad = DEFAULT_QUAD;
    try {
      const work = detectionPixels(im);
      found = detectPageQuad(work);
      // Detection returns SOURCE-space coords OF THE WORKING COPY, so normalise against
      // the working copy's dimensions — not the photo's.
      if (found) {
        const norm = found.map((p) => ({
          x: clamp01(p.x / work.width),
          y: clamp01(p.y / work.height),
        }));
        nextQuad = [norm[0], norm[1], norm[2], norm[3]];
      }
    } catch {
      // Detection is best-effort by design: a failure here is indistinguishable to the
      // user from a decline, and both land on the draggable fallback quad.
      found = null;
      nextQuad = DEFAULT_QUAD;
    }

    /**
     * The still-side detection declined, but the live preview had locked on. Prefer what
     * the preview found over the generic inset box.
     *
     * The two detections genuinely can disagree: the preview runs on a 256px canvas drawn
     * straight from the video, while this runs on a 1600px copy of the encoded still, so
     * they see different resamplings — plus any motion blur that got baked into the frame
     * at the moment of the shutter. When the still-side attempt is the one that loses, the
     * live corners are still a real measurement of this exact frame, and they are much
     * closer to the truth than an 8% inset rectangle. Landing the user on that box right
     * after they watched the outline turn green is the worst of both: it discards a good
     * answer AND makes the lock look like theatre.
     *
     * Note this only ever fills a GAP. A successful still-side detection always wins — it
     * saw far more pixels — and this never overrides it.
     */
    if (!found && liveQuad) nextQuad = liveQuad;

    setDetected(Boolean(found) || Boolean(liveQuad));
    const shotNow: CapturedShot = { dataUrl, width: im.naturalWidth, height: im.naturalHeight };
    // Retake replaces what is under the handles; anything else commits it first, so a
    // finished page is never overwritten by the next photo.
    setSession((s) => beginPage(s, { shot: shotNow, quad: nextQuad }, replaceDraft));
    setPhase("editing");
  }, []);

  /**
   * Take a photo (or pick one) THROUGH THE OS. `onCancelled` decides where backing out
   * lands, which differs by entry point — cancelling the very first capture closes the
   * scanner, cancelling a "Retake" keeps the shot you already had.
   */
  const runCapture = useCallback(
    async (source: ImageSource, onCancelled: () => void, replaceDraft = false) => {
      setError(null);
      setConfirmCancel(false);
      setPhase("acquiring");
      try {
        const dataUrl = await acquireImage(source);
        if (!dataUrl) {
          onCancelled();
          return;
        }
        await beginFromDataUrl(dataUrl, replaceDraft);
      } catch (e) {
        setError(readableError(e));
        // Land somewhere with a way out rather than a dead overlay: the chooser buttons in
        // "review" let them try the photo library, which is the fix on a simulator or a
        // device that denied camera access.
        setPhase("review");
      }
    },
    [beginFromDataUrl],
  );

  /**
   * Whether the NEXT capture replaces the draft or starts a new page.
   *
   * A ref, not state, because the live stage reads it asynchronously (a capture can land
   * a frame or two after the button that set it) and because changing it must not restart
   * the camera — every prop CameraStage takes has to be render-stable or the effect that
   * owns the MediaStream tears down and re-acquires on each render.
   */
  const replaceOnCapture = useRef(false);

  /** Set once the live path has proven unavailable on this device, so every later
   *  "take a photo" goes straight to the OS sheet instead of re-failing at the camera. */
  const [liveUnavailable, setLiveUnavailable] = useState(false);

  /**
   * Whether Apple's document scanner is real on this device — null until probed.
   * When it is, EVERY capture goes through it instead of the in-web viewfinder:
   * its capture stack (exposure, edge detection, auto-shutter, multi-page) is
   * the part of scanning a WebView cannot match, and its pages then flow through
   * the same finishing pipeline (deskew, finish picker, spread split) as any
   * other shot. The in-web camera remains the whole story on Android and
   * anywhere the plugin doesn't answer.
   */
  const [nativeScan, setNativeScan] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void docScanAvailable()
      .then((ok) => {
        if (!cancelled) setNativeScan(ok);
      })
      .catch(() => {
        if (!cancelled) setNativeScan(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  /** The system sheet is up — never present it twice. */
  const presentingRef = useRef(false);

  /** Present the system scanner and ingest every page it returns as a committed,
   *  full-quad page (the system already cropped and corrected them). */
  const runNativeScan = useCallback(
    (replaceDraft: boolean, onCancelled: () => void) => {
      if (presentingRef.current) return;
      presentingRef.current = true;
      // The sheet covers the app entirely; park the UI on review so there is
      // something sane behind it and when it dismisses.
      setPhase("review");
      void (async () => {
        try {
          const res = await presentDocScan();
          if (!mountedForNativeRef.current) return;
          if (res.status === "cancelled") {
            onCancelled();
            return;
          }
          if (res.status === "error") {
            // Fall back to the in-web viewfinder for this session rather than
            // dead-ending — and say so, per the standing rule about silent mode
            // switches.
            setNativeScan(false);
            setNotice("The document scanner couldn't run — using the camera instead.");
            setPhase("camera");
            return;
          }
          // A page whose bytes could not be read back is dropped by the bridge, and dropping
          // it silently is the worst version of that: nothing is written until Save, so a
          // 20-page method book quietly becomes 17 and the user finds out on a stand, with
          // the book back on the shelf. Say it here, while re-scanning is still cheap.
          if (res.pages.length < res.captured) {
            const lost = res.captured - res.pages.length;
            setNotice(
              `${lost} of ${res.captured} scanned page${res.captured === 1 ? "" : "s"} couldn't be read — scan ${lost === 1 ? "it" : "them"} again before saving.`,
            );
          }
          // Every page goes through the SAME finishing stage the camera path gets —
          // the flattened preview, the blur and glare warnings, the finish picker and
          // the spread veto — one at a time: the first becomes the draft, "Next page"
          // commits it with its decisions and begins the next, Save takes the last.
          // They used to be committed straight to review with a full-frame quad, so a
          // landscape part that the fold detector misread was cut in two at Save with
          // nothing ever shown and no way to say no (audit b1#20; Ken: same stage).
          // The pages waiting their turn are PART OF THE SESSION (`queued`): they count,
          // they save, and Cancel asks about them — kept in a ref beside it, a Retake
          // replaced them and a discarded first page stranded them behind a button
          // that needs a draft.
          const shots: CapturedShot[] = [];
          for (const bytes of res.pages) {
            const dataUrl = await bytesToDataUrl(bytes);
            const im = await decodeImage(dataUrl);
            shots.push({ dataUrl, width: im.naturalWidth, height: im.naturalHeight });
          }
          if (shots.length === 0) {
            setPhase("review");
            return;
          }
          setSession((s) =>
            beginPages(
              s,
              shots.map((shot) => ({ shot, quad: FULL_QUAD })),
              replaceDraft,
            ),
          );
          setPhase("editing");
        } catch (e) {
          if (!mountedForNativeRef.current) return;
          setError(readableError(e));
          setPhase("review");
        } finally {
          presentingRef.current = false;
        }
      })();
    },
    [],
  );
  /** Unmount guard for the async native flow (the sheet outlives fast unmounts). */
  const mountedForNativeRef = useRef(true);
  useEffect(() => {
    mountedForNativeRef.current = true;
    return () => {
      mountedForNativeRef.current = false;
    };
  }, []);

  /** Auto-capture is a per-session choice: turning it off for page 1 means page 6 too. */
  const [autoCapture, setAutoCapture] = useState(true);

  /** Go take another photo, by whichever route works here. */
  const openCamera = useCallback(
    (replaceDraft: boolean, onCancelled: () => void) => {
      setError(null);
      setConfirmCancel(false);
      replaceOnCapture.current = replaceDraft;
      if (nativeScan === true) {
        runNativeScan(replaceDraft, onCancelled);
        return;
      }
      if (liveUnavailable) {
        void runCapture("camera", onCancelled, replaceDraft);
        return;
      }
      setPhase("camera");
    },
    [nativeScan, runNativeScan, liveUnavailable, runCapture],
  );

  /**
   * The component MOUNTS in the camera phase, before the availability probe has
   * answered — so the first presentation of the system scanner happens here, the
   * moment the probe says yes. Backing out of that first sheet with nothing
   * captured is backing out of the scanner itself.
   */
  useEffect(() => {
    if (phase !== "camera" || nativeScan !== true) return;
    runNativeScan(false, () => {
      if (pageCount(sessionRef.current) === 0 && !sessionRef.current.draft) onCancel();
      else setPhase("review");
    });
  }, [phase, nativeScan, runNativeScan, onCancel]);

  const onLiveCapture = useCallback(
    (captured: CapturedShot, liveQuad: NormQuad | null) => {
      void (async () => {
        try {
          await beginFromDataUrl(captured.dataUrl, replaceOnCapture.current, liveQuad);
        } catch (e) {
          setError(readableError(e));
          setPhase("review");
        }
      })();
    },
    [beginFromDataUrl],
  );

  /**
   * The live view can't run here — permission denied, no camera, a simulator, an older
   * WebView. Fall through to the OS picker rather than dead-ending, and say why, because
   * a viewfinder that silently becomes a system sheet is more confusing than a sentence.
   */
  const onLiveUnavailable = useCallback(
    (reason: string) => {
      setLiveUnavailable(true);
      setNotice(`${reason} Using the system camera instead.`);
      void runCapture(
        "camera",
        () => setPhase(sessionRef.current.draft ? "editing" : "review"),
        replaceOnCapture.current,
      );
    },
    [runCapture],
  );

  /**
   * Measured size of the stage area, in CSS pixels.
   *
   * A ResizeObserver rather than a `window.resize` listener: the body is a flex child of a
   * `100dvh` column whose siblings (the action bar, the page strip, an error line) change
   * height as the session grows, and rotating an iPad changes it without the window ever
   * being "resized" in a way this could otherwise catch. The DISPLAY-space quad is derived
   * from this every render, so a stale measurement puts the handles beside the page.
   */
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () =>
      setBox((b) => {
        const w = el.clientWidth;
        const h = el.clientHeight;
        return b.w === w && b.h === h ? b : { w, h };
      });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("orientationchange", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("orientationchange", measure);
    };
  }, [phase]);

  /**
   * The photo's rectangle inside the stage — the single NORM -> DISPLAY conversion.
   *
   * `containRect` and not "the container", because the stage is now the whole free area of
   * a full-screen layout and its aspect has nothing to do with the photo's. The handles and
   * the crop polygon are all placed relative to this rect; using the container instead
   * would scatter them by up to half a letterbox bar in each axis.
   */
  const fit = shot ? containRect(shot.width, shot.height, box.w, box.h) : null;
  const stage = fit && fit.width > 0 ? fit : null;

  /**
   * The flattened result, and whether the user has swapped the stage over to it.
   *
   * Two ways to see it on purpose. A thumbnail is always on screen while cropping, because
   * "a bad rectification is visible immediately" only holds if seeing it costs no tap —
   * and a stretched or trapezoidal page is obvious at 110px. The full-stage toggle is for
   * when the thumbnail makes them suspicious and they want to actually read it.
   */
  const [flat, setFlat] = useState<FlatPreview | null>(null);
  const [flatError, setFlatError] = useState(false);
  const [showFlat, setShowFlat] = useState(false);
  /**
   * How the saved page is finished — "document" (the flatbed look: shadows removed,
   * grayscale, paper white), "color" (shadows removed, colour kept), or "original"
   * (the warped photo as shot). One choice for the whole scan, because a multi-page
   * scan is one document and pages that flip between looks read as a mistake.
   * "document" is the default: sheet music is ink on paper, and the whole point of
   * this scanner is beating a phone photo, not reproducing one.
   */
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>("document");
  /**
   * The capture-quality verdict for the CURRENT photo — blur (sharpness.ts) and
   * glare (glare.ts), the two defects that are cheap to fix while the paper is
   * still on the desk and expensive-to-impossible after. Keyed by the photo's
   * data URL so a retake re-judges and an unrelated re-render doesn't;
   * `dismissed` is per-photo too: "Keep" means "keep THIS shot", not "stop
   * warning me".
   *
   * Judged once per photo, on the preview-scale decode the flattened preview
   * already pays for — that scale is part of both metrics' calibration contract
   * (see sharpness.ts), which is why this does not score the full-res photo or
   * the detector's 256px copy.
   */
  const [shotWarn, setShotWarn] = useState<{
    url: string;
    blurry: boolean;
    glary: boolean;
    dismissed: boolean;
  } | null>(null);
  const shotJudgedRef = useRef<string | null>(null);
  /**
   * Save an open book as its two pages, when the fold is confidently found.
   * On by default — the split is the thing the user almost always wants, the
   * chip (shown only when a fold IS found) is the veto.
   */
  const [splitSpreads, setSplitSpreads] = useState(true);
  /** The SAME processing Save applies, given to the preview — see `processedPage`'s
   *  contract: the preview that computes its own finishing is the historical bug. */
  const processing: ScanProcessing = { enhance: enhanceMode, deskew: true, splitSpreads };
  /** The decoded, downscaled source for the preview warp, cached per photo so that a
   *  corner drag re-warps (cheap) without re-decoding (not cheap). */
  const flatSrcRef = useRef<{ dataUrl: string; pixels: RgbaImage } | null>(null);

  // Leaving the editor drops the cached source: it is megabytes, and it is per-photo, so
  // holding it while the user shoots five more pages is the memory profile the thunked
  // pipeline exists to avoid.
  useEffect(() => {
    if (phase !== "editing") {
      flatSrcRef.current = null;
      setFlat(null);
      setFlatError(false);
      setShowFlat(false);
    }
  }, [phase]);

  const shotUrl = shot?.dataUrl ?? null;
  useEffect(() => {
    if (phase !== "editing" || !shotUrl || !shot) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          let cached = flatSrcRef.current;
          if (!cached || cached.dataUrl !== shotUrl) {
            const im = await decodeImage(shotUrl);
            if (cancelled) return;
            cached = { dataUrl: shotUrl, pixels: scaledPixels(im, PREVIEW_SRC_EDGE) };
            flatSrcRef.current = cached;
          }
          const src = cached.pixels;
          // Everything stays in the DOWNSCALED copy's coordinates — quad, image size, and
          // therefore the principal point `recoverAspect` needs. Scaling the whole scene
          // uniformly leaves the recovered aspect unchanged, whereas mixing a full-res
          // quad with a downscaled image would move the principal point and quietly
          // produce a different shape from the one Save will produce.
          const srcQuad = toSourceQuad(quad, src.width, src.height);
          if (shotJudgedRef.current !== shotUrl) {
            shotJudgedRef.current = shotUrl;
            const score = sharpnessScore(src, srcQuad);
            const glare = glareFraction(src, srcQuad);
            const blurry = score !== null && score < BLURRY_BELOW;
            const glary = glare > GLARY_ABOVE;
            setShotWarn(blurry || glary ? { url: shotUrl, blurry, glary, dismissed: false } : null);
          }
          const size = previewOutputSize(srcQuad, src.width, src.height);
          // Detection always runs (splitSpreads: true) so the chip can offer the
          // split even while it is toggled off; the TOGGLE decides only whether
          // the fold line is drawn here and whether Save actually splits.
          const { page: warped, gutterX } = flattenScanPage(src, srcQuad, size.width, size.height, {
            ...processing,
            splitSpreads: true,
          });
          if (cancelled) return;
          if (gutterX !== null && splitSpreads) drawFoldLine(warped, gutterX);
          setFlat({
            dataUrl: pixelsToDataUrl(warped, 0.8),
            width: size.width,
            height: size.height,
            gutterFrac: gutterX !== null ? gutterX / size.width : null,
            srcUrl: shotUrl,
          });
          setFlatError(false);
        } catch {
          // A degenerate quad (all four corners dragged onto a line) throws out of the
          // homography solve. That is a legitimate thing for the user to be doing mid-drag
          // and must not surface as an error banner — the preview simply says it cannot
          // show one, and Save's own error path still explains it if they commit to it.
          if (cancelled) return;
          setFlat(null);
          setFlatError(true);
        }
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // `enhanceMode`/`splitSpreads` and not `processing`: the object is rebuilt
    // every render, and depending on it would re-warp on every unrelated change.
  }, [phase, shotUrl, shot, quad, enhanceMode, splitSpreads]);

  const onHandleDown = (i: number) => (e: ReactPointerEvent<SVGCircleElement>) => {
    const el = stageRef.current;
    if (!el || !stage) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = el.getBoundingClientRect();
    drag.current = { i, pointerId: e.pointerId, ...grabOffset(quad[i], rect, e.clientX, e.clientY) };
  };

  const onHandleMove = (e: ReactPointerEvent<SVGCircleElement>) => {
    const d = drag.current;
    // Ignore a move belonging to some other pointer: without pointer capture a drag can be
    // left un-cleared, and this is what stops it from hijacking the next touch. See DragGrab.
    if (!d || d.pointerId !== e.pointerId) return;
    const el = stageRef.current;
    if (!el) return;
    // Re-read the rect every move rather than trusting one from pointer-down — the stage
    // moves and resizes mid-gesture on rotation. See `dragToNorm`.
    const p = dragToNorm(d, el.getBoundingClientRect(), e.clientX, e.clientY);
    if (!p) return;
    setSession((s) => {
      const q = s.draft?.quad;
      if (!q) return s;
      const next: Pt[] = [q[0], q[1], q[2], q[3]];
      next[d.i] = p;
      return setDraftQuad(s, [next[0], next[1], next[2], next[3]]);
    });
  };

  const onHandleUp = (e: ReactPointerEvent<SVGCircleElement>) => {
    if (drag.current && drag.current.pointerId !== e.pointerId) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  /** The split the draft on screen was shown — see `splitShown`. Stamped on the draft at
   *  every commit, so Save cannot disagree with the stage. */
  const shownSplit = (): number | null | undefined => splitShown(flat, shotUrl, splitSpreads);

  const addPage = () => {
    if (!shot) return;
    setSession((s) => commitDraft(decideDraft(s, shownSplit())));
    openCamera(false, () => setPhase("review"));
  };

  /** Commit the page on screen with its decisions and bring up the next one waiting. */
  const nextQueuedPage = () => {
    if (!shot) return;
    setError(null);
    setDetected(false);
    // The preview belongs to the page leaving the stage; the next one warps its own.
    setFlat(null);
    setSession((s) => {
      const next = nextPage(decideDraft(s, shownSplit()));
      setPhase(next.draft ? "editing" : "review");
      return next;
    });
  };

  /** Reject just this photo. Without it, Cancel was the only button that meant "no" —
   *  and Cancel took every other page with it. */
  const discardShot = () => {
    setError(null);
    setSession((s) => {
      const next = discardDraft(s);
      setPhase(next.draft ? "editing" : "review");
      return next;
    });
  };

  const recropPage = (index: number) => {
    setError(null);
    setDetected(false);
    // The draft being put away keeps the split it was shown, like every other commit:
    // left undecided, a spread the player had vetoed was judged again at Save under
    // whatever the toggle said by then.
    setSession((s) => editPage(decideDraft(s, shownSplit()), index));
    setFlat(null);
    setPhase("editing");
  };

  const deletePage = (index: number) => {
    setError(null);
    setSession((s) => {
      const next = removePage(s, index);
      setPhase(next.draft ? "editing" : "review");
      return next;
    });
  };

  const save = async () => {
    const all = collectPages(decideDraft(session, shownSplit()));
    if (all.length === 0) {
      setError("Take a photo of the page first.");
      return;
    }
    setError(null);
    setPhase("saving");
    try {
      const scanPages: ScanPage[] = all.map((p) => {
        // The quad is in the decoded image's pixels, so it is built from the same size the
        // decode is capped to — a photo past the canvas budget shrinks both together.
        const size = sourceDecodeSize(p.shot.width, p.shot.height);
        return {
          // Thunk, not a decoded image: one page in memory at a time (see the module note).
          image: () => fullPixels(p.shot.dataUrl, size.width, size.height),
          quad: toSourceQuad(p.quad, size.width, size.height),
          gutterFrac: p.gutterFrac,
        };
      });
      const { bytes, pageSizes } = await scanPagesToPdf(scanPages, encodeJpeg, processing);
      const res = await captureBytes(
        bytes,
        "scan.pdf",
        { title: title.trim() || `Scan ${todayStamp()}`, source: "scan" },
        scannedPdfMeta(pageSizes),
      );
      if (!res.savedImport) {
        setError(res.error ?? "Couldn't save that scan on this device.");
        setPhase(shot ? "editing" : "review");
        return;
      }
      onSaved(res.savedImport);
    } catch (e) {
      // Never strand the user on "Saving…": every failure path puts the editor back with
      // the pages intact, so they can retry or re-drag the corners.
      setError(readableError(e));
      setPhase(shot ? "editing" : "review");
    }
  };

  const busy = phase === "acquiring" || phase === "saving";
  const pill = { padding: "6px 12px" } as const;

  /** Insets for CONTROLS only — the image areas stay full-bleed. Written as `calc` over
   *  `env()` so a device without safe areas (every desktop browser) reduces to the plain
   *  padding rather than to zero. */
  const safeTop = "env(safe-area-inset-top, 0px)";
  const safeBottom = "env(safe-area-inset-bottom, 0px)";
  const safeLeft = "env(safe-area-inset-left, 0px)";
  const safeRight = "env(safe-area-inset-right, 0px)";

  /**
   * The scanner-level Cancel / Save pair.
   *
   * Extracted because it has to render in two different places — the camera stage's own
   * control bar (which covers the whole screen, so it cannot render underneath) and this
   * component's action bar — while remaining ONE confirmation state machine. Duplicating
   * it would give the two copies independent `confirmCancel` state, and a two-tap
   * confirmation that resets when you change screens is not a confirmation.
   */
  const cancelAndSave = (
    <div style={{ display: "flex", gap: 10, width: "100%" }}>
      {/* Cancel throws away work that exists nowhere else — nothing is written until
          Save — so when there is something to lose it takes two taps. */}
      <button
        type="button"
        className="tonal"
        style={{ flex: 1 }}
        onClick={() => {
          if (!hasUnsavedWork(session) || confirmCancel) {
            onCancel();
            return;
          }
          setConfirmCancel(true);
        }}
        disabled={phase === "saving"}
      >
        {confirmCancel ? "Discard" : "Cancel"}
      </button>
      {confirmCancel && (
        <button
          type="button"
          className="tonal"
          style={{ flex: 1 }}
          onClick={() => setConfirmCancel(false)}
        >
          Keep scanning
        </button>
      )}
      <button
        type="button"
        className="primary"
        style={{ flex: 1 }}
        onClick={() => void save()}
        disabled={busy || totalPages === 0}
      >
        {phase === "saving"
          ? "Saving…"
          : totalPages > 1
            ? `Save ${totalPages} pages`
            : "Save"}
      </button>
    </div>
  );

  const confirmLine = confirmCancel && (
    <p className="hint" style={{ margin: 0 }} role="alert">
      Discard {totalPages === 1 ? "this page" : `all ${totalPages} pages`}? This can't be
      undone — tap Discard again to confirm.
    </p>
  );

  /**
   * The live viewfinder, full-screen and on its own.
   *
   * Returned INSTEAD of the shell rather than nested inside it, because the camera stage
   * is itself a fixed full-viewport surface: nesting it would leave the shell's header and
   * action bar rendered underneath, invisible but still focusable by a screen reader and
   * still measured by the ResizeObserver above. It owns the camera hardware, so it is
   * genuinely UNMOUNTED — not hidden — the moment we leave this phase; a display:none
   * <video> keeps its MediaStream, and with it the camera indicator, very much alive.
   */
  if (phase === "camera") {
    // Until the availability probe answers, and while the SYSTEM scanner is the
    // capture path, there is nothing of ours to show: mounting CameraStage would
    // grab the camera hardware the system sheet is about to need. A black surface
    // for the probe's few milliseconds beats a viewfinder that flashes and dies.
    if (nativeScan !== false) {
      return (
        <AtRoot>
          <div
            role="dialog"
            aria-label="Scan a page"
            style={{ position: "fixed", inset: 0, zIndex: 60, background: "#000" }}
          />
        </AtRoot>
      );
    }
    return (
      <AtRoot>
      <div role="dialog" aria-label="Scan a page">
        <CameraStage
          onCapture={onLiveCapture}
          onUnavailable={onLiveUnavailable}
          onCancel={() => {
            // Backing out of the camera with pages in hand returns to the review list
            // rather than discarding them; with nothing captured it closes the scanner.
            if (hasUnsavedWork(session)) setPhase(session.draft ? "editing" : "review");
            else onCancel();
          }}
          onUseSystemCamera={() =>
            void runCapture(
              "camera",
              () => setPhase(session.draft ? "editing" : "review"),
              replaceOnCapture.current,
            )
          }
          onUsePhotos={() =>
            void runCapture(
              "photos",
              () => setPhase(session.draft ? "editing" : "review"),
              replaceOnCapture.current,
            )
          }
          autoCapture={autoCapture}
          onAutoCaptureChange={setAutoCapture}
          pageCount={session.committed.length}
          /* Save and the two-tap Cancel only mean anything once a page exists; before
             that the only real action is the stage's own Cancel, and a permanently
             disabled Save over a viewfinder is noise. */
          footer={
            totalPages > 0 ? (
              <div style={{ width: "min(520px, 100%)", display: "grid", gap: 6 }}>
                {confirmLine}
                {cancelAndSave}
              </div>
            ) : undefined
          }
        />
      </div>
      </AtRoot>
    );
  }

  return (
    <AtRoot>
    <div
      role="dialog"
      aria-label="Scan a page"
      style={{
        position: "fixed",
        // See the module note: `inset: 0` is the floor, `100dvh` refines it where the
        // browser supports dynamic viewport units and is simply dropped where it does not.
        inset: 0,
        height: "100dvh",
        zIndex: 1100,
        // Swallow touch gestures for the WHOLE overlay, not just the image stage.
        //
        // `position: fixed` stops this element from scrolling; it does not stop a touchmove
        // that lands on it from scrolling the DOCUMENT underneath. LibrarySearch renders the
        // scanner over a long results list, so without this a drag anywhere outside the
        // stage — the letterbox bars, the header, the hint text — rubber-bands and scrolls
        // that list behind the overlay, and leaves it at a random offset once the scanner
        // closes. The bars are exactly where a thumb rests: a 4:3 photo in a landscape iPad
        // body leaves ~200px of them down each side.
        //
        // `touchAction: none` is the fix and `overscrollBehavior: contain` is the backstop
        // for the scroll chaining `touch-action` alone does not cover. The control bar below
        // re-enables vertical panning for itself, because it genuinely does scroll.
        touchAction: "none",
        overscrollBehavior: "contain",
        background: "var(--bg, #101010)",
        color: "var(--text, #fff)",
        display: "flex",
        flexDirection: "column",
        // No tap-outside-to-dismiss: on iOS a stray click fires the instant the native
        // camera sheet closes and would throw away the shot just taken.
      }}
    >
      <header
        style={{
          padding: `calc(${safeTop} + 10px) calc(${safeRight} + 14px) 8px calc(${safeLeft} + 14px)`,
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <h3 className="cropper-title" style={{ margin: 0, flex: 1 }}>
          Scan a page{totalPages > 1 ? ` — ${totalPages} pages` : ""}
        </h3>
        {phase === "editing" && shot && (
          <button
            type="button"
            className="tonal"
            style={pill}
            onClick={() => setShowFlat((v) => !v)}
          >
            {showFlat ? "Show photo" : "Show flattened"}
          </button>
        )}
      </header>

      {/*
        The blur warning: one line, at capture time, while the paper is still on the
        desk — the only moment a retake is cheap. Amber, not red: the shot may still
        be usable (large print survives blur that kills ossia staves), so the user
        keeps the veto both ways. "Keep" dismisses for THIS photo only.
      */}
      {phase === "editing" &&
        shot &&
        shotWarn &&
        !shotWarn.dismissed &&
        shotWarn.url === shot.dataUrl && (
          <div
            role="alert"
            style={{
              margin: `0 calc(${safeRight} + 14px) 8px calc(${safeLeft} + 14px)`,
              padding: "8px 12px",
              borderRadius: 10,
              background: "rgba(255,180,40,0.16)",
              border: "1px solid rgba(255,180,40,0.55)",
              color: "#ffd48a",
              display: "flex",
              alignItems: "center",
              gap: 10,
              fontSize: "0.8125rem",
            }}
          >
            <span style={{ flex: 1 }}>
              {shotWarn.blurry && shotWarn.glary
                ? "This shot looks blurry, and light is reflecting off the page — a retake will read much better."
                : shotWarn.blurry
                  ? "This shot looks blurry — it may be hard to read once saved."
                  : "Light is reflecting off the page and washing it out — tilt the phone or turn from the light."}
            </span>
            <button type="button" className="tonal" style={pill} onClick={discardShot}>
              Retake
            </button>
            <button
              type="button"
              className="tonal"
              style={pill}
              onClick={() => setShotWarn((b) => (b ? { ...b, dismissed: true } : b))}
            >
              Keep
            </button>
          </div>
        )}

      {/*
        The image area: everything left over after the header and the action bar, and
        black, because a photographed page letterboxes against black far more legibly than
        against a themed surface. `minHeight: 0` is load-bearing — without it a flex child
        refuses to shrink below its content and the action bar is pushed off the bottom of
        the screen on a short landscape viewport.
      */}
      <div
        ref={bodyRef}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          background: "#000",
          overflow: "hidden",
        }}
      >
        {(phase === "editing" || phase === "saving") && shot && stage && !showFlat && (
          <div
            ref={stageRef}
            style={{
              position: "absolute",
              left: stage.x,
              top: stage.y,
              width: stage.width,
              height: stage.height,
              touchAction: "none",
              userSelect: "none",
              cursor: "default",
            }}
          >
            <img
              src={shot.dataUrl}
              alt=""
              draggable={false}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
              }}
            />
            <svg
              width={stage.width}
              height={stage.height}
              style={{ position: "absolute", inset: 0 }}
              aria-hidden={phase === "saving"}
            >
              {/* Dim everything outside the quad so the crop reads at a glance. */}
              <polygon
                points={quad.map((p) => `${p.x * stage.width},${p.y * stage.height}`).join(" ")}
                fill="rgba(255,255,255,0.10)"
                stroke="#ffffff"
                strokeWidth={2}
              />
              {quad.map((p, i) => (
                <g key={i}>
                  <circle
                    cx={p.x * stage.width}
                    cy={p.y * stage.height}
                    r={HANDLE_R}
                    fill="#ffffff"
                    stroke="rgba(0,0,0,0.6)"
                    strokeWidth={2}
                    pointerEvents="none"
                  />
                  {/* Separate, invisible, finger-sized target over the drawn handle. */}
                  <circle
                    cx={p.x * stage.width}
                    cy={p.y * stage.height}
                    r={HIT_R}
                    fill="transparent"
                    style={{ cursor: "grab" }}
                    aria-label={tf("Page corner {n}", { n: i + 1 })}
                    onPointerDown={phase === "editing" ? onHandleDown(i) : undefined}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleUp}
                  />
                </g>
              ))}
            </svg>
          </div>
        )}

        {/* The flattened page taking over the stage — the "let me actually read it" view. */}
        {(phase === "editing" || phase === "saving") && showFlat && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              padding: 8,
            }}
          >
            {flat ? (
              <img
                src={flat.dataUrl}
                alt="The page as it will be saved: perspective corrected, straightened, and cleaned up"
                style={{ minHeight: 0, maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
              />
            ) : (
              <span className="hint" style={{ color: "#bbb" }}>
                {flatError
                  ? "Those corners don't outline a page yet."
                  : "Flattening a preview…"}
              </span>
            )}
            {/*
              The finish picker lives HERE, on the flattened view, because this is the
              only place the choice can be seen doing anything — the preview above
              re-renders with the chosen finish, exactly as Save will produce it.
              "Scan" is the flatbed look and the default; "Color" for covers and
              coloured markings; "Photo" is the untouched warp, the escape hatch every
              automatic judgement owes the user.
            */}
            <style>{FINISH_CSS}</style>
            <div className="scan-finish-row">
              <Segmented<EnhanceMode>
                label="Page finish"
                className="scan-finish-modes"
                value={enhanceMode}
                onChange={setEnhanceMode}
                options={(
                  [
                    ["document", "Scan"],
                    ["color", "Color"],
                    ["original", "Photo"],
                  ] as const
                ).map(([mode, label]) => ({
                  key: mode,
                  label,
                  disabled: phase !== "editing",
                  // Dressed inline, not by the app's pill: this sits on the flattened page
                  // over a black stage, and the `.segmented` look is scoped to that class
                  // precisely so a site like this one keeps its own.
                  style: {
                    padding: "6px 14px",
                    borderRadius: 999,
                    border:
                      enhanceMode === mode
                        ? "1px solid #fff"
                        : "1px solid rgba(255,255,255,0.35)",
                    background: enhanceMode === mode ? "rgba(255,255,255,0.92)" : "rgba(0,0,0,0.55)",
                    color: enhanceMode === mode ? "#000" : "#eee",
                    font: "inherit",
                    fontSize: "0.8125rem",
                  },
                }))}
              />
              {/* Only offered when a fold was actually found — a page that isn't
                  an open book never shows it. Save splits along the dashed line.
                  A sibling of the finish group, not a member: it is a switch, and a
                  radiogroup that contained one announced four radios with an odd one
                  out that the arrow keys could never reach. */}
              {flat?.gutterFrac != null && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={splitSpreads}
                  disabled={phase !== "editing"}
                  onClick={() => setSplitSpreads((v) => !v)}
                  style={{
                    padding: "6px 14px",
                    borderRadius: 999,
                    border: splitSpreads ? "1px solid #8fc1ff" : "1px solid rgba(255,255,255,0.35)",
                    background: splitSpreads ? "rgba(64,140,255,0.28)" : "rgba(0,0,0,0.55)",
                    color: splitSpreads ? "#cfe4ff" : "#eee",
                    font: "inherit",
                    fontSize: "0.8125rem",
                  }}
                >
                  {splitSpreads ? "Splits into 2 pages" : "Keep as 1 page"}
                </button>
              )}
            </div>
          </div>
        )}

        {/*
          The always-on thumbnail. Pinned over the stage rather than given its own row
          because screen area here is the crop's precision, and this needs to be seen, not
          studied — a trapezoid or a squashed page is unmistakable at this size. Tapping it
          is the same toggle as the header button, since a small image of the thing you are
          suspicious about is the thing you will reach for.
        */}
        {phase === "editing" && shot && !showFlat && (
          <button
            type="button"
            onClick={() => setShowFlat(true)}
            aria-label="Show the flattened page full size"
            style={{
              position: "absolute",
              right: `calc(${safeRight} + 10px)`,
              bottom: 10,
              padding: 4,
              border: "1px solid rgba(255,255,255,0.5)",
              borderRadius: 6,
              background: "rgba(0,0,0,0.65)",
              display: "grid",
              gap: 3,
              justifyItems: "center",
            }}
          >
            {flat ? (
              <img
                src={flat.dataUrl}
                alt=""
                style={{ display: "block", maxWidth: 96, maxHeight: 110, objectFit: "contain" }}
              />
            ) : (
              <span
                style={{
                  display: "grid",
                  placeItems: "center",
                  width: 72,
                  height: 92,
                  color: "#ccc",
                  fontSize: "0.62rem",
                  textAlign: "center",
                  padding: 4,
                }}
              >
                {flatError ? "No page outlined" : "Flattening…"}
              </span>
            )}
            <span style={{ color: "#fff", fontSize: "0.62rem" }}>Result</span>
          </button>
        )}

        {/* Non-stage phases put their message in the middle of the same area, so the
            layout never jumps between phases. */}
        {(phase === "acquiring" || phase === "review" || (phase === "saving" && !shot)) && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 16 }}>
            <p className="hint" style={{ margin: 0, color: "#ccc", textAlign: "center" }} aria-live="polite">
              {phase === "acquiring"
                ? "Opening the camera…"
                : phase === "saving"
                  ? "Flattening and saving…"
                  : totalPages === 0
                    ? "No page captured yet. Take a photo, or choose one from your photos."
                    : `${totalPages} page${totalPages === 1 ? "" : "s"} captured. Add another page, or save.`}
            </p>
          </div>
        )}
      </div>

      {/* The control bar. Scrolls internally rather than growing, so a session with eight
          pages in the strip cannot push Save off a landscape phone. */}
      <div
        style={{
          padding: `10px calc(${safeRight} + 14px) calc(${safeBottom} + 12px) calc(${safeLeft} + 14px)`,
          display: "grid",
          gap: 8,
          maxHeight: "48%",
          overflowY: "auto",
          // The one surface in the overlay that SHOULD scroll, so it opts back in to
          // vertical panning that the root's `touchAction: none` otherwise swallows.
          // `overscrollBehavior: contain` stops the scroll from chaining to the document
          // once this bar hits its top or bottom — the same bleed-through the root guards
          // against, arriving by the one route the root cannot block.
          touchAction: "pan-y",
          overscrollBehavior: "contain",
        }}
      >
        {phase === "saving" && shot && (
          <p className="hint" style={{ margin: 0 }} aria-live="polite">
            Flattening {totalPages === 1 ? "the page" : `${totalPages} pages`} and saving… this
            takes a moment.
          </p>
        )}

        {phase === "editing" && (
          <p className="hint" style={{ margin: 0 }}>
            {detected
              ? "Check the outline sits on the page edges — drag any corner to adjust."
              : "Drag the corners to the page edges."}{" "}
            The thumbnail shows how the page will actually come out.
          </p>
        )}

        {(phase === "editing" || phase === "review") && (
          <label style={{ display: "grid", gap: 4, fontSize: "0.8rem" }}>
            Name
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tf("Scan {date}", { date: todayStamp() })}
              style={{ width: "100%", padding: "8px 10px", borderRadius: 8 }}
            />
          </label>
        )}

        {notice && (
          <p className="hint" style={{ margin: 0 }}>
            {notice}
          </p>
        )}

        {error && (
          <p className="form-error" style={{ margin: 0 }} role="alert">
            {error}
          </p>
        )}

        {(phase === "editing" || phase === "review") && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className="tonal"
              style={pill}
              disabled={busy}
              onClick={() =>
                openCamera(Boolean(shot), () => setPhase(shot ? "editing" : "review"))
              }
            >
              {shot ? "Retake" : "Take photo"}
            </button>
            {/* The photos path is not a nicety: simulators have no camera, and on the web
                this is the only way to exercise the scanner at all. */}
            <button
              type="button"
              className="tonal"
              style={pill}
              disabled={busy}
              onClick={() =>
                void runCapture("photos", () => setPhase(shot ? "editing" : "review"), Boolean(shot))
              }
            >
              Choose from photos
            </button>
            <button
              type="button"
              className="tonal"
              style={pill}
              disabled={busy || !shot}
              onClick={session.queued.length > 0 ? nextQueuedPage : addPage}
            >
              {session.queued.length > 0
                ? tf("Next page ({n} of {total})", {
                    n: totalPages - session.queued.length,
                    total: totalPages,
                  })
                : "Add page"}
            </button>
            {/* Rejecting THIS photo must not mean rejecting the session — without this
                button Cancel is the only thing that reads as "no". */}
            <button
              type="button"
              className="tonal"
              style={pill}
              disabled={busy || !shot}
              onClick={discardShot}
            >
              Discard photo
            </button>
          </div>
        )}

        {/* Added pages stay reachable: a mis-cropped page 3 of 6 is fixed in place
            instead of costing the other five. */}
        {(phase === "editing" || phase === "review") && session.committed.length > 0 && (
          <div style={{ display: "grid", gap: 6 }}>
            <span className="hint" style={{ fontSize: "0.75rem" }}>
              Captured pages
            </span>
            <ul
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              {session.committed.map((p, i) => (
                <li
                  key={`${i}-${p.shot.dataUrl.slice(-24)}`}
                  style={{ display: "grid", gap: 4, justifyItems: "center" }}
                >
                  <img
                    src={p.shot.dataUrl}
                    alt={tf("Page {n}", { n: i + 1 })}
                    style={{
                      width: 56,
                      height: 72,
                      objectFit: "cover",
                      borderRadius: 6,
                      // The page being re-cropped is called out, otherwise the editor
                      // above it looks like it belongs to a brand-new photo.
                      outline: session.draftIndex === i ? "2px solid currentColor" : "none",
                    }}
                  />
                  <span style={{ fontSize: "0.7rem" }}>{i + 1}</span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="tonal"
                      style={{ padding: "2px 6px", fontSize: "0.7rem" }}
                      disabled={busy}
                      onClick={() => recropPage(i)}
                    >
                      Crop
                    </button>
                    <button
                      type="button"
                      className="tonal"
                      style={{ padding: "2px 6px", fontSize: "0.7rem" }}
                      disabled={busy}
                      aria-label={tf("Remove page {n}", { n: i + 1 })}
                      onClick={() => deletePage(i)}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {confirmLine}
        {cancelAndSave}
      </div>
    </div>
    </AtRoot>
  );
}
