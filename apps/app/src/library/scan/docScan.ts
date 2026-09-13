/**
 * The bridge to Apple's document camera (DocScanPlugin, VisionKit) — the capture
 * half of the scanner's iOS pivot.
 *
 * WHY PREFER IT: the system scanner is Apple's own exposure, edge detection,
 * auto-shutter and multi-page flow — the parts of scanning that live below what
 * a WebView can reach (the in-web camera cannot even set exposure bias, which is
 * how "the viewfinder looked fine, the photo came out dark" happened). It is
 * also exactly what Newzik ships as its entire scanner. The difference here is
 * that we take its pages as INPUT: everything after capture — staff-line
 * deskew, the Scan/Color/Photo finish, spread splitting, the PDF encode — stays
 * this app's own pipeline, which is the half VisionKit doesn't do.
 *
 * WHY THIS FILE STAYS THIN: availability is a genuine tri-state (Android and
 * the web have no plugin; a simulator has the plugin but no camera), and every
 * caller decision — fall back to the in-web viewfinder, show a notice — belongs
 * to the UI. So this exposes exactly two things: "is the native scanner real
 * here", and "run it, give me the pages as bytes". Pages cross the bridge as
 * FILES and are read over the asset scheme (see fileBytes.ts for why base64
 * through the bridge is a wall), then deleted — they are tmp-dir copies whose
 * only purpose was the crossing.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Filesystem } from "@capacitor/filesystem";
import { readFileBytes } from "../../state/fileBytes.ts";

interface DocScanNative {
  isAvailable(): Promise<{ available?: boolean }>;
  scan(): Promise<{ status?: string; pages?: string[]; captured?: number; message?: string }>;
}

const DocScan = registerPlugin<DocScanNative>("DocScan");

/** Whether the native document scanner can actually present here. False on the
 *  web, on Android, on an old shell without the plugin, and on hardware without
 *  a camera — every failure mode collapses to "use the fallback". */
export async function docScanAvailable(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    return (await DocScan.isAvailable()).available === true;
  } catch {
    return false;
  }
}

export type DocScanResult =
  /**
   * `captured` is how many pages the user shot, which is NOT always `pages.length`: a
   * page whose bytes cannot be read back is dropped here, and a page the native side
   * could not encode or write never even reached us. The caller has to be told, because
   * nothing else can tell — the scan is not persisted until Save and the user has usually
   * put the book away by then. See the read loop below.
   */
  | { status: "done"; pages: Uint8Array<ArrayBuffer>[]; captured: number }
  | { status: "cancelled" }
  | { status: "error"; message?: string };

/**
 * Present the document camera and return the captured pages as JPEG bytes, in
 * scan order. Every non-success collapses to "cancelled" or "error" — callers
 * never see file paths, statuses they'd have to interpret, or a rejection.
 */
export async function presentDocScan(): Promise<DocScanResult> {
  let res: Awaited<ReturnType<DocScanNative["scan"]>>;
  try {
    res = await DocScan.scan();
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : undefined };
  }
  if (res.status === "cancelled") return { status: "cancelled" };
  if (res.status !== "done" || !res.pages || res.pages.length === 0) {
    return { status: "error", message: res.message };
  }

  const pages: Uint8Array<ArrayBuffer>[] = [];
  for (const path of res.pages) {
    const bytes = await readFileBytes(path);
    if (bytes && bytes.length > 0) {
      pages.push(bytes);
      // Deleted only once the bytes are safely in hand. The tmp copy is the ONLY copy —
      // nothing is persisted until Save — so removing it after a failed read threw away
      // the page for good; a leftover in the OS temp dir is reclaimed by the system
      // anyway, which makes keeping it the cheaper of the two mistakes.
      void Filesystem.deleteFile({ path }).catch(() => {});
    }
  }
  // The native side counts what VisionKit handed it, before any page could be lost to a
  // JPEG that would not encode or a tmp write on a full disk; the paths array is what
  // survived that. Baselining on the paths would hide every native loss, so the shot count
  // is preferred and the path count is only the fallback for a shell that predates it.
  const captured = Math.max(res.captured ?? 0, res.pages.length);
  return pages.length > 0 ? { status: "done", pages, captured } : { status: "error" };
}
