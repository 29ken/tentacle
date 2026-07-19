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
 * (detectPage, warp, pipeline). That split is deliberate: the geometry is the part that
 * breaks subtly, so it lives where vitest can reach it.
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
 *             never stored, so it can never drift.
 *
 * RESOLUTION, similarly: detection runs on a downscaled copy (a 12MP photo is 48MB as
 * RGBA and `getImageData` on it stalls a phone), but the final warp re-decodes the
 * original data URL at FULL resolution. Warping the downscaled copy would be the easy
 * shortcut and it is the difference between a crisp scan and a blurry one — the whole
 * point of the feature is that the result stays legible when you zoom in on a semiquaver.
 * Only one page is decoded at a time (pipeline takes a thunk) so a five-page scan doesn't
 * hold five 48MB buffers and get the tab killed.
 *
 * NOTE ON @capacitor IMPORTS: nothing here dynamically imports a Capacitor module. This
 * component is itself lazily loaded by LibrarySearch, and in WKWebView a dynamic import
 * nested inside a lazy chunk can never settle — the promise just hangs and the UI sits on
 * "Opening…" forever. `acquireImage` handles its own plugin loading from an eagerly-loaded
 * module; pdf.js is the one dynamic import, and it is deliberately not a Capacitor one.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { acquireImage, type ImageSource } from "../../ui/pickImage.ts";
import { captureBytes } from "../importCapture.ts";
import type { SavedImport } from "../../state/useImports.ts";
import type { Pt, Quad, RgbaImage } from "./geom.ts";
import { orderCorners } from "./perspective.ts";
import { detectPageQuad } from "./detectPage.ts";
import { CameraStage } from "./CameraStage.tsx";
import { scanPagesToPdf, type ScanPage } from "./pipeline.ts";
import {
  beginPage,
  collectPages,
  commitDraft,
  discardDraft,
  editPage,
  emptySession,
  hasUnsavedWork,
  pageCount,
  removePage,
  setDraftQuad,
  type CapturedShot,
  type NormQuad,
  type ScanSession,
} from "./scanSession.ts";

/**
 * Long edge of the copy we run detection on. Not about accuracy — detectPageQuad
 * downsamples to 256px internally regardless — but about the cost of getting there:
 * `getImageData` on a full 12MP frame allocates ~48MB and blocks the main thread long
 * enough to drop the capture animation. 1600px is far more than the detector can use and
 * decodes in a few milliseconds.
 */
const DETECT_MAX_EDGE = 1600;

/**
 * JPEG quality for the flattened page. 0.82 sits just above the knee where JPEG starts
 * ringing around high-contrast thin strokes — and a staff line is exactly that, so the
 * artefacts would land on the one thing the page is for. Below ~0.75 stems and ledger
 * lines visibly fringe; above ~0.9 the file grows fast for detail that is camera noise
 * on paper texture, and these are stored on the device.
 */
const JPEG_QUALITY = 0.82;

/** Fraction inset from each edge for the fallback quad when detection declines. */
const DEFAULT_INSET = 0.08;

/** Drawn radius of a corner handle, and the invisible radius that actually catches a
 *  finger. 24px gives a 48px target — above the 44px minimum — without a blob on screen
 *  that hides the page corner you are trying to line up. */
const HANDLE_R = 9;
const HIT_R = 24;

const DEFAULT_QUAD: NormQuad = [
  { x: DEFAULT_INSET, y: DEFAULT_INSET },
  { x: 1 - DEFAULT_INSET, y: DEFAULT_INSET },
  { x: 1 - DEFAULT_INSET, y: 1 - DEFAULT_INSET },
  { x: DEFAULT_INSET, y: 1 - DEFAULT_INSET },
];

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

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
  ctx.drawImage(im, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/** A downscaled copy for detection — see DETECT_MAX_EDGE. */
function detectionPixels(im: HTMLImageElement): RgbaImage {
  const long = Math.max(im.naturalWidth, im.naturalHeight);
  const scale = long > DETECT_MAX_EDGE ? DETECT_MAX_EDGE / long : 1;
  return pixelsAt(
    im,
    Math.max(1, Math.round(im.naturalWidth * scale)),
    Math.max(1, Math.round(im.naturalHeight * scale)),
  );
}

/** Re-decode a captured photo at FULL resolution, for the final warp only. */
async function fullPixels(dataUrl: string): Promise<RgbaImage> {
  const im = await decodeImage(dataUrl);
  return pixelsAt(im, im.naturalWidth, im.naturalHeight);
}

/** The canvas-backed JPEG encoder injected into the (DOM-free) pipeline. */
async function encodeJpeg(img: RgbaImage): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This device can't process images.");
  const bitmap = ctx.createImageData(img.width, img.height);
  bitmap.data.set(img.data);
  ctx.putImageData(bitmap, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
  );
  if (!blob) throw new Error("Couldn't compress the scanned page.");
  return new Uint8Array(await blob.arrayBuffer());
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

/**
 * Full-screen scanner overlay.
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

  const stageRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; rect: DOMRect; dx: number; dy: number } | null>(null);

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

  /** Auto-capture is a per-session choice: turning it off for page 1 means page 6 too. */
  const [autoCapture, setAutoCapture] = useState(true);

  /** Go take another photo, by whichever route works here. */
  const openCamera = useCallback(
    (replaceDraft: boolean, onCancelled: () => void) => {
      setError(null);
      setConfirmCancel(false);
      replaceOnCapture.current = replaceDraft;
      if (liveUnavailable) {
        void runCapture("camera", onCancelled, replaceDraft);
        return;
      }
      setPhase("camera");
    },
    [liveUnavailable, runCapture],
  );

  const onLiveCapture = useCallback(
    (shot: CapturedShot, liveQuad: NormQuad | null) => {
      void (async () => {
        try {
          await beginFromDataUrl(shot.dataUrl, replaceOnCapture.current, liveQuad);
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

  // Stage size: the photo's aspect fitted into the available width and roughly half the
  // viewport height. Recomputed on resize/rotate so the DISPLAY-space quad follows.
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const compute = () =>
      setBox({
        w: wrapRef.current?.clientWidth ?? 0,
        h: Math.max(200, Math.round(window.innerHeight * 0.5)),
      });
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [phase]);

  let stage: { w: number; h: number } | null = null;
  if (shot && box.w > 0) {
    const aspect = shot.width / shot.height;
    let w = box.w;
    let h = w / aspect;
    if (h > box.h) {
      h = box.h;
      w = h * aspect;
    }
    stage = { w: Math.round(w), h: Math.round(h) };
  }

  const onHandleDown = (i: number) => (e: ReactPointerEvent<SVGCircleElement>) => {
    const el = stageRef.current;
    if (!el || !stage) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = el.getBoundingClientRect();
    // Remember the grab offset so the corner doesn't teleport to the fingertip — on a
    // phone the finger covers the corner, and a jump makes fine alignment impossible.
    drag.current = {
      i,
      rect,
      dx: quad[i].x * rect.width - (e.clientX - rect.left),
      dy: quad[i].y * rect.height - (e.clientY - rect.top),
    };
  };

  const onHandleMove = (e: ReactPointerEvent<SVGCircleElement>) => {
    const d = drag.current;
    if (!d) return;
    const x = clamp01((e.clientX - d.rect.left + d.dx) / d.rect.width);
    const y = clamp01((e.clientY - d.rect.top + d.dy) / d.rect.height);
    setSession((s) => {
      const q = s.draft?.quad;
      if (!q) return s;
      const next: Pt[] = [q[0], q[1], q[2], q[3]];
      next[d.i] = { x, y };
      return setDraftQuad(s, [next[0], next[1], next[2], next[3]]);
    });
  };

  const onHandleUp = (e: ReactPointerEvent<SVGCircleElement>) => {
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const addPage = () => {
    if (!shot) return;
    setSession(commitDraft);
    openCamera(false, () => setPhase("review"));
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
    setSession((s) => editPage(s, index));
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
    const all = collectPages(session);
    if (all.length === 0) {
      setError("Take a photo of the page first.");
      return;
    }
    setError(null);
    setPhase("saving");
    try {
      const scanPages: ScanPage[] = all.map((p) => ({
        // Thunk, not a decoded image: one page in memory at a time (see the module note).
        image: () => fullPixels(p.shot.dataUrl),
        quad: toSourceQuad(p.quad, p.shot.width, p.shot.height),
      }));
      const bytes = await scanPagesToPdf(scanPages, encodeJpeg);
      // pdf.js is heavy and only needed to read back the page count — same lazy import
      // MyImports uses for a picked file. Explicitly NOT a Capacitor module (see above).
      const { pdfMeta } = await import("../pdfjs.ts");
      const res = await captureBytes(
        bytes,
        "scan.pdf",
        { title: title.trim() || `Scan ${todayStamp()}`, source: "scan" },
        pdfMeta,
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

  return (
    <div className="cropper-scrim" role="dialog" aria-label="Scan a page">
      {/* No tap-outside-to-dismiss: on iOS a stray click fires the instant the native
          camera sheet closes and would throw away the shot just taken. */}
      <div className="cropper-card" style={{ maxWidth: 520, gap: 12 }}>
        <h3 className="cropper-title">
          Scan a page{totalPages > 1 ? ` — ${totalPages} pages` : ""}
        </h3>

        {phase === "acquiring" && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }}>
            Opening the camera…
          </p>
        )}

        {/* The live viewfinder. It owns the camera hardware, so it is UNMOUNTED — not
            hidden — the moment we leave this phase; a display:none <video> keeps its
            MediaStream, and with it the camera indicator, very much alive. */}
        {phase === "camera" && (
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
          />
        )}

        {phase === "saving" && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }} aria-live="polite">
            Flattening {totalPages === 1 ? "the page" : `${totalPages} pages`} and saving… this
            takes a moment.
          </p>
        )}

        {phase === "review" && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }}>
            {totalPages === 0
              ? "No page captured yet. Take a photo, or choose one from your photos."
              : `${totalPages} page${totalPages === 1 ? "" : "s"} captured. Add another page, or save.`}
          </p>
        )}

        {/* The wrapper is always mounted while editing so its width can be measured
            before the stage (which depends on that width) can be sized. */}
        {(phase === "editing" || phase === "saving") && shot && (
          <div ref={wrapRef} style={{ width: "100%", display: "flex", justifyContent: "center" }}>
            {stage && (
              <div
                ref={stageRef}
                className="cropper-stage"
                style={{ width: stage.w, height: stage.h, touchAction: "none", cursor: "default" }}
              >
                <img
                  src={shot.dataUrl}
                  alt=""
                  draggable={false}
                  className="cropper-img"
                  style={{ width: stage.w, height: stage.h, pointerEvents: "none" }}
                />
                <svg
                  width={stage.w}
                  height={stage.h}
                  style={{ position: "absolute", inset: 0 }}
                  aria-hidden={phase === "saving"}
                >
                  {/* Dim everything outside the quad so the crop reads at a glance. */}
                  <polygon
                    points={quad.map((p) => `${p.x * stage.w},${p.y * stage.h}`).join(" ")}
                    fill="rgba(255,255,255,0.10)"
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                  {quad.map((p, i) => (
                    <g key={i}>
                      <circle
                        cx={p.x * stage.w}
                        cy={p.y * stage.h}
                        r={HANDLE_R}
                        fill="#ffffff"
                        stroke="rgba(0,0,0,0.6)"
                        strokeWidth={2}
                        pointerEvents="none"
                      />
                      {/* Separate, invisible, finger-sized target over the drawn handle. */}
                      <circle
                        cx={p.x * stage.w}
                        cy={p.y * stage.h}
                        r={HIT_R}
                        fill="transparent"
                        style={{ cursor: "grab" }}
                        aria-label={`Page corner ${i + 1}`}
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
          </div>
        )}

        {phase === "editing" && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }}>
            {detected
              ? "Check the outline sits on the page edges — drag any corner to adjust."
              : "Drag the corners to the page edges."}
          </p>
        )}

        {(phase === "editing" || phase === "review") && (
          <label style={{ width: "100%", display: "grid", gap: 4, fontSize: "0.8rem" }}>
            Name
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`Scan ${todayStamp()}`}
              style={{ width: "100%", padding: "8px 10px", borderRadius: 8 }}
            />
          </label>
        )}

        {notice && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }}>
            {notice}
          </p>
        )}

        {error && (
          <p className="form-error" style={{ margin: 0, alignSelf: "flex-start" }} role="alert">
            {error}
          </p>
        )}

        {(phase === "editing" || phase === "review") && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, width: "100%" }}>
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
              onClick={addPage}
            >
              Add page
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
          <div style={{ width: "100%", display: "grid", gap: 6 }}>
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
                    alt={`Page ${i + 1}`}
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
                      aria-label={`Remove page ${i + 1}`}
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

        {confirmCancel && (
          <p className="hint" style={{ margin: 0, alignSelf: "flex-start" }} role="alert">
            Discard {totalPages === 1 ? "this page" : `all ${totalPages} pages`}? This can't be
            undone — tap Discard again to confirm.
          </p>
        )}

        {/* Hidden at the camera when there is nothing yet to save: with no pages the only
            meaningful action is CameraStage's own Cancel, and a second Cancel beside it
            plus a permanently disabled Save is noise over a viewfinder. */}
        {(phase !== "camera" || totalPages > 0) && (
        <div className="cropper-actions">
          {/* Cancel throws away work that exists nowhere else — nothing is written until
              Save — so when there is something to lose it takes two taps. */}
          <button
            type="button"
            className="tonal"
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
            <button type="button" className="tonal" onClick={() => setConfirmCancel(false)}>
              Keep scanning
            </button>
          )}
          <button
            type="button"
            className="primary"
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
        )}
      </div>
    </div>
  );
}
