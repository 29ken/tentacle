/**
 * Receive a file the user shared INTO the app from somewhere else and route it by kind:
 *
 *   audio / video → a lesson (usePendingShare → LessonsView)
 *   PDF / MusicXML → the Library, through the SAME captureBytes router the "Import"
 *                    button uses: a PDF is pinned locally and opened in the pdf.js
 *                    reader, a MusicXML/.mxl goes to the server as a gradeable piece.
 *
 * iOS reaches this hook two ways, both ending in a Documents/Inbox file:// URL routed
 * through `handleSharedUrl`:
 *   1. Share EXTENSION (top row, next to AirDrop/GoodNotes) — a PDF only. The extension
 *      drops the file in the App Group container; SharedImportPlugin.consume() moves it
 *      into Inbox and hands back its URL. We drain it on launch and on resume (the
 *      extension usually cannot pop the app to the front itself — see ShareViewController).
 *   2. Document types (Info.plist CFBundleDocumentTypes) — the lower "Copy to Tentacle"
 *      action, for audio/video/PDF. iOS copies the file into Inbox and fires `appUrlOpen`.
 * Android: NOT wired up. The manifest advertises no share target at all — see below.
 *
 * ⚠️ NOT YET VERIFIED ON-DEVICE. Known rough edges to expect when we test:
 *   - Filesystem.readFile on the iOS Inbox file:// URL may need a different path/Directory.
 *   - Android SEND delivers the file in Intent.EXTRA_STREAM (a content:// URI) which
 *     `appUrlOpen` does NOT surface at all — MainActivity is a bare BridgeActivity, so
 *     nothing reads the extra and the share is silently dropped while the app opens as
 *     if it worked. Offering a share target that drops the file is worse than offering
 *     none, so the ACTION_SEND filter is withheld until the MainActivity bridge exists
 *     (read EXTRA_STREAM → copy into the files dir → notify JS), the same call already
 *     made for application/pdf. iOS is the path most likely to work first.
 */
import { useEffect, useRef } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { deleteFileAt, readFileBytes } from "./fileBytes.ts";
import { usePendingShare } from "./usePendingShare.ts";
import { extractSharedVideo } from "../lessons/videoImport.ts";
import { MAX_UPLOAD_MB } from "../api/lessons.ts";
import { notify } from "../ui/notices.ts";
import { tf } from "../i18n.ts";

/** Native bridge to the Share Extension drop-box (SharedImportPlugin.swift). Returns the
 *  Inbox file:// URLs of PDFs shared via the top-row share target, once each. */
interface SharedImportPlugin {
  consume(): Promise<{ files: string[] }>;
}
const SharedImport = registerPlugin<SharedImportPlugin>("SharedImport");

/** The custom scheme the extension opens to nudge the app forward (App Info.plist). */
const SHARE_SCHEME = "tentacle-share";

// Formats worth trying to import (the server strips video to audio; see lessons/api.py).
const AUDIO_VIDEO = /\.(m4a|mp3|wav|aac|ogg|oga|flac|caf|aiff?|mp4|mov|m4v|webm|3gp|mkv)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|3gp)$/i;
// Sheet music. Only PDF is advertised in Info.plist, but the routing stays general
// because captureBytes decides by MAGIC BYTES, not by the extension the sender chose.
const SCORE = /\.(pdf|musicxml|mxl|xml)$/i;

function extType(name: string): string {
  return VIDEO.test(name) ? "video/mp4" : "audio/mp4";
}

/** Read a shared file out of the Inbox as raw bytes. Goes through the file scheme rather
 *  than base64 (see state/fileBytes.ts) — the same round-trip that froze a big IMSLP scan is
 *  waiting here for anyone who shares a large PDF into the app. */
async function readShared(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  return readFileBytes(path);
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
  const [{ captureBytes }, { pdfMeta }, { askSheetName, defaultSheetName }] = await Promise.all([
    import("../library/importCapture.ts"),
    import("../library/pdfjs.ts"),
    import("../library/nameOnSave.ts"),
  ]);
  // Same naming step a picked file gets — a share is an import, and the name another app
  // chose for the file ("IMSLP123456-PMLP54321-Violin_I") is the one most worth replacing.
  const title = askSheetName(defaultSheetName(name));
  // `path` too: the shared file is already on disk, so a PDF is pinned by copying it rather
  // than re-encoding the whole thing to base64 to push back over the bridge.
  const res = await captureBytes(bytes, name, { title, source: "file" }, pdfMeta, path);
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
  // What the player is told when this does not work. It used to be a console.warn and
  // a deleted Inbox copy: the share simply appeared to have done nothing, and the only
  // copy was gone (audit b3#54). Ken ruled: keep the copy, say so, offer a way on. The
  // Retry runs this same handler on the same Inbox file, which is still there.
  let ok = false;
  let why: string | null = null;
  try {
    if (isScore) {
      ok = await handleSharedScore(clean, name);
      if (ok) onScore?.();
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
        ok = true;
        return;
      }
      // No extractor (older shell / Android): only read the raw video if it's
      // small enough to survive both the base64 round-trip and the upload cap.
      const stat = await Filesystem.stat({ path: clean }).catch(() => null);
      if (stat && stat.size > MAX_UPLOAD_MB * 1024 * 1024) {
        why = tf("{name} is too large to import here.", { name });
        return;
      }
    }
    const bytes = await readShared(clean);
    if (!bytes) return;
    const file = new File([bytes], name, { type: extType(name) });
    usePendingShare.getState().set(file);
    ok = true;
  } catch (e) {
    console.warn("[tentacle] shared-file import failed", e);
  } finally {
    // A SPENT Inbox copy is deleted: a score was pinned into the import store, media
    // became an in-memory File. Leaving those made every share a PERMANENT duplicate in
    // Documents (iCloud-backed) — nothing ever read the Inbox again. A copy the import
    // FAILED on is kept, because it is the only copy and the Retry below needs it;
    // sweepInbox clears it after an hour if nobody does. Only Inbox files either way: a
    // doc-types launch can hand us other URLs, and those are not ours to delete.
    const inbox = /^file:.*\/Inbox\//.test(clean);
    if (ok) {
      if (inbox) void deleteFileAt(clean);
    } else {
      notify({
        text: why ?? tf("Couldn't import {name}.", { name }),
        key: `share:${clean}`,
        action: why
          ? undefined
          : { label: "Retry", run: () => void handleSharedUrl(url, onScore) },
      });
    }
  }
}

/** Age at which an Inbox file counts as abandoned. Live shares are handled (and deleted)
 *  within seconds of landing, so an hour comfortably clears any handler still in flight. */
const INBOX_SWEEP_AGE_MS = 60 * 60 * 1000;

/**
 * Delete Inbox leftovers no share will come back for — the strays this file's own bug made:
 * every share route copies into Documents/Inbox, and until `handleSharedUrl` cleaned up
 * after itself nothing ever deleted the copies, so each score ever shared in sat there for
 * good next to the import store's own pinned copy. Runs once per cold start, after the
 * launch-time share handling has had its turn (see useSharedImport), and only touches files
 * old enough that no live handler can still want them. Exported for tests.
 */
export async function sweepInbox(now: number = Date.now()): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    // Directory.Data is Documents on iOS — Inbox is where both share routes land files.
    const { files } = await Filesystem.readdir({ path: "Inbox", directory: Directory.Data });
    for (const f of files) {
      if (f.type !== "file") continue;
      if (now - (f.mtime ?? 0) < INBOX_SWEEP_AGE_MS) continue;
      await deleteFileAt(`Inbox/${f.name}`, Directory.Data);
    }
  } catch {
    /* no Inbox yet — nothing was ever shared in */
  }
}

/**
 * Drain any PDFs the Share Extension left in the App Group container and import each.
 * The plugin has already moved them into Inbox and stripped the collision prefix, so we
 * just route each Inbox URL through the same fork as every other share. Silent + safe on
 * web / older shells where the plugin isn't present. Exported for tests.
 */
export async function drainSharedImports(onScore?: () => void): Promise<void> {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("SharedImport")) return;
  let files: string[] = [];
  try {
    files = (await SharedImport.consume()).files ?? [];
  } catch (e) {
    console.warn("[tentacle] draining shared imports failed", e);
    return;
  }
  // Sequential, not parallel: two shared PDFs both opening the reader would race over the
  // single open-scan slot; one after another lands them both, last one showing.
  for (const url of files) await handleSharedUrl(url, onScore);
}

/**
 * Sign-out: empty the share-sheet drop-box and the Inbox WITHOUT importing anything.
 *
 * A PDF shared in but never drained — the app was killed before its next launch — sat in
 * the App Group container across a sign-out, and the next launch's `consume()` would have
 * imported it into the NEXT person's library. So the box is consumed and every Inbox file,
 * fresh or stale, is deleted rather than routed. Best-effort like the rest of the purge:
 * a tier that is unavailable holds nothing to leak. Exported for tests and purgeLibrary.
 */
export async function purgeSharedInbox(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (Capacitor.isPluginAvailable("SharedImport")) {
    try {
      for (const url of (await SharedImport.consume()).files ?? []) await deleteFileAt(url);
    } catch {
      /* nothing in the box, or an older shell without the plugin */
    }
  }
  // Every Inbox file, not just the hour-old strays: nothing may outlive the sign-out.
  await sweepInbox(Number.POSITIVE_INFINITY);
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
    // Cold start: the app may have been launched by a "Copy to Tentacle" (appUrlOpen)
    // or by a top-row share (a PDF waiting in the extension's drop-box). Once both have
    // had their turn, sweep the Inbox strays of past sessions — sequenced so the sweep
    // can never race a launch file that is still being read.
    const launch = CapApp.getLaunchUrl().then((r) => handleSharedUrl(r?.url, fire));
    const drained = drainSharedImports(fire);
    void Promise.allSettled([launch, drained]).then(() => sweepInbox());
    // Warm: shared while the app was already open. The extension can't reliably foreground
    // us, so a PDF shared into the background app is picked up on resume; drain then too.
    const onOpen = CapApp.addListener("appUrlOpen", (e) => {
      // The extension's nudge (tentacle-share://) carries no file — it just means "come
      // drain the box". Any other URL is a real Inbox file from the doc-types path.
      if (e.url?.startsWith(`${SHARE_SCHEME}:`)) void drainSharedImports(fire);
      else void handleSharedUrl(e.url, fire);
    });
    const onResume = CapApp.addListener("resume", () => void drainSharedImports(fire));
    return () => {
      void onOpen.then((h) => h.remove());
      void onResume.then((h) => h.remove());
    };
  }, []);
}
