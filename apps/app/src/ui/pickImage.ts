/**
 * Acquire a raw profile-picture image from one of three sources — the camera, the
 * photo library, or a file — as a full-resolution data URL. The caller then runs
 * it through the in-app cropper (see ImageCropper) to produce the final square
 * avatar, so we deliberately do NOT crop or downscale here.
 *
 * On native (iOS/Android via Capacitor) the camera and photo-library sources use
 * @capacitor/camera so the OS shows its real capture / picker UI — and a real
 * failure (e.g. permission denied) throws so the UI can explain it, rather than
 * silently bouncing to a second picker. On the web — or if the plugin is
 * unavailable — we fall back to a hidden `<input type="file">`.
 */

export type ImageSource = "camera" | "photos" | "file";

/** True on a Capacitor native shell (iOS/Android), false on the web. */
export async function isNativePlatform(): Promise<boolean> {
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Prompt for an image from `source` and return a raw data URL, or null if the
 * user cancelled. Throws on a real error (e.g. the OS denied access) so the
 * caller can surface it.
 */
export async function acquireImage(source: ImageSource): Promise<string | null> {
  if (source !== "file") {
    const native = await fromCamera(source);
    if (native !== "fallback") return native; // a data URL, or null on cancel
  }
  // Web, the explicit "file" source, or a native shell without the plugin.
  return fromFileInput(source === "camera");
}

/**
 * Native camera/photo-library capture. Returns the data URL, null if the user
 * cancelled, or the sentinel "fallback" when there's no native plugin to use
 * (web). A genuine capture error is thrown.
 */
async function fromCamera(source: "camera" | "photos"): Promise<string | null | "fallback"> {
  if (!(await isNativePlatform())) return "fallback";

  let plugin: typeof import("@capacitor/camera");
  try {
    plugin = await import("@capacitor/camera");
  } catch {
    return "fallback";
  }
  const { Camera, CameraResultType, CameraSource } = plugin;
  try {
    const photo = await Camera.getPhoto({
      source: source === "camera" ? CameraSource.Camera : CameraSource.Photos,
      resultType: CameraResultType.DataUrl,
      allowEditing: false, // we crop in-app, so keep the full frame
      quality: 92,
    });
    return photo.dataUrl ?? null;
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).toLowerCase();
    // Backing out of the OS sheet is a cancellation, not an error.
    if (msg.includes("cancel") || msg.includes("no image")) return null;
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * How long a picker that has already closed may still be at work before focus
 * having come back with no file is read as a cancel.
 *
 * iOS dismisses the photo sheet BEFORE it hands the file over: a 12 MP HEIC is
 * transcoded to JPEG first, which takes a second or two on an older phone, and
 * `change` fires only at the end of that. An 800 ms grace — enough for a desktop
 * dialog — resolved the cancel while the transcode was still running and then
 * ignored the photo when it arrived, so "Choose a file" quietly dropped exactly
 * the pictures a camera roll is full of. Every browser that fires `cancel`
 * (iOS 16.4, Chrome 113, Firefox 91 and later) reports a real cancel at once
 * regardless of this figure; it is the wait only a browser without that event
 * pays, and a few seconds of "Loading" after backing out of a picker there is
 * the far cheaper of the two mistakes.
 */
export const PICKER_SETTLE_MS = 4000;

/** The ways a hidden file picker can end, as fromFileInput hears them. */
export interface PickerSettler {
  /** `change` fired; the file, or null when it fired with none. */
  change(file: File | null): void;
  /** `cancel` fired — the browser saying the user backed out. Authoritative. */
  cancel(): void;
  /** Focus came back to the window: the picker sheet has closed, one way or another. */
  focusReturned(): void;
}

/**
 * Fold the three ways a picker ends into one answer, given exactly once.
 *
 * The first of `change` and `cancel` wins outright. Focus returning is only a
 * hint — the sheet closed, and either a file or nothing is on its way — so it
 * starts the grace above rather than deciding; a `change` inside that grace
 * cancels the timer, which is what the old code lacked: its timer settled null
 * and latched, so the file that followed was thrown away. Pure and timer-driven,
 * so the race is testable without a DOM.
 */
export function fileInputSettler(
  finish: (file: File | null) => void,
  graceMs = PICKER_SETTLE_MS,
): PickerSettler {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const done = (file: File | null) => {
    if (settled) return;
    settled = true;
    if (timer !== null) clearTimeout(timer);
    finish(file);
  };
  return {
    change: done,
    cancel: () => done(null),
    focusReturned: () => {
      // Focus can flicker back more than once while a sheet dismisses; one
      // grace, from the first return.
      if (settled || timer !== null) return;
      timer = setTimeout(() => done(null), graceMs);
    },
  };
}

/**
 * Hidden `<input type="file">`; `capture` nudges mobile straight to the camera.
 * Resolves null on cancel — including a browser that never fires `cancel` when
 * the user backs out (iOS before 16.4), so focus returning to the page is
 * watched as well; see fileInputSettler for how the two are reconciled.
 */
function fromFileInput(capture: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    if (capture) input.setAttribute("capture", "environment");
    input.style.display = "none";

    const settler = fileInputSettler((file) => {
      window.removeEventListener("focus", onFocus);
      input.remove();
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });

    const onFocus = () => settler.focusReturned();
    input.onchange = () => settler.change(input.files?.[0] ?? null);
    input.oncancel = () => settler.cancel();

    window.addEventListener("focus", onFocus);
    document.body.appendChild(input);
    input.click();
  });
}
