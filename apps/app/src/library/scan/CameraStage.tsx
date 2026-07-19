/**
 * A live camera viewfinder that outlines the page it can see and takes the photo itself
 * once you hold still.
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
 * WHY getUserMedia AND NOT A NATIVE PLUGIN. WKWebView has supported getUserMedia inline
 * since iOS 14.3, and Capacitor serves the app from a secure context, so the live preview
 * needs no new native dependency — which keeps this whole feature on the library branch
 * with no `cap sync` churn and nothing for another machine to regenerate. The price is
 * real and is the reason the OS picker MUST remain reachable: a video frame is not a
 * still. The camera gives us roughly a 4K frame at best where the stills pipeline gives
 * ~12MP, with no multi-frame noise reduction and no dedicated capture-time autofocus
 * lock. For most sheet music the preview frame is plenty (see MAX_EDGE in pipeline.ts —
 * we cap at 2200px anyway, and a 4K frame clears that). For dense, small-print, or dimly
 * lit music it is not, and "Use the system camera" is the answer.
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
 * change, backgrounding, fallback, capture — goes through `stopStream`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Quad, RgbaImage } from "./geom.ts";
import { detectPageQuad } from "./detectPage.ts";
import {
  initialStability,
  trackStability,
  type StabilityState,
  type StabilityStatus,
} from "./autoCapture.ts";
import type { CapturedShot, NormQuad } from "./scanSession.ts";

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

/** JPEG quality for the captured frame. Higher than the 0.82 used for the FLATTENED page
 *  because this image is an intermediate: it gets perspective-warped and re-encoded
 *  before it reaches the PDF, and compression artefacts introduced here would be baked in
 *  and then compressed a second time. */
const CAPTURE_QUALITY = 0.94;

/** What we ask the camera for. `ideal` rather than `exact` throughout — an `exact`
 *  constraint the device cannot meet throws OverconstrainedError and we would fall back
 *  to the OS picker on hardware that had a perfectly usable camera. */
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

export interface CameraStageProps {
  /**
   * A frame was taken, manually or automatically, at full video resolution.
   *
   * `liveQuad` is the corner set the preview had settled on at the moment of the shutter,
   * in NORM space, or null if it had none. It is passed along because the caller re-runs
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

export function CameraStage({
  onCapture,
  onUnavailable,
  onCancel,
  onUseSystemCamera,
  onUsePhotos,
  autoCapture,
  onAutoCaptureChange,
  pageCount,
}: CameraStageProps) {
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
   * Without this the 120ms delay on an automatic capture outlives the component. If the
   * user taps "Use system camera" or "Back" inside that window, the timer still fires and
   * calls `onCapture` on a parent that has already moved on — which commits a second page
   * from one intent (the live frame lands via `beginPage`, then the OS photo arrives and
   * runs `beginFromDataUrl` again), or yanks the user from "review" back into the editor
   * they just left. `capturedRef` cannot prevent this: it is already true, which is
   * exactly why the timer was scheduled.
   */
  const captureTimerRef = useRef<number | null>(null);
  /** False from the unmount cleanup onward, so a callback that has already been queued can
   *  ask whether there is still anyone to deliver to. */
  const mountedRef = useRef(true);

  const [ready, setReady] = useState(false);
  const [overlay, setOverlay] = useState<StabilityState>(initialStability);
  const [flash, setFlash] = useState(false);
  /** Aspect of the live stream, so the stage box matches the video exactly and the NORM
   *  overlay needs no letterbox arithmetic. */
  const [aspect, setAspect] = useState(4 / 3);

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

  const takeShot = useCallback(
    (auto: boolean) => {
      const video = videoRef.current;
      if (!video || capturedRef.current) return;
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w === 0 || h === 0) return;
      capturedRef.current = true;

      // FULL video resolution, not the working copy — the working copy exists only to
      // find corners. Warping a 256px frame would produce an unreadable "scan", which is
      // the entire failure this feature exists to avoid.
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        onUnavailable("This device can't process camera frames.");
        return;
      }
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", CAPTURE_QUALITY);

      // The corners the preview had settled on, read from the tracker rather than from
      // React state so it is the value as of THIS frame, not as of the last render. NORM
      // space means it transfers to the still without conversion: the still is this very
      // video frame at its own full resolution, so the fractions are already right.
      const live = stabilityRef.current.quad;
      const liveQuad: NormQuad | null = live
        ? [live[0], live[1], live[2], live[3]]
        : null;

      setFlash(true);
      // Release the camera immediately: the parent is about to swap us for the corner
      // editor, and holding the hardware through that transition is exactly how the
      // privacy indicator ends up staying on.
      stopStream();
      if (auto) {
        // A beat so the "Got it" state and the flash are actually seen. Without it an
        // automatic capture reads as the app glitching. Tracked and re-checked on arrival
        // — see `captureTimerRef` for what a stray one does.
        captureTimerRef.current = window.setTimeout(() => {
          captureTimerRef.current = null;
          if (!mountedRef.current) return;
          onCapture({ dataUrl, width: w, height: h }, liveQuad);
        }, 120);
      } else {
        onCapture({ dataUrl, width: w, height: h }, liveQuad);
      }
    },
    [onCapture, onUnavailable, stopStream],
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

    const start = async () => {
      const media = navigator.mediaDevices;
      if (!media?.getUserMedia) {
        // Old WebView, or a non-secure context. Nothing to retry — hand straight over.
        onUnavailable("The live camera view isn't supported here.");
        return;
      }
      try {
        const stream = await media.getUserMedia(VIDEO_CONSTRAINTS);
        if (cancelled) {
          // Unmounted while the permission prompt was up: the stream still arrives and
          // would otherwise be leaked with no component left to stop it.
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          for (const track of stream.getTracks()) track.stop();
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
        if (cancelled) return;
        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings?.();
        // getSettings is the better source when it answers (it reports the negotiated
        // capture size), but it is optional in the spec and some WebViews omit width and
        // height entirely. The <video> element's intrinsic size is authoritative once a
        // frame has been decoded, so it is the fallback rather than the 4/3 default.
        if (settings?.width && settings?.height) {
          setAspect(settings.width / settings.height);
        } else if (video.videoWidth > 0 && video.videoHeight > 0) {
          setAspect(video.videoWidth / video.videoHeight);
        }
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
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stopStream();
        setReady(false);
      } else if (!capturedRef.current) {
        stabilityRef.current = initialStability();
        setOverlay(initialStability());
        setRemountKey((k) => k + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [stopStream]);

  const quad = overlay.quad;
  const status = overlay.status;
  const locked = status === "locked";

  return (
    <div style={{ width: "100%", display: "grid", gap: 10, justifyItems: "center" }}>
      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: String(aspect),
          maxHeight: "56vh",
          background: "#000",
          borderRadius: 12,
          overflow: "hidden",
        }}
      >
        <video
          ref={videoRef}
          // All three are required for iOS to play inline instead of taking over the
          // screen with the native fullscreen player.
          muted
          playsInline
          autoPlay
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />

        {/*
          The outline, drawn under the SAME transform the browser gives the video.

          This used to be viewBox "0 0 1 1" with preserveAspectRatio="none", i.e. the unit
          square stretched to fill the container. That is only correct while the container's
          aspect exactly equals the stream's — and two ordinary things break that. The
          `aspect` state can be stale or wrong (getSettings is optional; before the fallback
          above it silently stayed at the 4/3 default for a 16/9 stream), and `maxHeight:
          56vh` can clamp the box regardless. In either case `objectFit: cover` CROPS the
          video while the stretched overlay does not, and the outline drifts off the page —
          around 45px for a 16/9 stream in a 4/3 box, which defeats the entire feature.

          So the viewBox carries the video's own aspect and preserveAspectRatio is
          "xMidYMid slice" — `slice` IS what object-fit: cover does. The two now scale and
          crop identically by construction, whatever the container ends up being, and the
          overlay needs no letterbox arithmetic of its own.
        */}
        {quad && (
          <svg
            viewBox={`0 0 ${aspect} 1`}
            preserveAspectRatio="xMidYMid slice"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
            aria-hidden="true"
          >
            <polygon
              points={quad.map((p) => `${p.x * aspect},${p.y}`).join(" ")}
              fill={locked ? "rgba(56,132,255,0.34)" : "rgba(56,132,255,0.20)"}
              stroke="#3884ff"
              // Stroke is in viewBox units (1 unit = the whole frame), so these are
              // fractions, not pixels. vectorEffect keeps it a constant on-screen weight
              // regardless of stage size.
              strokeWidth={locked ? 0.008 : 0.005}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
              style={{ transition: "fill 120ms linear" }}
            />
          </svg>
        )}

        {/* Status pill, plus the hold timer filling. The bar is the "brief visible moment"
            that stops an automatic shutter feeling random. */}
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            padding: "8px 10px",
            background: "linear-gradient(to top, rgba(0,0,0,0.62), rgba(0,0,0,0))",
            display: "grid",
            gap: 6,
          }}
        >
          <span
            aria-live="polite"
            style={{ color: "#fff", fontSize: "0.8rem", textAlign: "center" }}
          >
            {!ready
              ? "Starting the camera…"
              : autoCapture
                ? STATUS_TEXT[status]
                : status === "searching"
                  ? STATUS_TEXT.searching
                  : "Page found — tap the shutter"}
          </span>
          {autoCapture && (
            <div
              style={{
                height: 3,
                borderRadius: 2,
                background: "rgba(255,255,255,0.25)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${Math.round(overlay.progress * 100)}%`,
                  background: locked ? "#7ee787" : "#3884ff",
                  transition: "width 120ms linear",
                }}
              />
            </div>
          )}
        </div>

        {flash && (
          <div
            style={{ position: "absolute", inset: 0, background: "#fff", opacity: 0.75 }}
            aria-hidden="true"
          />
        )}

        {pageCount > 0 && (
          <span
            style={{
              position: "absolute",
              top: 8,
              left: 8,
              padding: "2px 8px",
              borderRadius: 999,
              background: "rgba(0,0,0,0.55)",
              color: "#fff",
              fontSize: "0.72rem",
            }}
          >
            Page {pageCount + 1}
          </span>
        )}
      </div>

      {/* The manual shutter is never the fallback — it is the primary control, and
          auto-capture is an accelerator on top of it. */}
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button
          type="button"
          className="primary"
          onClick={() => takeShot(false)}
          disabled={!ready}
          aria-label="Take photo"
          style={{ borderRadius: 999, padding: "10px 22px" }}
        >
          Shutter
        </button>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.78rem" }}>
          <input
            type="checkbox"
            checked={autoCapture}
            onChange={(e) => onAutoCaptureChange(e.target.checked)}
          />
          Auto
        </label>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
        {/* Kept prominent, not buried: for dense or dim music the system camera's still is
            genuinely better than a video frame (see the module note). */}
        <button
          type="button"
          className="tonal"
          style={{ padding: "6px 12px" }}
          onClick={onUseSystemCamera}
        >
          Use system camera
        </button>
        <button type="button" className="tonal" style={{ padding: "6px 12px" }} onClick={onUsePhotos}>
          Choose from photos
        </button>
        {/* "Back" once pages exist: with a session in hand this returns to the page list,
            and calling it Cancel next to the scanner's real (destructive) Cancel is how a
            user taps away five captured pages meaning only to stop shooting. */}
        <button type="button" className="tonal" style={{ padding: "6px 12px" }} onClick={onCancel}>
          {pageCount > 0 ? "Back" : "Cancel"}
        </button>
      </div>
    </div>
  );
}
