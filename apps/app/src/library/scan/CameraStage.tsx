/**
 * A full-screen live camera viewfinder that outlines the page it can see and takes the
 * photo itself once you hold still.
 *
 * WHY this replaced the OS picker as the default path: the previous scanner called
 * `acquireImage("camera")`, which hands the user to the system camera sheet. That sheet
 * cannot show our page outline, so the user framed blind, tapped the shutter, and only
 * found out whether the crop was any good after the fact — and a page photographed at a
 * slight angle with a corner cut off costs a full retake. Detection is cheap enough to
 * run on a preview, so the honest place to show the user what we can see is BEFORE the
 * shutter, not after. That is what makes the outline worth the complexity: it is not
 * decoration, it is the feedback loop that stops bad captures being taken at all.
 *
 * WHY FULL-BLEED, AND WHY `contain` RATHER THAN `cover`. This used to render inside the
 * modal card, which on an iPad is a small panel floating in the middle of a large screen —
 * the user is aiming a camera through a postage stamp. The stage is now `position: fixed`
 * over the whole viewport. But filling the viewport with the frame is NOT the same as
 * cropping the frame to the viewport: a 4:3 sensor in a tall phone viewport under
 * `object-fit: cover` loses the top and bottom of the frame, and the top and bottom of the
 * frame is precisely where the page's top and bottom edges are. A user who cannot see all
 * four edges cannot frame the shot, and worse, cannot tell that the outline is missing an
 * edge that is off-screen. So the video is `contain`, letterboxed against black, and the
 * overlay is positioned onto the CONTAINED rect explicitly (see `containRect`) rather than
 * assuming the video fills its element — an overlay that assumes that is offset by half a
 * letterbox bar, which reads as the detector being wrong when it is the drawing that is.
 *
 * WHY getUserMedia AND NOT A NATIVE PLUGIN. WKWebView has supported getUserMedia inline
 * since iOS 14.3, and Capacitor serves the app from a secure context, so the live preview
 * needs no new native dependency — which keeps this whole feature on the library branch
 * with no `cap sync` churn and nothing for another machine to regenerate. The price is
 * real and is the reason the OS picker MUST remain reachable: a video frame is not a
 * still. A preview frame has no multi-frame noise reduction and no capture-time autofocus
 * lock, and the stream's negotiated size is usually well below the sensor's. Three things
 * are done about that here, in order of preference:
 *
 *   1. ASK FOR THE MAXIMUM. `ideal: 3840` is a hint a device is free to ignore, and iOS
 *      routinely does — it hands back 1280x720 and nothing complains. So after the stream
 *      arrives we read `getCapabilities()` and `applyConstraints()` up to the reported
 *      maximum, then read `getSettings()` to find out what we actually got, and SHOW that
 *      number on screen. It is displayed because the user is judging sharpness by eye and
 *      "the picture is soft" and "the stream is 720p" are different problems with
 *      different fixes; without the number, neither of us can tell which one we have.
 *   2. PREFER A REAL STILL. Where `ImageCapture.takePhoto()` exists it returns a
 *      full-resolution photo rather than a scaled preview frame, so the shutter uses it.
 *      It is feature-detected and time-boxed, never assumed — WKWebView almost certainly
 *      does not have it, and a `takePhoto()` that hangs would strand the user mid-capture
 *      holding the camera hardware.
 *   3. KEEP THE SYSTEM CAMERA, LABELLED. For dense, small-print or dimly lit music the
 *      OS sheet's ~12MP still genuinely beats anything reachable from here, so that button
 *      says what it buys instead of sitting there as an unexplained alternative.
 *
 * Nothing here upsamples. A soft image enlarged is a soft image that also takes longer to
 * warp and more space to store.
 *
 * THE LOOP AND ITS COST. A rAF loop draws the video into a ~256px offscreen canvas and
 * runs detectPageQuad on that. Detection is emphatically NOT run per frame: it is a
 * Sobel + Hough pipeline costing tens of milliseconds, and at 60Hz that is the main
 * thread gone, the preview stuttering, and the phone hot. It is throttled two ways —
 * a fixed floor (~7Hz, far above what a hand can outrun) and an ADAPTIVE backoff that
 * never lets detection occupy more than a third of wall-clock time, so a slow device
 * degrades to a slower outline rather than to an unusable preview. Drawing the overlay
 * still happens every frame, off the smoothed quad, so the outline glides at display
 * rate between detections rather than stepping at 7Hz.
 *
 * CLEANUP IS THE PART THAT MATTERS. A leaked MediaStreamTrack keeps the camera hardware
 * powered and the OS privacy indicator lit, which on iOS is both a battery cost and a
 * user reasonably concluding the app is spying on them. Every exit path — unmount, phase
 * change, backgrounding, fallback, capture, and every early return inside the async
 * capture — goes through `stopStream`.
 *
 * `stopStream` CANNOT REACH AN ACQUISITION THAT HAS NOT RESOLVED YET, and that is the one hole
 * it leaves: it stops what `streamRef` holds, which is nothing until getUserMedia comes back.
 * Backgrounding during the permission prompt or the camera warm-up therefore stopped nothing,
 * and the stream that arrived afterwards was stored, attached and played with the app already
 * gone — the indicator lit behind whatever the user switched to, until they came back. So the
 * acquisition also asks whether it is still WANTED after each of its three awaits, and releases
 * the stream itself when it is not. See `backgroundedRef`.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import type { Quad, RgbaImage } from "./geom.ts";
import { detectPageQuad } from "./detectPage.ts";
import { exposeForPaper } from "./expose.ts";
import { containRect } from "./stageLayout.ts";
import {
  initialStability,
  trackStability,
  type StabilityState,
  type StabilityStatus,
} from "./autoCapture.ts";
import type { CapturedShot, NormQuad } from "./scanSession.ts";
import { Segmented } from "../../ui/Segmented.tsx";

/**
 * Long edge of the frame we run detection on.
 *
 * Matches the working size detectPageQuad downsamples to internally, so handing it
 * anything larger buys literally nothing and costs a proportionally larger `drawImage`
 * plus `getImageData` on every detection tick — the two calls that actually touch memory.
 */
const WORK_EDGE = 256;

/** Floor on the gap between detections (~7Hz). A page cannot move meaningfully between
 *  ticks at this rate, and the smoothed overlay hides the discreteness entirely. */
const DETECT_INTERVAL_MS = 140;

/**
 * Ceiling on the share of wall-clock time detection may consume.
 *
 * The adaptive half of the throttle: after a tick costing `c` ms we wait at least
 * `c / DETECT_DUTY - c` before the next. On a fast phone the fixed floor dominates and
 * this never binds; on a slow one detection backs off on its own instead of starving the
 * render loop. Choosing a duty cycle rather than a fixed rate is what makes the same
 * constant correct across a four-year spread of devices.
 */
const DETECT_DUTY = 0.33;

/** JPEG quality for a frame grabbed off the video. Higher than the 0.82 used for the
 *  FLATTENED page because this image is an intermediate: it gets perspective-warped and
 *  re-encoded before it reaches the PDF, and compression artefacts introduced here would
 *  be baked in and then compressed a second time. (Unused on the `takePhoto` path — that
 *  returns already-encoded bytes we pass through untouched rather than re-compressing.) */
const CAPTURE_QUALITY = 0.94;

/**
 * How long `ImageCapture.takePhoto()` gets before we give up and grab a video frame.
 *
 * A real still capture is a shutter, an autofocus lock and an encode, so it is genuinely
 * slower than a canvas draw and a tight budget would throw away the quality win we came
 * for. But an implementation that never settles — the WebView failure mode this whole
 * codebase has been bitten by before — would leave the user staring at a flash overlay
 * with the camera still live and no way forward. 2.5s is past any plausible real capture
 * and well short of "the app is broken".
 */
const TAKE_PHOTO_TIMEOUT_MS = 2500;

/**
 * How far a still's aspect ratio may differ from the preview's before we distrust the
 * live corners.
 *
 * `takePhoto()` is allowed to return a different field of view from the preview stream —
 * a wider sensor crop, or a different aspect entirely. The live quad is in NORM space,
 * i.e. fractions OF THE PREVIEW FRAME, so if the still is not the same view those
 * fractions point somewhere else on the page and would seed the editor with a confidently
 * wrong crop. When they disagree we simply drop the live quad; the caller re-detects on
 * the still anyway, and the generic inset box is a far better failure than a precise lie.
 */
const ASPECT_TRUST_TOLERANCE = 0.02;

/** What we ask the camera for up front. `ideal` rather than `exact` throughout — an
 *  `exact` constraint the device cannot meet throws OverconstrainedError and we would fall
 *  back to the OS picker on hardware that had a perfectly usable camera. The real
 *  resolution negotiation happens after the stream exists, against getCapabilities. */
const VIDEO_CONSTRAINTS: MediaStreamConstraints = {
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 3840 },
    height: { ideal: 2160 },
  },
  audio: false,
};

/** Message for each state of the hunt. Phrased as instructions, not diagnostics: the
 *  user can act on "move closer", not on "area gate failed". */
const STATUS_TEXT: Record<StabilityStatus, string> = {
  searching: "Point at the page — fit the whole sheet in the frame",
  holding: "Hold still…",
  locked: "Got it — capturing",
};

/**
 * The slice of `ImageCapture` we use, declared locally because it is not in lib.dom.
 *
 * Deliberately minimal and deliberately NOT installed as a global type: everything that
 * touches it goes through a runtime feature test, and a fuller ambient declaration would
 * make it look available to code that then throws on iOS.
 */
interface ImageCaptureLike {
  takePhoto(): Promise<Blob>;
}
type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike;

/** The `ImageCapture` constructor if this engine has one. Read off `window` rather than
 *  referenced directly so the bundle never assumes the identifier exists. */
function imageCaptureCtor(): ImageCaptureCtor | null {
  const ctor = (globalThis as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
  return typeof ctor === "function" ? ctor : null;
}

/** Read a Blob as a data URL. Kept as a data URL rather than an object URL because the
 *  shot travels into the session, gets re-decoded at save time, and may outlive this
 *  component — an object URL revoked on unmount would leave a dead `src` behind. */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That photo couldn't be read."));
    reader.readAsDataURL(blob);
  });
}

/** Decode a data URL far enough to learn its intrinsic size. */
function decodeSize(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve({ width: im.naturalWidth, height: im.naturalHeight });
    im.onerror = () => reject(new Error("That photo couldn't be opened."));
    im.src = dataUrl;
  });
}

/** Reject after `ms` so a never-settling promise cannot wedge the capture. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timed out")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export interface CameraStageProps {
  /**
   * A frame was taken, manually or automatically, at the best resolution available.
   *
   * `liveQuad` is the corner set the preview had settled on at the moment of the shutter,
   * in NORM space, or null if it had none (or if the still turned out not to be the same
   * view — see ASPECT_TRUST_TOLERANCE). It is passed along because the caller re-runs
   * detection on the STILL — a different resampling of a different-sized copy — and that
   * second attempt can decline where the live one succeeded. Without this, a user who
   * watched the outline turn green and lock lands on the generic inset box with four
   * corners to drag, which reads as the feature having lied to them.
   */
  onCapture: (shot: CapturedShot, liveQuad: NormQuad | null) => void;
  /** The live path is unusable on this device (no permission, no camera, old WebView).
   *  The caller falls back to the OS picker — this is never a dead end. */
  onUnavailable: (reason: string) => void;
  /** Back out of the scanner entirely. */
  onCancel: () => void;
  /** Explicitly hand off to the OS camera sheet for a full-resolution still. */
  onUseSystemCamera: () => void;
  /** Pick from the photo library instead. */
  onUsePhotos: () => void;
  /** Auto-capture is owned by the CALLER so the choice survives leaving and re-entering
   *  the camera between pages — a user who turned it off for page 1 means it for page 6. */
  autoCapture: boolean;
  onAutoCaptureChange: (on: boolean) => void;
  /** Pages already captured, for the "page N" affordance in the viewfinder. */
  pageCount: number;
  /**
   * Session-level controls (Save, the two-tap Cancel) rendered inside this stage's
   * safe-area control bar.
   *
   * A SLOT rather than more props because the logic behind those buttons — what Cancel
   * destroys, whether it needs confirming, what Save is called — belongs to the scanner
   * and has nothing to do with the camera. Before the stage went full-screen those buttons
   * lived in the card below it; now the stage covers the card, so they have to be drawn
   * here, but they should not be *owned* here. Passing the rendered nodes down keeps the
   * confirmation state machine in one place instead of mirrored across two components.
   */
  footer?: ReactNode;
}

/** Turn a getUserMedia rejection into something the user can act on. The error NAMES are
 *  stable across browsers where the messages are not, so switch on those. */
function cameraErrorText(err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access was denied, so the live view is off.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No usable camera was found on this device.";
  }
  if (name === "NotReadableError") {
    return "The camera is already in use by another app.";
  }
  return "The live camera view isn't available on this device.";
}

/**
 * Push the track to the largest frame size it admits to supporting.
 *
 * Separate from the initial `getUserMedia` because the two do different jobs. The initial
 * constraints are a WISH — `ideal: 3840` is advisory and iOS commonly settles on 720p
 * without error — whereas `getCapabilities()` is the device telling us the actual ceiling,
 * which we can then ask for by name. Every step is optional and every failure is silent:
 * `getCapabilities` is not implemented everywhere, `applyConstraints` can reject, and none
 * of that is a reason to lose a working preview. We simply keep whatever we already had.
 */
async function maximiseResolution(track: MediaStreamTrack): Promise<void> {
  const caps = track.getCapabilities?.();
  const maxW = caps?.width?.max;
  const maxH = caps?.height?.max;
  if (!maxW || !maxH) return;
  const now = track.getSettings?.();
  // Already at the ceiling — an applyConstraints round-trip renegotiates the stream and
  // visibly stutters the preview, so do not pay for it to change nothing.
  if (now?.width === maxW && now?.height === maxH) return;
  try {
    await track.applyConstraints({ width: { ideal: maxW }, height: { ideal: maxH } });
  } catch {
    /* the device declined; the negotiated size we already have stands */
  }
}

export function CameraStage({
  onCapture,
  onUnavailable,
  onCancel,
  onUseSystemCamera,
  onUsePhotos,
  autoCapture,
  onAutoCaptureChange,
  pageCount,
  footer,
}: CameraStageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const stabilityRef = useRef<StabilityState>(initialStability());
  const nextDetectRef = useRef(0);
  /** Set the moment a capture begins, and never cleared: it stops the loop from firing a
   *  second time in the frames between the shutter and the parent unmounting us. Deriving
   *  this from React state instead would be a race — state updates are not synchronous
   *  and rAF keeps running in the meantime. */
  const capturedRef = useRef(false);
  /**
   * The pending "let the flash be seen" timer, so teardown can cancel it.
   *
   * Without this the delay on an automatic capture outlives the component. If the user
   * taps "Use system camera" or "Back" inside that window, the timer still fires and
   * calls `onCapture` on a parent that has already moved on — which commits a second page
   * from one intent (the live frame lands via `beginPage`, then the OS photo arrives and
   * runs `beginFromDataUrl` again), or yanks the user from "review" back into the editor
   * they just left. `capturedRef` cannot prevent this: it is already true, which is
   * exactly why the timer was scheduled.
   */
  const captureTimerRef = useRef<number | null>(null);
  /** False from the unmount cleanup onward, so a callback that has already been queued can
   *  ask whether there is still anyone to deliver to. The capture path is now async
   *  (takePhoto, blob read, decode), so this is checked at every await boundary. */
  const mountedRef = useRef(true);

  const [ready, setReady] = useState(false);
  const [overlay, setOverlay] = useState<StabilityState>(initialStability);
  const [flash, setFlash] = useState(false);
  /**
   * The stream's true frame size, and the stage's measured CSS size. Both are needed to
   * place the overlay: NORM coordinates are fractions of the FRAME, the frame is
   * letterboxed inside the stage, and only these two numbers say where the bars are.
   * Seeded at zero rather than a 4/3 guess — a wrong guess draws a confidently misplaced
   * outline, whereas `containRect` turns zeroes into an invisible one.
   */
  const [frame, setFrame] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  /** Whether a real still-capture path exists here. Shown to the user because it changes
   *  what "sharpness" they should expect from the shutter. */
  const [stillCapture, setStillCapture] = useState(false);

  /**
   * Whether the app is in the background right now.
   *
   * Read by the acquisition after every await, because the visibility handler's `stopStream()`
   * runs against a null `streamRef` while getUserMedia is still pending and so stops nothing —
   * the flag is the only thing an in-flight acquisition can consult. Written from BOTH signals:
   * `visibilitychange` is what a browser gives, and Capacitor's `appStateChange` is
   * didEnterBackground, which the WKWebView does not always turn into a visibility change (the
   * same pairing usePitch and the studio monitors make).
   */
  const backgroundedRef = useRef(false);

  /** Stop the camera. Idempotent, and called from every exit path — see the module note.
   *  Tracks are stopped INDIVIDUALLY because stopping the stream object is not a thing;
   *  dropping the reference alone leaves the hardware running. */
  const stopStream = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) for (const track of stream.getTracks()) track.stop();
    const video = videoRef.current;
    // Detach the (now dead) stream so the element does not hold the last reference and
    // iOS does not paint a frozen final frame.
    if (video) video.srcObject = null;
  }, []);

  /** Grab the current video frame at full stream resolution. The always-available path,
   *  and the fallback whenever `takePhoto` is missing, slow or broken. */
  const grabVideoFrame = useCallback((video: HTMLVideoElement): CapturedShot | null => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (w === 0 || h === 0) return null;
    // FULL video resolution, not the working copy — the working copy exists only to find
    // corners. Warping a 256px frame would produce an unreadable "scan", which is the
    // entire failure this feature exists to avoid.
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    try {
      ctx.drawImage(video, 0, 0, w, h);
      // Undo auto-exposure's white-page miss BEFORE the frame is encoded or shown:
      // AE meters a paper-filled frame down toward mid-grey ("the viewfinder looked
      // fine, the photo came out dark" — reported off the device), and this is the
      // only path with that problem: the system camera's stills carry Apple's own
      // exposure processing. See expose.ts for the guards that make it safe here.
      try {
        const frame = ctx.getImageData(0, 0, w, h);
        if (exposeForPaper(frame) !== 1) ctx.putImageData(frame, 0, 0);
      } catch {
        // A frame we cannot read back is still a frame we can deliver un-lifted.
      }
      return { dataUrl: canvas.toDataURL("image/jpeg", CAPTURE_QUALITY), width: w, height: h };
    } finally {
      // The shot travels on as a data URL; the surface it was drawn on is finished with.
      // Left to the collector, one of these is charged to the process per photo taken, and
      // the editor and the save that follow are the heaviest canvas work in the app — see
      // `releaseCanvas` in encodeJpeg.ts.
      canvas.width = 0;
      canvas.height = 0;
    }
  }, []);

  const takeShot = useCallback(
    (auto: boolean) => {
      const video = videoRef.current;
      if (!video || capturedRef.current) return;
      const previewW = video.videoWidth;
      const previewH = video.videoHeight;
      if (previewW === 0 || previewH === 0) return;
      // Latch synchronously, before the first await: the rAF loop is still running and
      // would happily fire a second capture while we are inside `takePhoto`.
      capturedRef.current = true;
      setFlash(true);

      // The corners the preview had settled on, read from the tracker rather than from
      // React state so it is the value as of THIS frame, not as of the last render.
      const live = stabilityRef.current.quad;
      const previewQuad: NormQuad | null = live
        ? [live[0], live[1], live[2], live[3]]
        : null;

      void (async () => {
        const startedAt = performance.now();
        let shot: CapturedShot | null = null;
        let liveQuad = previewQuad;

        // 1. A real still, if this engine has one. Attempted BEFORE stopStream because it
        //    needs the track alive; every path below still ends at stopStream.
        const Ctor = imageCaptureCtor();
        const track = streamRef.current?.getVideoTracks()[0];
        if (Ctor && track && track.readyState === "live") {
          try {
            const blob = await withTimeout(new Ctor(track).takePhoto(), TAKE_PHOTO_TIMEOUT_MS);
            const dataUrl = await blobToDataUrl(blob);
            const size = await decodeSize(dataUrl);
            if (size.width > 0 && size.height > 0) {
              shot = { dataUrl, width: size.width, height: size.height };
              // The still may be a different field of view from the preview, which would
              // make the NORM live quad point at the wrong part of the page.
              const stillAspect = size.width / size.height;
              const previewAspect = previewW / previewH;
              if (
                Math.abs(stillAspect - previewAspect) / previewAspect >
                ASPECT_TRUST_TOLERANCE
              ) {
                liveQuad = null;
              }
            }
          } catch {
            /* missing, slow or broken — fall through to the frame grab, silently */
          }
        }

        // Unmounted while we were awaiting: nothing to deliver to, but the camera is
        // still ours to release.
        if (!mountedRef.current) {
          stopStream();
          return;
        }

        // 2. The preview frame. Always available, and the only path in WKWebView today.
        if (!shot) {
          const el = videoRef.current;
          shot = el ? grabVideoFrame(el) : null;
        }

        // Release the camera immediately: the parent is about to swap us for the corner
        // editor, and holding the hardware through that transition is exactly how the
        // privacy indicator ends up staying on.
        stopStream();

        if (!shot) {
          onUnavailable("This device can't process camera frames.");
          return;
        }
        const finalShot = shot;

        // A beat so the "Got it" state and the flash are actually seen — but only the
        // remainder of it. A `takePhoto` that already took 400ms has provided the beat;
        // adding another would just feel slow. Tracked and re-checked on arrival — see
        // `captureTimerRef` for what a stray one does.
        const remaining = auto ? 120 - (performance.now() - startedAt) : 0;
        if (remaining > 0) {
          captureTimerRef.current = window.setTimeout(() => {
            captureTimerRef.current = null;
            if (!mountedRef.current) return;
            onCapture(finalShot, liveQuad);
          }, remaining);
        } else {
          onCapture(finalShot, liveQuad);
        }
      })();
    },
    [grabVideoFrame, onCapture, onUnavailable, stopStream],
  );

  // Keep the newest takeShot reachable from the rAF loop without making the loop's effect
  // depend on it — a dependency there would tear down and restart the CAMERA on every
  // render, which flickers the preview and re-triggers permission UI on some devices.
  const takeShotRef = useRef(takeShot);
  useEffect(() => {
    takeShotRef.current = takeShot;
  }, [takeShot]);

  const autoRef = useRef(autoCapture);
  useEffect(() => {
    autoRef.current = autoCapture;
  }, [autoCapture]);

  /** One detection tick: video -> small canvas -> pixels -> detectPageQuad, normalised. */
  const detectNow = useCallback((video: HTMLVideoElement): Quad | null => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw === 0 || vh === 0) return null;

    let canvas = workRef.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      workRef.current = canvas;
    }
    const scale = WORK_EDGE / Math.max(vw, vh);
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const pixels: RgbaImage = ctx.getImageData(0, 0, w, h);

    let found: Quad | null = null;
    try {
      found = detectPageQuad(pixels);
    } catch {
      // Best-effort, exactly as in the still path: a detector throw is indistinguishable
      // to the user from "no page here", and must never kill the preview loop.
      return null;
    }
    if (!found) return null;
    // Detection works in the WORKING COPY's pixels, so normalise against those — not the
    // video's. Getting this wrong scales the overlay by ~15x and is silent.
    return [
      { x: found[0].x / w, y: found[0].y / h },
      { x: found[1].x / w, y: found[1].y / h },
      { x: found[2].x / w, y: found[2].y / h },
      { x: found[3].x / w, y: found[3].y / h },
    ];
  }, []);

  /**
   * Bumped to restart the camera after the app returns from the background — see the
   * visibility effect. Restart is a RE-RUN of the one start effect below rather than a
   * second copy of it: the loop and the acquisition sequence are subtle enough (cancelled
   * flags, track cleanup on four different early exits) that two copies would drift, and
   * the drifted one would leak a camera track.
   */
  const [remountKey, setRemountKey] = useState(0);

  // Start the camera, run the loop, and tear both down. Depends only on stable callbacks
  // plus remountKey — see takeShotRef above for why the loop reads its handlers via refs.
  useEffect(() => {
    let cancelled = false;

    const loop = () => {
      rafRef.current = requestAnimationFrame(loop);
      const video = videoRef.current;
      // readyState < 2 means no frame is decoded yet; drawing it would detect on black.
      if (!video || capturedRef.current || video.readyState < 2) return;

      // The stream can renegotiate mid-session (applyConstraints, or iOS changing the
      // capture format), so the frame size is re-read rather than latched at start.
      // A stale value here silently offsets the whole overlay.
      if (video.videoWidth !== 0) {
        setFrame((f) =>
          f.w === video.videoWidth && f.h === video.videoHeight
            ? f
            : { w: video.videoWidth, h: video.videoHeight },
        );
      }

      const now = performance.now();
      if (now >= nextDetectRef.current) {
        const started = now;
        const quad = detectNow(video);
        const cost = performance.now() - started;
        // Fixed floor OR the duty-cycle backoff, whichever is longer — see DETECT_DUTY.
        nextDetectRef.current =
          performance.now() + Math.max(DETECT_INTERVAL_MS, cost / DETECT_DUTY - cost);

        // Auto-capture's enablement is passed IN rather than checked after: the latch that
        // stops a double-fire lives inside trackStability, and letting it close on a tick
        // we were never going to act on wedges auto-capture off until the user reframes.
        // See the note on `enabled` there.
        const next = trackStability(stabilityRef.current, quad, now, autoRef.current);
        stabilityRef.current = next;
        setOverlay(next);

        if (next.shouldCapture) takeShotRef.current(true);
      }
    };

    /**
     * Is this acquisition still wanted? Cancelled means the effect is gone (unmount, a phase
     * change); backgrounded means the app is, and a camera started behind another app is
     * exactly the leak `stopStream` is written to prevent but cannot reach from here.
     */
    const unwanted = (): boolean =>
      cancelled || backgroundedRef.current || document.visibilityState === "hidden";

    /** Give the hardware back, and drop the reference if this stream had reached it. */
    const release = (stream: MediaStream): void => {
      for (const track of stream.getTracks()) track.stop();
      if (streamRef.current === stream) streamRef.current = null;
    };

    const start = async () => {
      const media = navigator.mediaDevices;
      if (!media?.getUserMedia) {
        // Old WebView, or a non-secure context. Nothing to retry — hand straight over.
        onUnavailable("The live camera view isn't supported here.");
        return;
      }
      try {
        const stream = await media.getUserMedia(VIDEO_CONSTRAINTS);
        if (unwanted()) {
          // Unmounted — or backgrounded — while the permission prompt was up: the stream
          // still arrives, and would otherwise be kept and STARTED with nothing on screen.
          release(stream);
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          release(stream);
          return;
        }

        const track = stream.getVideoTracks()[0];
        // Renegotiate UP before the preview is shown, so the user never sees the stream
        // resize under them and the first detection tick already runs on the real frame.
        if (track) await maximiseResolution(track);
        if (unwanted()) {
          release(stream);
          return;
        }

        video.srcObject = stream;
        // iOS refuses inline playback without these, and `play()` can reject if the view
        // is backgrounded mid-start — which is not fatal, the loop simply idles until
        // readyState catches up.
        try {
          await video.play();
        } catch {
          /* handled by the readyState gate in the loop */
        }
        if (unwanted()) {
          release(stream);
          return;
        }

        const settings = track?.getSettings?.();
        // getSettings is the better source when it answers (it reports the negotiated
        // capture size), but it is optional in the spec and some WebViews omit width and
        // height entirely. The <video> element's intrinsic size is authoritative once a
        // frame has been decoded, and the loop keeps it current from there on.
        if (settings?.width && settings?.height) {
          setFrame({ w: settings.width, h: settings.height });
        } else if (video.videoWidth > 0 && video.videoHeight > 0) {
          setFrame({ w: video.videoWidth, h: video.videoHeight });
        }
        setStillCapture(imageCaptureCtor() !== null);
        setReady(true);
        rafRef.current = requestAnimationFrame(loop);
      } catch (err) {
        if (cancelled) return;
        onUnavailable(cameraErrorText(err));
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [detectNow, onUnavailable, stopStream, remountKey]);

  /**
   * Measure the stage in CSS pixels.
   *
   * A ResizeObserver rather than a window resize listener because both matter and only
   * this catches both: rotation and iOS's collapsing toolbars change the element's size
   * without necessarily firing a useful `resize`, and `100dvh` itself resolves to a
   * different number as those toolbars move. Every one of those moments shifts the
   * letterbox bars, and the overlay has to follow or it detaches from the page.
   */
  useEffect(() => {
    const el = rootRef.current;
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
  }, []);

  /**
   * Teardown that must happen on UNMOUNT ONLY, kept apart from the camera effect above —
   * that one also re-runs on `remountKey` and on a visibility change, and cancelling the
   * pending capture there would drop a legitimate shot mid-flight.
   */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (captureTimerRef.current !== null) {
        window.clearTimeout(captureTimerRef.current);
        captureTimerRef.current = null;
      }
    };
  }, []);

  /**
   * Release the camera while the app is in the background.
   *
   * Not a nicety: iOS suspends a backgrounded WKWebView, so the rAF loop stops but the
   * track stays live and the camera indicator stays lit behind whatever the user switched
   * to. On return the stream is often dead anyway (iOS may have revoked it), so we bump
   * `remountKey` to re-run the start effect from scratch rather than trying to resuscitate
   * a stream in an unknown state.
   */
  useEffect(() => {
    const left = () => {
      // Set BEFORE stopping, so an acquisition that resolves in the same tick sees it: this
      // flag is all an in-flight getUserMedia has, since `stopStream` has no stream to stop.
      backgroundedRef.current = true;
      stopStream();
      setReady(false);
    };
    const arrived = () => {
      backgroundedRef.current = false;
      if (capturedRef.current) return;
      stabilityRef.current = initialStability();
      setOverlay(initialStability());
      setRemountKey((k) => k + 1);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left();
      else arrived();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // The WKWebView does not reliably turn backgrounding into a visibility change, and a
    // camera left running behind another app is the whole reason this effect exists — so the
    // native signal drives it too, the same pairing usePitch and the studio monitors make.
    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => (isActive ? arrived() : left()))
      : null;
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
    };
  }, [stopStream]);

  const quad = overlay.quad;
  const status = overlay.status;
  const locked = status === "locked";

  /**
   * Where the video actually is on screen — the whole reason `containRect` exists.
   *
   * The overlay SVG is positioned AT this rect and given a plain `0 0 1 1` viewBox with
   * `preserveAspectRatio="none"`, so the unit square maps onto the displayed frame by
   * construction and no letterbox arithmetic leaks into the polygon points. The previous
   * version stretched the SVG across the whole container and leaned on
   * `preserveAspectRatio="slice"` to mimic `object-fit: cover`; with `contain` and a
   * full-screen stage that would be off by half a bar — up to ~200px on a landscape iPad.
   */
  const fit = containRect(frame.w, frame.h, box.w, box.h);

  /** Insets so the controls clear the home indicator, the notch and rounded corners —
   *  applied to the CONTROLS ONLY. The video underneath stays genuinely full-bleed, which
   *  is what the user asked for; padding the video instead would reintroduce the margin. */
  const safeTop = "env(safe-area-inset-top, 0px)";
  const safeBottom = "env(safe-area-inset-bottom, 0px)";
  const safeLeft = "env(safe-area-inset-left, 0px)";
  const safeRight = "env(safe-area-inset-right, 0px)";

  return (
    <div
      ref={rootRef}
      style={{
        position: "fixed",
        // `inset: 0` alone would already be full height; `100dvh` is stated after it so
        // that where the browser understands dynamic viewport units it wins (iOS's
        // collapsing toolbars make `100vh` overshoot), and where it does not the
        // declaration is dropped and `inset: 0` still gives a correct full-screen box.
        inset: 0,
        height: "100dvh",
        background: "#000",
        overflow: "hidden",
        // The stage is a viewfinder, not a document: a stray drag must not rubber-band
        // the page out from under the shutter button.
        touchAction: "none",
        // Same layer as the editor shell (and the .cropper-scrim it replaces). This has
        // to clear the bottom tab bar, which sits at z-index 50: the stage is returned
        // INSTEAD of the shell rather than nested inside it, so it gets no stacking
        // context from above and competes with the app chrome directly — at a lower
        // value the nav paints over the shutter and Cancel buttons.
        zIndex: 1100,
        // The camera app is a black instrument panel, not a themed surface: it never
        // inherits the app's light mode, so the controls below can hard-code white text
        // and know it is legible.
        colorScheme: "dark",
      }}
    >
      {/* The two things inline styles cannot express and the camera idiom depends on:
          the shutter's press-down, and the hairline that separates the mode strip. */}
      <style>{CONTROL_CSS}</style>

      <video
        ref={videoRef}
        // All three are required for iOS to play inline instead of taking over the
        // screen with the native fullscreen player.
        muted
        playsInline
        autoPlay
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          // CONTAIN, not cover — see the module note. The user has to see all four page
          // edges to frame the shot, and `cover` crops exactly those away.
          objectFit: "contain",
          display: "block",
        }}
      />

      {/* The outline, drawn into a box that IS the displayed video rect, so the unit
          square and the frame coincide with no further correction. */}
      {quad && fit.width > 0 && (
        <svg
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          style={{
            position: "absolute",
            left: fit.x,
            top: fit.y,
            width: fit.width,
            height: fit.height,
            pointerEvents: "none",
            // An SVG root clips to its own box by default, and this box is exactly the
            // video rect — so a page detected right up against the frame edge would have
            // the outline's glow sliced off in a straight line against the letterbox
            // black, which reads as a rendering fault rather than a page at the edge.
            overflow: "visible",
          }}
          aria-hidden="true"
        >
          <polygon
            points={quad.map((p) => `${p.x},${p.y}`).join(" ")}
            // iOS's own document scanner fills the page it has found with system blue
            // rather than merely outlining it, and the fill is what makes the detection
            // readable at a glance from arm's length — a 2px outline on a busy sheet of
            // music is easy to lose among the staff lines. It deepens on lock so the
            // moment the shutter is about to fire is visible in the subject, not only in
            // the status text nobody is looking at while aiming.
            //
            // KEPT DELIBERATELY FAINT. The page under it is the thing being framed, and
            // the user is checking that the whole sheet is in shot and the print is sharp
            // — both judgements made THROUGH this fill. At the ~0.26 first tried here a
            // white page reads as a solid blue rectangle with the staves barely visible,
            // which hides the very thing the outline exists to help them get right.
            fill={locked ? "rgba(10,132,255,0.24)" : "rgba(10,132,255,0.13)"}
            stroke={IOS_BLUE}
            // The viewBox is a unit square stretched to a non-square rect, so any
            // geometric stroke width would be scaled unevenly. vectorEffect takes the
            // stroke out of that transform entirely and gives a constant on-screen weight.
            strokeWidth={locked ? 3 : 2}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            // No drop-shadow glow here, deliberately: a shadow cast by a TRANSLUCENT shape
            // is painted behind the shape and then shows through it, so a glow tuned to
            // look right at the border also darkens the whole fill — which is how the
            // first version ended up hiding the page it was outlining.
            style={{ transition: "fill 120ms linear" }}
          />
        </svg>
      )}

      {/* TOP BAR — the black strip iOS's camera puts above the frame. Cancel sits at the
          leading edge (where a modal camera's dismiss lives), and the frame size stays on
          screen but demoted to a dim caption: it is diagnostic, not a control, and at
          chip weight it competed with the page counter for attention. */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          padding: `calc(${safeTop} + 6px) calc(${safeRight} + 14px) 8px calc(${safeLeft} + 14px)`,
          background: "linear-gradient(to bottom, rgba(0,0,0,0.75), rgba(0,0,0,0))",
          display: "grid",
          gridTemplateColumns: "1fr auto 1fr",
          alignItems: "center",
          gap: 8,
        }}
      >
        <button
          type="button"
          className="scan-cam-plain"
          onClick={onCancel}
          style={{ justifySelf: "start", fontSize: "1rem", padding: "6px 2px" }}
        >
          {/* "Back" once pages exist: with a session in hand this returns to the page
              list, and calling it Cancel next to the scanner's real (destructive) Cancel
              is how a user taps away five captured pages meaning only to stop shooting. */}
          {pageCount > 0 ? "Back" : "Cancel"}
        </button>

        <span
          style={{
            display: "grid",
            justifyItems: "center",
            gap: 1,
            lineHeight: 1.25,
            textAlign: "center",
          }}
        >
          {pageCount > 0 && (
            <span style={{ color: "#fff", fontSize: "0.82rem", fontWeight: 600 }}>
              Page {pageCount + 1}
            </span>
          )}
          {/* Kept on screen deliberately (see the module note): the user is judging
              sharpness by eye, and this is the one number that separates "soft photo"
              from "720p stream". */}
          {frame.w > 0 && (
            <span
              style={{
                color: "rgba(255,255,255,0.55)",
                fontSize: "0.62rem",
                letterSpacing: "0.02em",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {frame.w}×{frame.h}
              {stillCapture ? " · full still" : ""}
            </span>
          )}
        </span>

        {/* Balances the grid so the caption sits on the true centre line rather than
            being pushed off it by Cancel's width. */}
        <span aria-hidden="true" />
      </div>

      {/* BOTTOM PANEL — solid black, the way iOS's camera separates its controls from the
          frame instead of floating them over it. A gradient here would leave the shutter
          sitting on live video, and a white shutter over a white sheet of music is a
          button you cannot find. */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          padding: `12px calc(${safeRight} + 12px) calc(${safeBottom} + 10px) calc(${safeLeft} + 12px)`,
          background: "#000",
          display: "grid",
          gap: 12,
          justifyItems: "center",
        }}
      >
        {/* The aiming hint, floated ABOVE the panel and over the frame — iOS puts its
            scanner's instruction on the picture, where the eye already is while framing,
            not down in the chrome. `bottom: 100%` pins it to the panel's top edge, so it
            follows the panel when the footer grows instead of being positioned against a
            height guessed here. */}
        <div
          aria-live="polite"
          style={{
            position: "absolute",
            bottom: "100%",
            left: 0,
            right: 0,
            display: "flex",
            justifyContent: "center",
            paddingBottom: 14,
            pointerEvents: "none",
          }}
        >
          <span
            style={{
              padding: "5px 12px",
              borderRadius: 999,
              background: "rgba(0,0,0,0.5)",
              backdropFilter: "blur(8px)",
              WebkitBackdropFilter: "blur(8px)",
              color: "#fff",
              fontSize: "0.78rem",
              textAlign: "center",
              maxWidth: "min(360px, 88vw)",
            }}
          >
            {!ready
              ? "Starting the camera…"
              : autoCapture
                ? STATUS_TEXT[status]
                : status === "searching"
                  ? STATUS_TEXT.searching
                  : "Page found — tap the shutter"}
          </span>
        </div>

        {/* MODE STRIP — the AUTO/MANUAL pair rendered as iOS renders PHOTO/VIDEO: two
            words, the live one in the camera's yellow. Auto-capture used to be a
            checkbox labelled "Auto", which said nothing about what the alternative was;
            as a mode strip both states are named and the current one is unmissable.
            The shared control owns the radiogroup semantics and the arrow keys; the
            look stays entirely ours (`.scan-cam-modes` for the row, inline for the
            words) because nothing of the app's pill styling belongs over a viewfinder. */}
        <Segmented<"auto" | "manual">
          label="Shutter mode"
          className="scan-cam-modes"
          value={autoCapture ? "auto" : "manual"}
          onChange={(mode) => onAutoCaptureChange(mode === "auto")}
          options={(
            [
              ["auto", "AUTO"],
              ["manual", "MANUAL"],
            ] as const
          ).map(([key, label]) => ({
            key,
            label,
            // The item's whole look is inline — the strip sits over the camera preview,
            // where nothing from the app's stylesheet (and none of the `.segmented`
            // pill, which is scoped to that class) may reach it.
            className: "scan-cam-plain",
            style: {
              fontSize: "0.66rem",
              fontWeight: 600,
              letterSpacing: "0.12em",
              padding: "4px 2px",
              color: (key === "auto") === autoCapture ? IOS_YELLOW : "rgba(255,255,255,0.55)",
              transition: "color 140ms linear",
            },
          }))}
        />

        {/* CONTROL ROW — the camera's three slots. `1fr auto 1fr` puts the shutter on the
            screen's true centre line whatever the side buttons weigh, which is the
            detail that makes a camera feel like the camera. */}
        <div
          style={{
            width: "min(520px, 100%)",
            display: "grid",
            gridTemplateColumns: "1fr auto 1fr",
            alignItems: "center",
            justifyItems: "center",
          }}
        >
          {/* Leading slot — iOS's photo-library thumbnail, and the same destination. */}
          <SlotButton
            caption="Photos"
            ariaLabel="Choose from photos"
            onClick={onUsePhotos}
            square
          >
            <PhotosGlyph />
          </SlotButton>

          {/* THE SHUTTER: a white ring with a white disc inside it, the one control on
              this screen that should need no label. The hold timer is now the ring that
              closes around it rather than a progress bar parked elsewhere — the feedback
              belongs on the thing that is about to fire. */}
          <div
            style={{
              position: "relative",
              width: SHUTTER_BOX,
              height: SHUTTER_BOX,
              display: "grid",
              placeItems: "center",
            }}
          >
            {autoCapture && (
              <svg
                width={SHUTTER_BOX}
                height={SHUTTER_BOX}
                viewBox={`0 0 ${SHUTTER_BOX} ${SHUTTER_BOX}`}
                style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
                aria-hidden="true"
              >
                <circle
                  cx={SHUTTER_BOX / 2}
                  cy={SHUTTER_BOX / 2}
                  r={RING_R}
                  fill="none"
                  stroke={IOS_BLUE}
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeDasharray={RING_C}
                  strokeDashoffset={RING_C * (1 - overlay.progress)}
                  // Dash offset starts the arc at 3 o'clock; the rotation puts it at 12,
                  // so the ring closes the way a clock hand sweeps.
                  transform={`rotate(-90 ${SHUTTER_BOX / 2} ${SHUTTER_BOX / 2})`}
                  style={{ transition: "stroke-dashoffset 120ms linear" }}
                />
              </svg>
            )}
            <button
              type="button"
              className="scan-shutter"
              onClick={() => takeShot(false)}
              disabled={!ready}
              aria-label="Take photo"
              style={{
                width: SHUTTER_OUTER,
                height: SHUTTER_OUTER,
                borderRadius: 999,
                border: "3px solid #fff",
                background: "transparent",
                padding: 0,
                display: "grid",
                placeItems: "center",
                cursor: "pointer",
                opacity: ready ? 1 : 0.4,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  display: "block",
                  width: SHUTTER_INNER,
                  height: SHUTTER_INNER,
                  borderRadius: 999,
                  // Blue at the instant of an automatic capture, so the shutter itself
                  // shows the shot being taken — otherwise an auto-fire looks like the
                  // app did something on its own. Gated on AUTO as well as the lock:
                  // detection still reaches "locked" in manual mode (it simply does not
                  // fire), so keying on the lock alone left the shutter sitting blue
                  // whenever a page was in view, promising a capture that never came.
                  background: autoCapture && locked ? IOS_BLUE : "#fff",
                  transition: "background 120ms linear",
                }}
              />
            </button>
          </div>

          {/* Trailing slot — where iOS puts the camera flip. There is nothing to flip on
              a page scanner, so it holds the handoff to the OS camera sheet, captioned
              with what that buys (see the module note): for dense or dim music its ~12MP
              still genuinely beats anything reachable from a preview stream. */}
          <SlotButton
            caption="Sharper"
            ariaLabel="System camera — sharper, no live outline"
            onClick={onUseSystemCamera}
          >
            <CameraGlyph />
          </SlotButton>
        </div>

        {footer}
      </div>

      {flash && (
        <div
          style={{ position: "absolute", inset: 0, background: "#fff", opacity: 0.75 }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

/** iOS system blue (dark appearance) — the colour the OS itself outlines a detected
 *  document in, which is why the scanner reads as native rather than merely blue. */
const IOS_BLUE = "#0a84ff";

/** The camera app's yellow, used for the live entry in the mode strip and nowhere else. */
const IOS_YELLOW = "#ffd60a";

/** Shutter geometry. The ring box is larger than the button so the auto-capture arc has
 *  clear air around the white ring instead of sitting on it. */
const SHUTTER_OUTER = 68;
const SHUTTER_INNER = 54;
const SHUTTER_BOX = 84;
const RING_R = (SHUTTER_BOX - 6) / 2;
const RING_C = 2 * Math.PI * RING_R;

/**
 * The two behaviours inline styles cannot express.
 *
 * `:active` has no inline equivalent, and a press with no give is the single clearest
 * tell that a camera UI is a web page: the system shutter shrinks under the thumb. Done
 * with a stylesheet rather than React state because a pointerdown that re-renders the
 * whole stage — mid-detection, at 60Hz — pays for the animation with the preview.
 */
const CONTROL_CSS = `
.scan-shutter { transition: transform 90ms ease-out; }
.scan-shutter:active:not(:disabled) { transform: scale(0.92); }
.scan-cam-btn { transition: opacity 90ms linear; }
.scan-cam-btn:active { opacity: 0.5; }
.scan-cam-plain {
  background: none; border: 0; padding: 0; margin: 0;
  color: #fff; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.scan-cam-plain:active { opacity: 0.5; }
.scan-cam-modes { display: flex; align-items: center; gap: 22px; }
`;

/**
 * One of the two flanking controls: a dark glass button with a small caption under it.
 *
 * iOS leaves these two uncaptioned because everyone already knows what its thumbnail and
 * its flip arrows do. Ours do not have that head start — "photo library" and "hand off to
 * the system camera" are not guessable from a glyph — so each keeps a 10px label. It is
 * the one deliberate departure from the reference, and it is cheaper than a user never
 * finding the sharper capture path at all.
 */
function SlotButton({
  caption,
  ariaLabel,
  onClick,
  square = false,
  children,
}: {
  caption: string;
  ariaLabel: string;
  onClick: () => void;
  square?: boolean;
  children: ReactNode;
}) {
  return (
    <span style={{ display: "grid", justifyItems: "center", gap: 4 }}>
      <button
        type="button"
        className="scan-cam-btn"
        onClick={onClick}
        aria-label={ariaLabel}
        style={{
          width: 44,
          height: 44,
          // A rounded square for the library slot (it stands in for a photo thumbnail),
          // a circle for the hardware one — the same shape language iOS uses.
          borderRadius: square ? 10 : 999,
          border: square ? "1px solid rgba(255,255,255,0.35)" : "0",
          background: "rgba(255,255,255,0.16)",
          color: "#fff",
          display: "grid",
          placeItems: "center",
          padding: 0,
          cursor: "pointer",
        }}
      >
        {children}
      </button>
      <span
        aria-hidden="true"
        style={{ color: "rgba(255,255,255,0.6)", fontSize: "0.6rem", letterSpacing: "0.03em" }}
      >
        {caption}
      </span>
    </span>
  );
}

/** Photo-library glyph: a framed picture with a sun and a hill, drawn rather than
 *  imported so the stage carries no icon-font or asset dependency. */
function PhotosGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="3.5"
        y="5.5"
        width="17"
        height="13"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="9" cy="10" r="1.7" fill="currentColor" />
      <path
        d="M5 16.5l4.2-4.2a1.5 1.5 0 012.1 0L15 16m0 0l1.6-1.6a1.5 1.5 0 012.1 0L19 15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Camera glyph for the handoff to the OS capture sheet. */
function CameraGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 8.5h3l1.4-2.2h7.2L17 8.5h3a1.5 1.5 0 011.5 1.5v7a1.5 1.5 0 01-1.5 1.5H4A1.5 1.5 0 012.5 17v-7A1.5 1.5 0 014 8.5z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.3" r="3.3" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
