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

// Formats worth trying to import (the server strips video to audio; see lessons/api.py).
const AUDIO_VIDEO = /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|aiff?|mp4|mov|m4v|webm|3gp|mkv)$/i;

function extType(name: string): string {
  return /\.(mp4|mov|m4v|webm|mkv|3gp)$/i.test(name) ? "video/mp4" : "audio/mp4";
}

async function handleSharedUrl(url: string | undefined): Promise<void> {
  const clean = (url ?? "").split("?")[0];
  if (!clean || !AUDIO_VIDEO.test(clean)) return; // not a media share — ignore
  try {
    const res = await Filesystem.readFile({ path: clean });
    const b64 = typeof res.data === "string" ? res.data : "";
    if (!b64) return;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const name = decodeURIComponent(clean.split("/").pop() || "shared-lesson.m4a");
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
