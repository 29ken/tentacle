import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";

import { canStore } from "../state/canStore.ts";

/**
 * WHY A READER CRASH LEAVES NO TRACE, AND WHAT THIS DOES ABOUT IT.
 *
 * "It crashed while I was flipping through the score" is, on iOS, almost never a crash of the
 * app. The app is a WKWebView, and WKWebView runs the page in a SEPARATE process (WebContent).
 * When that process runs out of memory the system kills it alone — the app process is untouched,
 * so iOS writes NO crash report for it, and `devicectl`/Xcode show nothing at all. Capacitor
 * catches the death in `WebViewDelegationHandler.webViewWebContentProcessDidTerminate`, calls
 * `bridge.reset()` and `webView.reload()`, and says nothing the user can see. From the reading
 * stand it looks exactly like a crash: the score vanishes, the app boots from the splash, and
 * your place is gone. From a laptop afterwards it looks like nothing happened whatsoever.
 *
 * So the only way to ever know is to leave the evidence BEFORE the kill. This module keeps a
 * live marker of what the reader is doing, and reads it back on the next open: a marker that is
 * still open, and was last seen on-screen rather than backgrounded, means the previous run died
 * where it stood. That is a renderer kill, and the breadcrumb in the marker says what it was
 * carrying at the time.
 *
 * TWO STORAGE TIERS, DELIBERATELY.
 *
 * - The live marker is `localStorage`, because a WebContent kill arrives with NO warning: no
 *   event, no unload, no chance to flush anything asynchronous. Only a synchronous write that
 *   has ALREADY happened survives, which rules out the Filesystem bridge for the hot path.
 * - The detected crash is then appended to a real file (`Directory.Data`, which Capacitor maps
 *   to Documents). That tier exists so the record outlives WebKit's storage reaper AND so it can
 *   be pulled off a device without the phone in hand:
 *     xcrun devicectl device info files --device <id> \
 *       --domain-type appDataContainer --domain-identifier <bundle id> \
 *       --subdirectory Documents/tentacle-diagnostics
 *   Documents is the only app-container directory this project has confirmed readable that way,
 *   which is worth more here than the not-backed-up tidiness `pageStore` picks for its pixels.
 *
 * Everything is BEST EFFORT. Forensics must never be able to break the reader it watches, so
 * every entry point swallows its own failures and the reader never awaits a durable write.
 */

/** What the reader was carrying when the marker was last written. */
export interface ReaderBreadcrumb {
  /** Which document — the import id, and the title as shown on the tile. */
  importId: string;
  title: string;
  /** Where in it. */
  page: number;
  pages: number;
  /** Pages whose host holds pixels right now — canvases AND restored `<img>`s (`paintedRef`). */
  painted: number;
  /** Pages holding a live, sharp render canvas (`renderedRef`). */
  rendered: number;
  /** Page JPEGs held in the in-memory raster cache (`rasterRef`). */
  rasters: number;
  /** Backing-store pixels ONE fitted page canvas costs at this layout (`canvasPxRef`). */
  pagePx: number;
  /** Pages per screen — 2 on a spread, which doubles every per-page cost above. */
  perScreen: number;
  /** When this breadcrumb was written (epoch ms). */
  at: number;
}

/**
 * The live marker.
 *
 * `hidden` is what separates a crash from an ordinary death. iOS fires `visibilitychange`
 * when the app is backgrounded, and it only terminates a backgrounded app afterwards — so a
 * marker last seen HIDDEN was reclaimed while parked, which is routine and not worth reporting.
 * A marker last seen VISIBLE died with the reader on screen in front of someone.
 */
export interface ReaderSession {
  v: 1;
  /** When the reader opened (epoch ms). */
  started: number;
  hidden: boolean;
  crumb: ReaderBreadcrumb;
}

/** A previous session that did not close cleanly. */
export interface ReaderCrash {
  /** When the crash was DETECTED — i.e. the next reader open (epoch ms). */
  at: number;
  session: ReaderSession;
}

/** The live marker's key, and the folder the detected crashes are appended to. Both are
 *  exported for the sign-out purge: a marker or a history left behind names the PREVIOUS
 *  student's document to the next one ("The reader restarted while you were on page 3 of
 *  …"), and the file records which pieces which pupils read. See purgeLibrary.ts. */
export const READER_SESSION_KEY = "tentacle.reader.session.v1";
export const DIAG_DIR = "tentacle-diagnostics";
const KEY = READER_SESSION_KEY;
const DIAG_FILE = `${DIAG_DIR}/reader-crashes.json`;
/** Enough history to see a pattern; small enough that the file stays a single cheap read. */
const KEEP_CRASHES = 20;

const native = Capacitor.isNativePlatform();

/**
 * Estimated bytes the pages currently held would cost if WebKit is holding every decode.
 *
 * This is the number the whole exercise is for. A page's decoded form is `pagePx` pixels at 4
 * bytes each, and the reader keeps as many of them attached as full-res `<img>`s as `rasterCap`
 * affords. The design BETS that WebKit treats those decodes as purgeable and drops them under
 * pressure; flipping fast is exactly the case that forces them all to decode faster than they
 * can be purged. Recording the estimate at the moment of death turns that bet into something
 * you can read afterwards — and is how the 13-inch iPad's 1.28 GB was found.
 *
 * It is deliberately an upper bound, not a measurement — WebKit exposes no way to ask.
 */
export const estimatedPixelBytes = (crumb: ReaderBreadcrumb): number =>
  Math.max(0, crumb.painted) * Math.max(0, crumb.pagePx) * 4;

/**
 * Did the previous session die where it stood?
 *
 * Pure, so the one decision that matters — what counts as a crash — is pinned by tests rather
 * than only observable by killing a real phone.
 */
export const diagnose = (session: ReaderSession | null, now: number): ReaderCrash | null => {
  if (!session || session.v !== 1) return null;
  // Backgrounded first, then reclaimed: iOS doing its job, not a crash.
  if (session.hidden) return null;
  return { at: now, session };
};

/** One line a human can act on, for the log and for the reader's own notice. */
export const describeCrash = (crash: ReaderCrash): string => {
  const { crumb } = crash.session;
  const mb = Math.round(estimatedPixelBytes(crumb) / (1024 * 1024));
  const where = crumb.pages > 0 ? `page ${crumb.page} of ${crumb.pages}` : `page ${crumb.page}`;
  return (
    `The reader restarted while you were on ${where} of "${crumb.title}". ` +
    `It was holding ${crumb.painted} rendered pages (~${mb} MB of image data), ` +
    `${crumb.rendered} of them at full sharpness. ` +
    `This is the web view running out of memory, not an app crash.`
  );
};

const readSession = (): ReaderSession | null => {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ReaderSession | null;
    return parsed && parsed.v === 1 && parsed.crumb ? parsed : null;
  } catch {
    return null;
  }
};

const writeSession = (session: ReaderSession): void => {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    /* storage full/unavailable — we simply lose the ability to report the next kill */
  }
};

/** Append a detected crash to the durable file. Never awaited by the reader. */
async function persistCrash(crash: ReaderCrash): Promise<void> {
  if (!native) return;
  try {
    let history: ReaderCrash[] = [];
    try {
      const r = await Filesystem.readFile({
        path: DIAG_FILE,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      const parsed = JSON.parse(String(r.data)) as ReaderCrash[];
      if (Array.isArray(parsed)) history = parsed;
    } catch {
      /* first crash on this device — start the file */
    }
    history.push(crash);
    await Filesystem.mkdir({ path: DIAG_DIR, directory: Directory.Data, recursive: true }).catch(
      () => {
        /* already there */
      },
    );
    await Filesystem.writeFile({
      path: DIAG_FILE,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      data: JSON.stringify(history.slice(-KEEP_CRASHES), null, 2),
      recursive: true,
    });
  } catch {
    /* best effort — the console line below is still there */
  }
}

/**
 * Open a session, and report the previous one if it never closed.
 *
 * Called once when the reader mounts. Returns the crash to show, or null.
 */
export function openReaderSession(crumb: ReaderBreadcrumb): ReaderCrash | null {
  const now = crumb.at;
  const crash = diagnose(readSession(), now);
  if (crash) {
    // eslint-disable-next-line no-console -- this line IS the feature: the only trace a
    // WebContent kill otherwise leaves anywhere on the device.
    console.warn(`[reader-forensics] ${describeCrash(crash)}`, crash);
    void persistCrash(crash);
  }
  writeSession({ v: 1, started: now, hidden: false, crumb });
  return crash;
}

/**
 * Update the breadcrumb.
 *
 * Cheap enough for a page turn: one small `JSON.stringify` and a synchronous localStorage write.
 * It has to be synchronous — see the module note. Callers should still throttle to page-settle
 * rather than calling it per scroll frame.
 */
export function markReaderCrumb(crumb: ReaderBreadcrumb): void {
  const session = readSession();
  if (!session) {
    writeSession({ v: 1, started: crumb.at, hidden: false, crumb });
    return;
  }
  writeSession({ ...session, crumb });
}

/** Record whether the app is on screen, so a routine background kill is not read as a crash. */
export function markReaderVisibility(hidden: boolean): void {
  const session = readSession();
  if (session) writeSession({ ...session, hidden });
}

/** Close the session cleanly — the reader was left, so nothing died. */
export function closeReaderSession(): void {
  if (!canStore()) return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to do; a stale marker only risks one false report */
  }
}
