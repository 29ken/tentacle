/**
 * Receive an audio/video file the user shared into the app and route it to a lesson.
 *
 * iOS: registered as a handler for public.audio/public.movie (Info.plist
 *   CFBundleDocumentTypes), so Voice Memos / Files / Photos show "Copy to Tentacle".
 *   iOS copies the file into Documents/Inbox and fires `appUrlOpen` with a file:// URL.
 * Android: an ACTION_SEND intent-filter (AndroidManifest) routes the share here.
 *
 * ⚠️ NOT YET VERIFIED ON-DEVICE. Known rough edges to expect when we test:
 *   - Filesystem.readFile on the iOS Inbox file:// URL may need a different path/Directory.
 *   - Android SEND delivers the file in Intent.EXTRA_STREAM (a content:// URI) which
 *     `appUrlOpen` does NOT reliably surface — Android likely needs a MainActivity bridge
 *     (read EXTRA_STREAM → notify JS). iOS is the path most likely to work first.
 */
import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Filesystem } from "@capacitor/filesystem";
import { usePendingShare } from "./usePendingShare.ts";
import { extractSharedVideo } from "../lessons/videoImport.ts";
import { MAX_UPLOAD_MB } from "../api/lessons.ts";

// Formats worth trying to import (the server strips video to audio; see lessons/api.py).
const AUDIO_VIDEO = /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|aiff?|mp4|mov|m4v|webm|3gp|mkv)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|3gp)$/i;

function extType(name: string): string {
  return VIDEO.test(name) ? "video/mp4" : "audio/mp4";
}

async function handleSharedUrl(url: string | undefined): Promise<void> {
  const clean = (url ?? "").split("?")[0];
  if (!clean || !AUDIO_VIDEO.test(clean)) return; // not a media share — ignore
  const name = decodeURIComponent(clean.split("/").pop() || "shared-lesson.m4a");
  try {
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
    const res = await Filesystem.readFile({ path: clean });
    const b64 = typeof res.data === "string" ? res.data : "";
    if (!b64) return;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], name, { type: extType(name) });
    usePendingShare.getState().set(file);
  } catch (e) {
    console.warn("[tentacle] shared-file import failed", e);
  }
}

/** Mount once at the app root. Catches a shared file at cold-launch and while running. */
export function useSharedImport(): void {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    // Cold start: the app may have been launched by the share.
    void CapApp.getLaunchUrl().then((r) => handleSharedUrl(r?.url));
    // Warm: shared while the app was already open.
    const handle = CapApp.addListener("appUrlOpen", (e) => void handleSharedUrl(e.url));
    return () => {
      void handle.then((h) => h.remove());
    };
  }, []);
}
