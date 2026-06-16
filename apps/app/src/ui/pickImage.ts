/**
 * Pick a profile picture from one of three sources — the camera, the photo
 * library, or a file — and return it as a small, square JPEG data URL ready to
 * store on the profile.
 *
 * On native (iOS/Android via Capacitor) the camera and photo-library sources use
 * @capacitor/camera so the OS shows its real capture / picker UI. On the web — or
 * if the plugin/permission is unavailable — we fall back to a hidden `<input
 * type="file">` (with `capture` for the camera), which the browser and the iOS
 * WKWebView both understand. Whatever the source, the result is centre-cropped to
 * a square and downscaled so the data URL stays a few tens of KB.
 */

export type ImageSource = "camera" | "photos" | "file";

const MAX_SIDE = 256; // px — a crisp avatar without bloating the stored data URL
const JPEG_QUALITY = 0.85;

/**
 * Prompt for an image from `source` and return a resized data URL, or null if
 * the user cancelled (or no image could be read).
 */
export async function pickProfileImage(source: ImageSource): Promise<string | null> {
  let raw: string | null;
  if (source === "file") {
    raw = await fromFileInput(false);
  } else {
    const native = await fromCamera(source);
    raw = native === "fallback" ? await fromFileInput(source === "camera") : native;
  }
  if (!raw) return null;
  try {
    return await resizeSquare(raw);
  } catch {
    return raw; // a working picture beats failing on a resize edge case
  }
}

/**
 * Native camera/photo-library capture. Returns the data URL, null if the user
 * cancelled, or the sentinel "fallback" when we should use the file input
 * instead (web, plugin missing, or permission denied).
 */
async function fromCamera(source: "camera" | "photos"): Promise<string | null | "fallback"> {
  let isNative = false;
  try {
    const { Capacitor } = await import("@capacitor/core");
    isNative = Capacitor.isNativePlatform();
  } catch {
    return "fallback";
  }
  if (!isNative) return "fallback";

  try {
    const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");
    const photo = await Camera.getPhoto({
      source: source === "camera" ? CameraSource.Camera : CameraSource.Photos,
      resultType: CameraResultType.DataUrl,
      allowEditing: true, // square crop in the OS picker
      quality: 85,
      width: 512,
      height: 512,
    });
    return photo.dataUrl ?? null;
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).toLowerCase();
    // The user backing out of the OS sheet is a cancellation, not an error.
    if (msg.includes("cancel")) return null;
    return "fallback";
  }
}

/** Hidden `<input type="file">`; `capture` nudges mobile straight to the camera. */
function fromFileInput(capture: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    if (capture) input.setAttribute("capture", "environment");
    input.style.display = "none";
    input.onchange = () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    };
    document.body.appendChild(input);
    input.click();
  });
}

/** Centre-crop to a square and downscale to MAX_SIDE, re-encoding as JPEG. */
async function resizeSquare(dataUrl: string): Promise<string> {
  const img = await loadImage(dataUrl);
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  if (!side) return dataUrl;
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  const target = Math.min(MAX_SIDE, side);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = target;
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("could not decode image"));
    img.src = src;
  });
}
