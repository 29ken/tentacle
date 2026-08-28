/**
 * COVERS: the picture of page 1 that a document's tile wears on the library board.
 *
 * The board used to draw every score as the same paper rectangle with a generic page/note
 * glyph on it, so a shelf of twenty scans was twenty identical tiles and the only thing
 * telling them apart was the caption. A cover is the fix a bookshelf already knows: show the
 * thing itself. The first page of a score is unusually good at this — title, composer, the
 * shape of the opening system — so a glance is enough to find the piece you meant.
 *
 * This file is the SCAN half and the shared machinery: identity, the durable store, the queue,
 * and the visibility gate. Engraving a MusicXML score's first page is a different enough job to
 * live in `scoreCover.ts`, reached from `renderCover` through a dynamic import so that the
 * 1.2MB engraver never loads for a library whose covers are all made.
 *
 * THE COST IS THE DESIGN. A cover is a rendered page, and rendering pages is exactly what this
 * project has been jetsam-killed doing (see `layout/readerWindow.ts`, `thumbs.ts`). The board
 * can hold a hundred documents at once, so a naive "render page 1 of everything on mount" is
 * the memory failure again with a nicer excuse. Three rules keep it honest:
 *
 *  1. GENERATED AT MOST ONCE, EVER. A cover is written to durable storage keyed by the scan's
 *     content hash, so the second visit to the library — and every visit after it, on any day —
 *     is a file read of a ~20KB JPEG. pdf.js is only ever asked about a document nobody has
 *     made a cover for yet.
 *  2. THE READER'S PAGE CACHE FIRST. Any score the player has opened already has page 1 on
 *     disk at full resolution (`pageStore`), so its cover is a decode-and-downscale — no PDF
 *     load, no pdf.js, no worker. Only a never-opened document takes the expensive path.
 *  3. ONE AT A TIME. Cover generation runs through a queue with a concurrency of one, because
 *     the expensive path holds a whole PDF's bytes in memory while it runs and a board full of
 *     IMSLP scans would otherwise try to hold twenty of them at once.
 *
 * pdf.js itself is imported DYNAMICALLY, at the moment a cover actually has to be rendered from
 * a PDF. Not for the download — `pdfjs-dist` rides the `vendor` catch-all chunk today, so its
 * parse is already paid at boot whatever this file does (see vite.config.ts's manualChunks note,
 * and don't take this as a reason not to fix that) — but for the WORKER. Loading the module
 * spins up a Web Worker and its WASM image decoders, and a library whose documents all have
 * covers should never start one just by being opened, which after the first pass is every
 * session.
 *
 * The arithmetic and the identity rules are pure and live at the top of this file under test —
 * there is no jsdom in this project, so anything only reachable through a React component is
 * untestable, and the parts that decide what gets rendered should not be those.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { base64FromBytes, bytesFromBase64 } from "../state/base64.ts";
import type { LibraryDoc } from "./libraryDocs.ts";
import { cachedFirstPage } from "./pageStore.ts";

/**
 * Longest edge of a stored cover, in device pixels.
 *
 * A board tile is at most ~180 CSS px wide on a large iPad, so 320px covers a 2× screen with a
 * little slack and still reads as engraving rather than a grey smear. It is also small enough
 * that the whole library is a rounding error: ~20KB per cover as JPEG, so five hundred scores
 * is ~10MB against the reader's own 400MB page budget.
 */
export const COVER_MAX_PX = 320;

/** JPEG quality for a stored cover. Below ~0.7 the staff lines start to ring. */
export const COVER_QUALITY = 0.72;

/**
 * How many covers may be generated at once.
 *
 * ONE. Not a tuning choice: the render path holds an entire PDF's bytes plus a pdf.js document
 * for the length of the job, and a big IMSLP scan is tens of megabytes on its own. Two in
 * flight is two of those, on a phone, behind a screen the player is scrolling.
 */
export const COVER_CONCURRENCY = 1;

/**
 * The largest PDF this will open just to make a cover.
 *
 * Rendering from the PDF means holding the WHOLE file in memory — `readBytes` has no partial
 * read, and pdf.js is handed the bytes — and a full IMSLP orchestral scan runs to a hundred
 * megabytes. Doing that for a document the player has never opened, unprompted, while they
 * scroll a board, is a spike this app has been killed for before. The reader takes the same
 * spike, but only when someone actually asks for the score.
 *
 * 60MB covers the overwhelming majority of scans. Above it the tile keeps its glyph until the
 * document is opened once — after which its cover comes free from the reader's page cache, so
 * the rule costs nothing permanent.
 */
export const COVER_PDF_MAX_BYTES = 60 * 1024 * 1024;

/** Is this file small enough to open purely to photograph its first page? An unknown size
 *  (0, or a row this device has no record of) is treated as fine — the guard is for the
 *  known-enormous, not for everything unproven. */
export const worthOpening = (byteSize: number | undefined): boolean =>
  !byteSize || byteSize <= COVER_PDF_MAX_BYTES;

/**
 * Where this document's cover comes from, or null when it has none to show.
 *
 * Two shapes, because the two kinds of document are pictured by completely different machinery:
 * a scan is DECODED out of its PDF (below), a score is ENGRAVED by OSMD (`scoreCover.ts`). The
 * `url` is what tells them apart at every call site, and for a score it is also the identity —
 * a piece is its MusicXML, whether it arrived as repertoire, a download or a sheet the app
 * generated, and two documents pointing at the same file should share one cover rather than
 * engrave it twice.
 *
 * Null for an `elsewhere` document: a piece the ACCOUNT knows about whose file never left the
 * phone that imported it. There is nothing here to render, and asking would be a guaranteed
 * miss on every board paint.
 */
export interface CoverSource {
  /** Stable identity for the stored cover. */
  id: string;
  /** Set ⇒ MusicXML to engrave. Absent ⇒ a PDF to decode. */
  url?: string;
}

export const coverSourceFor = (doc: LibraryDoc): CoverSource | null => {
  if (doc.elsewhere) return null;
  if (doc.kind === "pdf") return doc.scan ? { id: doc.scan.id } : null;
  const url = doc.score?.musicxml_url;
  // The `xml:` prefix keeps score ids out of the scans' keyspace, which is bare content hashes.
  return url ? { id: `xml:${url}`, url } : null;
};

/**
 * The filename a cover is stored under.
 *
 * A scan's id is a hex content hash, which is already a legal filename — and is left EXACTLY as
 * it is, so covers written before scores could have any keep working. Anything else (a score's
 * `xml:https://…` identity) has to be folded down to safe characters, and folding is lossy:
 * `xml:a/b` and `xml:a-b` would land on the same file, i.e. one piece silently wearing another
 * piece's cover. The FNV-1a suffix is what makes that impossible; it is not a checksum and is
 * never verified, it just carries the distinctions the fold threw away.
 */
export const coverFileKey = (id: string): string => {
  const safe = id.replace(/[^a-zA-Z0-9]+/g, "_");
  if (safe === id) return safe;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return `${safe}-${(h >>> 0).toString(16).padStart(8, "0")}`;
};

/**
 * The pixel size to draw a `srcW × srcH` page at so its long edge is `max`.
 *
 * Never ENLARGES: a page that is already smaller than the target is stored as it is. Blowing a
 * small source up to 320px would spend real bytes on invented detail, and the tile scales it to
 * fit either way.
 */
export const coverBox = (
  srcW: number,
  srcH: number,
  max: number = COVER_MAX_PX,
): { w: number; h: number } => {
  if (!(srcW > 0) || !(srcH > 0)) return { w: max, h: max };
  const scale = Math.min(1, max / Math.max(srcW, srcH));
  return {
    w: Math.max(1, Math.round(srcW * scale)),
    h: Math.max(1, Math.round(srcH * scale)),
  };
};

// --- durable storage, two tiers ---------------------------------------------

/**
 * Storage follows `pageStore` exactly, for the same reasons: Capacitor Filesystem on a device,
 * Cache Storage in a browser, and `LibraryNoCloud` as the directory — a cover is REGENERATED
 * pixels, so it must not inflate the player's iCloud backup, and it must not be purgeable
 * either, because "the board fills in instantly tomorrow" is the entire promise.
 */
const FS_FOLDER = "tentacle-covers";
const CACHE = "tentacle-covers-v1";
const COVER_DIR = Directory.LibraryNoCloud;
const native = Capacitor.isNativePlatform();

/** Path for one cover — see `coverFileKey` for why the name is not simply the id. */
const fileFor = (id: string): string => `${FS_FOLDER}/${coverFileKey(id)}.jpg`;

async function bucket(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

async function readStored(id: string): Promise<Blob | null> {
  if (native) {
    try {
      const r = await Filesystem.readFile({ path: fileFor(id), directory: COVER_DIR });
      if (typeof r.data !== "string") return null;
      // The MIME type matters: `<img>` goes by the blob's type, and a typeless blob renders
      // as a broken image rather than a page.
      return new Blob([bytesFromBase64(r.data)], { type: "image/jpeg" });
    } catch {
      return null;
    }
  }
  const store = await bucket();
  if (!store) return null;
  try {
    const r = await store.match(fileFor(id));
    return r ? await r.blob() : null;
  } catch {
    return null;
  }
}

async function writeStored(id: string, blob: Blob): Promise<void> {
  if (native) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await Filesystem.writeFile({
        path: fileFor(id),
        data: base64FromBytes(bytes), // no `encoding` → Capacitor writes the base64 as raw bytes
        directory: COVER_DIR,
        recursive: true,
      });
    } catch {
      /* a cover that cannot be stored is re-rendered next session; never a failure */
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    await store.put(fileFor(id), new Response(blob, { headers: { "Content-Type": "image/jpeg" } }));
  } catch {
    /* best effort — see above */
  }
}

/** Forget a document's cover. Called when its scan is deleted, so the pixels of a piece nobody
 *  can open any more do not sit on disk for ever. */
export async function dropCover(id: string): Promise<void> {
  memory.delete(id);
  failed.delete(id);
  if (native) {
    try {
      await Filesystem.deleteFile({ path: fileFor(id), directory: COVER_DIR });
    } catch {
      /* already gone — which is the state we wanted */
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    await store.delete(fileFor(id));
  } catch {
    /* best effort */
  }
}

// --- generation --------------------------------------------------------------

/**
 * Covers resolved this session, so scrolling the board back and forth is not a file read per
 * tile per pass. Blobs, not object URLs: a URL has a lifetime and an owner, and the owner here
 * is the tile that mounts it (see `PageCover`) — a module-level cache of URLs would be
 * revoking pictures out from under visible tiles, which is the classic version of this bug.
 *
 * Unbounded on purpose, and safe because the entries are small (~20KB) and there is one per
 * document the player has SEEN on the board this session — the same order of magnitude as the
 * doc list itself, which is already in memory.
 */
const memory = new Map<string, Blob>();

/** In-flight jobs, so two tiles asking for the same cover produce one render. */
const inFlight = new Map<string, Promise<Blob | null>>();

/**
 * Documents whose cover could not be produced.
 *
 * Remembered for the session so a corrupt or password-protected PDF is attempted ONCE rather
 * than re-entering the queue on every board paint, where it would spend the single job slot
 * failing while the documents behind it wait. Not persisted: the next launch tries again,
 * because "it failed while the device was out of memory" is a thing that stops being true.
 */
const failed = new Set<string>();

/** Waiting jobs. A plain array with a single runner is the whole scheduler — see
 *  COVER_CONCURRENCY for why the interesting number is one. */
const queue: (() => Promise<void>)[] = [];
let running = 0;

function pump(): void {
  while (running < COVER_CONCURRENCY && queue.length) {
    const job = queue.shift();
    if (!job) return;
    running += 1;
    void job().finally(() => {
      running -= 1;
      pump();
    });
  }
}

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(async () => {
      // Settling the caller's promise is the runner's job, so a throw has to be caught HERE: an
      // uncaught one would leave `loadCover` awaiting a promise nobody will ever settle, and its
      // `inFlight` entry would answer every later request for that cover with the same hang.
      try {
        resolve(await job());
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    pump();
  });
}

/**
 * This document's cover, from wherever it can be had most cheaply — or null when it has none.
 *
 * The three tiers are, in order: this session's memory, durable storage, and a render. Only the
 * last one is queued, so a board of already-covered documents paints without ever touching the
 * scheduler.
 */
export async function loadCover(src: CoverSource): Promise<Blob | null> {
  const { id } = src;
  const held = memory.get(id);
  if (held) return held;
  if (failed.has(id)) return null;
  const pending = inFlight.get(id);
  if (pending) return pending;

  const job = (async (): Promise<Blob | null> => {
    try {
      const stored = await readStored(id);
      if (stored) {
        memory.set(id, stored);
        return stored;
      }
      const made = await enqueue(() => renderCover(src));
      if (!made) {
        failed.add(id);
        return null;
      }
      memory.set(id, made);
      void writeStored(id, made);
      return made;
    } catch {
      failed.add(id);
      return null;
    } finally {
      inFlight.delete(id);
    }
  })();
  inFlight.set(id, job);
  return job;
}

/**
 * Draw page 1 of a document small enough to be a cover.
 *
 * A SCORE is engraved by OSMD — a separate, heavier path that lives in its own module so this
 * one stays about pixels (and so the engraver is only ever reached through `await import()`).
 *
 * A SCAN prefers the reader's cached full-resolution page over the PDF (see the file header,
 * rule 2), and only reaches for pdf.js — dynamically, so an already-covered library never loads
 * it — when nobody has opened this document yet.
 */
async function renderCover(src: CoverSource): Promise<Blob | null> {
  if (src.url) {
    const { renderScoreCover } = await import("./scoreCover.ts");
    return renderScoreCover(src.url);
  }
  const cached = await cachedFirstPage(src.id).catch(() => null);
  if (cached) {
    const shrunk = await shrinkToCover(cached);
    if (shrunk) return shrunk;
    // A cached page that will not decode is a poisoned cache entry, not a reason to give up on
    // the cover — fall through and render it from the PDF instead.
  }
  return renderFromPdf(src.id);
}

/**
 * Decode a full-resolution page JPEG straight down to cover size.
 *
 * `createImageBitmap`'s resize options downscale IN the decoder, so the full ~35MB page bitmap
 * never exists — the same trick, for the same reason, as the filmstrip's `decodeRasterThumb`.
 * Where the engine refuses the options the plain decode is used and the canvas draw shrinks it;
 * slower, and bounded to one page at a time by the queue.
 */
async function shrinkToCover(blob: Blob): Promise<Blob | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    const probe = await createImageBitmap(blob);
    const box = coverBox(probe.width, probe.height);
    if (probe.width <= box.w) {
      bitmap = probe;
    } else {
      try {
        bitmap = await createImageBitmap(blob, {
          resizeWidth: box.w,
          resizeHeight: box.h,
          resizeQuality: "medium",
        });
        probe.close();
      } catch {
        bitmap = probe;
      }
    }
    return await encode(bitmap, box.w, box.h);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** Rasterise page 1 out of the stored PDF at cover size. The expensive path, taken once per
 *  document that has never been opened in the reader. */
async function renderFromPdf(id: string): Promise<Blob | null> {
  let doc: Awaited<ReturnType<typeof import("./pdfjs.ts").loadPdf>> | null = null;
  try {
    // Deferred to here so the module — and the worker it starts — exist only for a board that
    // actually has an uncovered document on it (see the file header). `useImports` comes the
    // same way because the static edge would be a cycle: it imports this file to drop a
    // deleted scan's cover.
    const [{ loadPdf }, { useImports }] = await Promise.all([
      import("./pdfjs.ts"),
      import("../state/useImports.ts"),
    ]);
    // Ask the size BEFORE the read — the read is the expensive half (see COVER_PDF_MAX_BYTES).
    if (!worthOpening(useImports.getState().list.find((d) => d.id === id)?.byteSize)) return null;
    const bytes = await useImports.getState().readBytes(id);
    if (!bytes) return null;
    doc = await loadPdf(bytes);
    const page = await doc.getPage(1);
    try {
      const base = page.getViewport({ scale: 1 });
      const box = coverBox(base.width, base.height);
      const viewport = page.getViewport({ scale: box.w / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      // Scans are bilevel and pdf.js leaves the page's own background transparent, which
      // encodes to BLACK in a JPEG. Paint the paper first.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const blob = await toBlob(canvas);
      discard(canvas);
      return blob;
    } finally {
      // The page's decoded images are tens of megabytes and this is the last thing that
      // wanted them; waiting for GC is waiting past the point iOS kills the tab.
      try {
        page.cleanup();
      } catch {
        /* best effort */
      }
    }
  } catch {
    return null;
  } finally {
    // Through the loading task, which is what owns the worker — the same teardown `PdfReader`
    // does. A cover's document is used once and must not outlive the job: every one of these
    // is a live pdf.js worker holding the file it parsed.
    try {
      await doc?.loadingTask.destroy();
    } catch {
      /* best effort — the worker goes with the document either way */
    }
  }
}

/** Draw a decoded bitmap into a `w × h` canvas and encode it as the stored JPEG. */
async function encode(bitmap: ImageBitmap, w: number, h: number): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  const blob = await toBlob(canvas);
  discard(canvas);
  return blob;
}

const toBlob = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", COVER_QUALITY));

/** Zero a canvas before dropping it: iOS reclaims canvas backing store later than the jetsam
 *  killer runs, so releasing the reference is not the same as releasing the pixels. */
function discard(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    /* best effort */
  }
}

// --- visibility ---------------------------------------------------------------

/**
 * Run `onVisible` once the element is near the viewport, and hand back a canceller.
 *
 * ONE shared observer for every tile on the board, not one per tile: the grid is not
 * virtualised, so a big library mounts every tile at once and a hundred observers is a hundred
 * subscriptions to maintain against a list that re-renders on every drag frame.
 *
 * The point is the ORDER, not the saving. Covers are generated one at a time; without this the
 * queue fills in DOM order and the player watches the tiles they are looking at fill in last —
 * the same failure the filmstrip's nearest-first ordering exists to avoid.
 *
 * `rootMargin` starts the work a screenful early, so a slow scroll meets covers that are
 * already there. Where there is no IntersectionObserver (jsdom-less tests, ancient engines) the
 * callback simply runs now: the queue still bounds the work.
 */
export function whenVisible(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return () => {};
  }
  watchers.set(el, onVisible);
  observer().observe(el);
  return () => {
    watchers.delete(el);
    try {
      observer().unobserve(el);
    } catch {
      /* the observer outlives individual tiles; a failed unobserve is not worth throwing over */
    }
  };
}

const watchers = new WeakMap<Element, () => void>();
let sharedObserver: IntersectionObserver | null = null;

function observer(): IntersectionObserver {
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = watchers.get(entry.target);
          watchers.delete(entry.target);
          obs.unobserve(entry.target);
          cb?.();
        }
      },
      { rootMargin: "100% 0px" },
    );
  }
  return sharedObserver;
}
