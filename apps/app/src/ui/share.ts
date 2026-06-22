/**
 * Hand a generated file (a recording, an exported sheet image) to the user: the
 * native OS share sheet when available — so they can Save to Files, AirDrop,
 * message or email it — falling back to a plain browser download elsewhere.
 *
 * On the Capacitor iOS/Android shell and modern mobile browsers the Web Share
 * API (level 2, files) drives the real OS share sheet straight from the
 * WKWebView, so we deliberately do NOT pull in a native plugin for this. Desktop
 * browsers without file-sharing get an <a download> instead.
 */

/** Whether this platform can share actual *files* (not merely text/links). The
 *  Web Share API is feature-detected at runtime: the DOM types declare it, but
 *  older browsers (and non-secure contexts) don't implement it. */
export function canShareFiles(file: File): boolean {
  if (typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare === "function") return navigator.canShare({ files: [file] });
  return true; // share() exists but no canShare() to consult — assume it can.
}

export type ShareResult = "shared" | "downloaded";

/**
 * Deliver `file` via the OS share sheet, or download it if sharing isn't
 * available. A user dismissing the share sheet counts as handled (we don't then
 * also force a download). Returns how it was delivered.
 */
export async function shareOrSaveFile(file: File): Promise<ShareResult> {
  if (canShareFiles(file)) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return "shared";
    } catch (err) {
      // The user dismissed the sheet — treat as done, don't fall through to a download.
      if (err instanceof DOMException && err.name === "AbortError") return "shared";
      // Anything else (share unsupported mid-call, blocked): fall back to a download.
    }
  }
  downloadFile(file);
  return "downloaded";
}

function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke once the download has had a chance to start.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Turn a title into a safe, readable file stem ("Bach: Air" → "Bach_Air"). */
export function fileStem(name: string | undefined, fallback: string): string {
  const stem = (name ?? "").trim().replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "");
  return stem || fallback;
}
