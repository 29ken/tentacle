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
 * Hidden `<input type="file">`; `capture` nudges mobile straight to the camera.
 * Resolves null on cancel — including iOS, which never fires `change` when the
 * user backs out, so we also watch for focus returning to the page.
 */
function fromFileInput(capture: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    if (capture) input.setAttribute("capture", "environment");
    input.style.display = "none";

    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocus);
      input.remove();
      resolve(value);
    };

    // When the picker closes, focus returns to the window. If no file landed
    // shortly after, treat it as a cancel (so the caller never hangs on "Loading").
    const onFocus = () => {
      setTimeout(() => {
        if (!input.files || input.files.length === 0) finish(null);
      }, 800);
    };

    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      const reader = new FileReader();
      reader.onload = () => finish(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => finish(null);
      reader.readAsDataURL(file);
    };
    input.oncancel = () => finish(null);

    window.addEventListener("focus", onFocus);
    document.body.appendChild(input);
    input.click();
  });
}
