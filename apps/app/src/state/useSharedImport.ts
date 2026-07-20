/**
 * Receive a file the user shared INTO the app from somewhere else and route it by kind:
 *
 *   audio / video → a lesson (usePendingShare → LessonsView)
 *   PDF / MusicXML → the Library, through the SAME captureBytes router the "Import"
 *                    button uses: a PDF is pinned locally and opened in the pdf.js
 *                    reader, a MusicXML/.mxl goes to the server as a gradeable piece.
 *
 * iOS: registered as a handler for public.audio/public.movie/com.adobe.pdf (Info.plist
 *   CFBundleDocumentTypes), so Safari / Chrome / Files / Drive show "Copy to Tentacle"
 *   on a PDF. iOS copies the file into Documents/Inbox and fires `appUrlOpen` with a
 *   file:// URL. (We register copy-in, NOT open-in-place — see the Info.plist comment.)
 * Android: an ACTION_SEND intent-filter (AndroidManifest) routes the share here.
 *
 * ⚠️ NOT YET VERIFIED ON-DEVICE. Known rough edges to expect when we test:
 *   - Filesystem.readFile on the iOS Inbox file:// URL may need a different path/Directory.
 *   - Android SEND delivers the file in Intent.EXTRA_STREAM (a content:// URI) which
 *     `appUrlOpen` does NOT reliably surface — Android likely needs a MainActivity bridge
 *     (read EXTRA_STREAM → notify JS). iOS is the path most likely to work first. That is
 *     also why the Android manifest deliberately does NOT advertise application/pdf yet:
 *     offering a share target that silently drops the file is worse than offering none.
 */
import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Filesystem } from "@capacitor/filesystem";
import { usePendingShare } from "./usePendingShare.ts";
import { extractSharedVideo } from "../lessons/videoImport.ts";
import { MAX_UPLOAD_MB } from "../api/lessons.ts";

// Formats worth trying to import (the server strips video to audio; see lessons/api.py).
const AUDIO_VIDEO = /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|aiff?|mp4|mov|m4v|webm|3gp|mkv)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|3gp)$/i;
// Sheet music. Only PDF is advertised in Info.plist, but the routing stays general
// because captureBytes decides by MAGIC BYTES, not by the extension the sender chose.
const SCORE = /\.(pdf|musicxml|mxl|xml)$/i;

function extType(name: string): string {
  return VIDEO.test(name) ? "video/mp4" : "audio/mp4";
}

/** Read a shared file out of the Inbox as raw bytes. The explicit `<ArrayBuffer>` matters:
 *  a bare `Uint8Array` widens to `ArrayBufferLike`, which is not a valid `BlobPart` and so
 *  cannot be handed to `new File([...])` on the lesson path. */
async function readShared(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const res = await Filesystem.readFile({ path });
  const b64 = typeof res.data === "string" ? res.data : "";
  if (!b64) return null;
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * A shared score → the Library. Routed through captureBytes so a share behaves exactly
 * like picking the same file with the Import button — same PDF-vs-MusicXML fork, same
 * local pin, no share-specific copy of the import rules. Returns true once the score is
 * in, so the caller can surface the Library; a PDF additionally opens in the reader,
 * which is what makes the import visibly land instead of finishing silently.
 *
 * pdf.js is loaded lazily (it is large, and most launches never read a scan). Safe here
 * because this module sits in the app's MAIN chunk — the WKWebView "Opening…" deadlock we
 * hit before came from a dynamic import nested INSIDE an already-lazy chunk.
 */
async function handleSharedScore(path: string, name: string): Promise<boolean> {
  const bytes = await readShared(path);
  if (!bytes) return false;
  const [{ captureBytes }, { pdfMeta }] = await Promise.all([
    import("../library/importCapture.ts"),
    import("../library/pdfjs.ts"),
  ]);
  const title = name.replace(/\.[^.]+$/, "");
  const res = await captureBytes(bytes, name, { title, source: "file" }, pdfMeta);
  if (res.error) {
    console.warn("[tentacle] shared score import failed:", res.error);
    return false;
  }
  if (res.savedImport) {
    const { useReaderSession } = await import("./useReaderSession.ts");
    useReaderSession.getState().openReader(res.savedImport);
  }
  return true;
}

/** The whole routing fork, exported so tests can drive it without a React renderer. */
export async function handleSharedUrl(
  url: string | undefined,
  onScore?: () => void,
): Promise<void> {
  const clean = (url ?? "").split("?")[0];
  if (!clean) return;
  const isScore = SCORE.test(clean);
  if (!isScore && !AUDIO_VIDEO.test(clean)) return; // not a share we handle — ignore
  const name = decodeURIComponent(clean.split("/").pop() || "shared-lesson.m4a");
  try {
    if (isScore) {
      if (await handleSharedScore(clean, name)) onScore?.();
      return;
    }
    if (VIDEO.test(clean)) {
      // A shared video goes through the native audio extractor — pulling a
      // multi-GB video through base64 into the WebView would OOM, and the raw
      // video is far over the upload cap anyway (see videoImport.ts).
      const audio = await extractSharedVideo(clean, () => {});
      if (audio) {
        const audioName = name.replace(/\.[^.]+$/, ".m4a");
        usePendingShare.getState().set(new File([audio], audioName, { type: "audio/mp4" }));
        return;
      }
      // No extractor (older shell / Android): only read the raw video if it's
      // small enough to survive both the base64 round-trip and the upload cap.
      const stat = await Filesystem.stat({ path: clean }).catch(() => null);
      if (stat && stat.size > MAX_UPLOAD_MB * 1024 * 1024) {
        console.warn("[tentacle] shared video too large to import without the native extractor");
        return;
      }
    }
    const bytes = await readShared(clean);
    if (!bytes) return;
    const file = new File([bytes], name, { type: extType(name) });
    usePendingShare.getState().set(file);
  } catch (e) {
    console.warn("[tentacle] shared-file import failed", e);
  }
}

export interface SharedImportHandlers {
  /** A shared score landed in the Library — bring the Library forward so it is visible. */
  onScore?: () => void;
}

/** Mount once at the app root. Catches a shared file at cold-launch and while running. */
export function useSharedImport(handlers: SharedImportHandlers = {}): void {
  // Held in a ref so the listener is registered ONCE. Taking the callback as a plain
  // dependency would re-run the effect on every render that passes a fresh closure,
  // tearing down and re-adding the appUrlOpen listener — and a share arriving in that
  // gap would be missed.
  const onScore = useRef(handlers.onScore);
  onScore.current = handlers.onScore;

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const fire = () => onScore.current?.();
    // Cold start: the app may have been launched by the share.
    void CapApp.getLaunchUrl().then((r) => handleSharedUrl(r?.url, fire));
    // Warm: shared while the app was already open.
    const handle = CapApp.addListener("appUrlOpen", (e) => void handleSharedUrl(e.url, fire));
    return () => {
      void handle.then((h) => h.remove());
    };
  }, []);
}
