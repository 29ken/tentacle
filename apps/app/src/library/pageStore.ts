/**
 * The reader's ON-DISK cache of rendered page images.
 *
 * WHY IT EXISTS: `useReaderSession` keeps every page a reader has drawn as a JPEG in memory, so
 * paging back is instant and a tab-bounce remount is never blank. But that map lives in the
 * JavaScript heap, and the heap does not survive the app going away — a swipe out of the app
 * switcher, or WebKit discarding the web content process under memory pressure, and every page
 * has to be decoded from the PDF again. Reopening a scan you read yesterday started from a blank
 * page and worked forward, one multi-hundred-millisecond pdf.js decode at a time.
 *
 * So the same pixels are written through to durable storage, keyed by the import's content hash
 * and the layout they were drawn at. Reopening reads them straight back: the pages appear as
 * fast as the device can read a ~300KB JPEG, and pdf.js is only ever asked for a page nobody has
 * rendered yet. That, plus the whole-document prerender that fills this store in the background
 * (see `PdfReader`'s prerender pass), is what makes the second visit to a score instant.
 *
 * STORAGE follows `useImports`: Capacitor Filesystem on a device (durable, unmetered, never
 * evicted under storage pressure — which a cache the reader trusts to still be there tomorrow
 * needs), Cache Storage in a browser. It differs in one deliberate place, the directory — see
 * `PAGE_DIR`. Everything here is BEST EFFORT: a failed read or write costs one re-render and
 * nothing else, so every path swallows its errors rather than surfacing them into the reader.
 *
 * The eviction arithmetic — which layouts are stale, what to drop when the cache outgrows its
 * budget — is pure and lives in `pageStoreIndex.ts` under test.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { base64FromBytes, bytesFromBase64 } from "../state/base64.ts";
import {
  forgetRows,
  overBudget,
  reconcileIndex,
  recordPage,
  safeSeg,
  staleLayouts,
  touchLayout,
  type DiskLayout,
  type PageIndex,
  type PageIndexRow,
} from "./pageStoreIndex.ts";

const FS_FOLDER = "tentacle-pages";
const CACHE = "tentacle-pages-v1";
/**
 * WHERE THESE FILES LIVE, and why it is not where the imports live.
 *
 * `useImports` pins the PDFs themselves in `Directory.Data`, which Capacitor maps to Documents
 * on iOS — right for those, because an imported score is the player's own data and losing it in
 * a restore would lose the score. These page images are the opposite: hundreds of megabytes of
 * pixels REGENERATED from those same PDFs. Backing them up to iCloud would inflate the user's
 * backup by the size of every score they have ever opened, to restore something the app can
 * rebuild in a minute — which is also what Apple's storage guidelines say not to do.
 *
 * `LibraryNoCloud` is the honest home: excluded from backup, invisible to the user, and — the
 * reason it beats `Directory.Cache` — NOT purgeable by the system, so the promise this cache
 * makes ("open it tomorrow and it is instant") still holds tomorrow.
 */
const PAGE_DIR = Directory.LibraryNoCloud;
/** Where the index lives. Tiny (one row per document/layout), so localStorage is the right
 *  home — it is read once per open and rewritten as pages land. */
const INDEX_KEY = "tentacle.pagecache.index";
const native = Capacitor.isNativePlatform();

/**
 * A layout signature contains `:` and `x` (`1024x1298:v:2`), and a document id is a hex hash.
 * Only the signature needs taming: `:` is legal in an APFS filename but travels badly through
 * path handling on the way to the native layer, so it is folded to `_` (`safeSeg`, kept in
 * pageStoreIndex so the reconcile arithmetic shares it). The mapping only has to be
 * consistent, not reversible — nothing ever parses a layout back out of a path.
 */
const dirFor = (docId: string, layoutKey: string): string =>
  `${FS_FOLDER}/${safeSeg(docId)}/${safeSeg(layoutKey)}`;
const fileFor = (docId: string, layoutKey: string, n: number): string =>
  `${dirFor(docId, layoutKey)}/${n}.jpg`;

// --- the index ---------------------------------------------------------------

function loadIndex(): PageIndexRow[] {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Trust nothing from storage: a half-written or hand-edited row must not poison eviction
    // arithmetic that decides what to delete.
    return parsed.flatMap((r): PageIndexRow[] => {
      if (!r || typeof r !== "object") return [];
      const row = r as Partial<PageIndexRow>;
      if (typeof row.docId !== "string" || typeof row.layoutKey !== "string") return [];
      return [
        {
          docId: row.docId,
          layoutKey: row.layoutKey,
          bytes: Number.isFinite(row.bytes) ? Number(row.bytes) : 0,
          pages: Number.isFinite(row.pages) ? Number(row.pages) : 0,
          lastUsed: Number.isFinite(row.lastUsed) ? Number(row.lastUsed) : 0,
        },
      ];
    });
  } catch {
    return [];
  }
}

function saveIndex(index: PageIndex): void {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {
    /* out of quota for a bookkeeping row — the pixels are still on disk, and the next open
       rebuilds what it can. Not worth failing a page write over. */
  }
}

// --- raw storage, two tiers --------------------------------------------------

async function bucket(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Cache-Storage key for a page. Same shape as the filesystem path so the two tiers stay
 *  readable side by side. */
const webKey = (docId: string, layoutKey: string, n: number): string =>
  `${fileFor(docId, layoutKey, n)}`;

async function putBlob(docId: string, layoutKey: string, n: number, blob: Blob): Promise<boolean> {
  if (native) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await Filesystem.writeFile({
        path: fileFor(docId, layoutKey, n),
        data: base64FromBytes(bytes), // no `encoding` → Capacitor writes the base64 as raw bytes
        directory: PAGE_DIR,
        recursive: true,
      });
      return true;
    } catch {
      return false;
    }
  }
  const store = await bucket();
  if (!store) return false;
  try {
    await store.put(
      webKey(docId, layoutKey, n),
      new Response(blob, { headers: { "Content-Type": "image/jpeg" } }),
    );
    return true;
  } catch {
    return false;
  }
}

async function getBlob(docId: string, layoutKey: string, n: number): Promise<Blob | null> {
  if (native) {
    try {
      const r = await Filesystem.readFile({
        path: fileFor(docId, layoutKey, n),
        directory: PAGE_DIR,
      });
      if (typeof r.data !== "string") return null;
      const bytes = bytesFromBase64(r.data);
      // The type matters: `createImageBitmap` and `<img>` both go by the blob's MIME type, and
      // a typeless blob decodes as nothing.
      return new Blob([bytes], { type: "image/jpeg" });
    } catch {
      return null;
    }
  }
  const store = await bucket();
  if (!store) return null;
  try {
    const r = await store.match(webKey(docId, layoutKey, n));
    return r ? await r.blob() : null;
  } catch {
    return null;
  }
}

/** The pages stored for one (document, layout) pair. Empty when nothing is cached — including
 *  when the directory has never existed, which is the ordinary first-open case. */
async function listStored(docId: string, layoutKey: string): Promise<Set<number>> {
  const out = new Set<number>();
  if (native) {
    try {
      const res = await Filesystem.readdir({
        path: dirFor(docId, layoutKey),
        directory: PAGE_DIR,
      });
      for (const f of res.files) {
        const m = /^(\d+)\.jpg$/.exec(f.name);
        if (m) out.add(Number(m[1]));
      }
    } catch {
      /* never written for this layout */
    }
    return out;
  }
  const store = await bucket();
  if (!store) return out;
  try {
    const prefix = `${dirFor(docId, layoutKey)}/`;
    for (const req of await store.keys()) {
      // Cache Storage resolves the relative keys we `put` against the document base, so match
      // on the tail rather than on equality.
      const m = /\/(\d+)\.jpg$/.exec(req.url);
      if (m && req.url.includes(prefix)) out.add(Number(m[1]));
    }
  } catch {
    /* no cache bucket — nothing stored */
  }
  return out;
}

/** Delete every page of one (document, layout) pair. */
async function removeLayout(docId: string, layoutKey: string): Promise<void> {
  if (native) {
    try {
      await Filesystem.rmdir({
        path: dirFor(docId, layoutKey),
        directory: PAGE_DIR,
        recursive: true,
      });
    } catch {
      /* already gone */
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    const prefix = `${dirFor(docId, layoutKey)}/`;
    for (const req of await store.keys()) {
      if (req.url.includes(prefix)) await store.delete(req);
    }
  } catch {
    /* best effort */
  }
}

// --- the API the reader uses -------------------------------------------------

/**
 * Walk the cache's real directories and sum the page files inside each — the ground truth
 * `reconcileIndex` corrects the localStorage index against. Null means "could not look"
 * (web tier, where Cache Storage has no cheap size listing): reconciling is skipped rather
 * than guessed. A missing root is a real answer — the cache holds nothing.
 */
async function diskLayouts(): Promise<DiskLayout[] | null> {
  if (!native) return null;
  let docs;
  try {
    docs = (await Filesystem.readdir({ path: FS_FOLDER, directory: PAGE_DIR })).files;
  } catch {
    return []; // never written — nothing on disk
  }
  const out: DiskLayout[] = [];
  for (const doc of docs) {
    if (doc.type !== "directory") continue;
    let layouts;
    try {
      layouts = (await Filesystem.readdir({ path: `${FS_FOLDER}/${doc.name}`, directory: PAGE_DIR }))
        .files;
    } catch {
      continue; // raced by a delete — the next reconcile sees the truth
    }
    for (const lay of layouts) {
      if (lay.type !== "directory") continue;
      try {
        const files = (
          await Filesystem.readdir({
            path: `${FS_FOLDER}/${doc.name}/${lay.name}`,
            directory: PAGE_DIR,
          })
        ).files;
        let bytes = 0;
        let pages = 0;
        let mtime = 0;
        for (const f of files) {
          if (!/^\d+\.jpg$/.test(f.name)) continue;
          bytes += f.size ?? 0;
          pages += 1;
          mtime = Math.max(mtime, f.mtime ?? 0);
        }
        out.push({ docDir: doc.name, layoutDir: lay.name, bytes, pages, mtime });
      } catch {
        /* raced by a delete */
      }
    }
  }
  return out;
}

/** Set once the on-disk walk has corrected the index this session. One walk is enough: from
 *  there the in-session arithmetic tracks every write, and the next session walks again. */
let diskReconciled = false;

/**
 * Retire what opening this pair makes stale: the document's older layouts, and — if the cache
 * has outgrown its budget — the least-recently-opened documents.
 *
 * Deliberately NOT awaited by `openLayout`. The reader is blocked on the page list, and a
 * recursive delete of a few hundred JPEGs is the one slow thing here; making the first paint
 * wait on housekeeping would trade the very latency this cache exists to remove. Nothing else
 * depends on it having finished: the prerender pass that refills the cache runs seconds later,
 * and the pair being opened is protected from eviction.
 */
async function prune(docId: string, layoutKey: string): Promise<void> {
  if (!diskReconciled) {
    diskReconciled = true;
    const disk = await diskLayouts();
    // Persisted straight away rather than carried to the end of this function: the walk is
    // the slow half, and everything below re-reads the index it corrected.
    if (disk) saveIndex(reconcileIndex(loadIndex(), disk));
  }
  const now = Date.now();
  let index: PageIndexRow[] = touchLayout(loadIndex(), docId, layoutKey, now);
  const drop = [
    ...staleLayouts(index, docId, layoutKey),
    ...overBudget(index, undefined, { docId, layoutKey }),
  ];
  // Dedupe: a row can be both a stale layout of this document and over budget.
  const seen = new Set<string>();
  for (const row of drop) {
    const key = `${row.docId} ${row.layoutKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await removeLayout(row.docId, row.layoutKey);
  }
  // RE-READ, never save the snapshot taken above. Each `removeLayout` is a recursive delete
  // of a few hundred JPEGs, and the prerender pass is recording pages through `writePage`
  // the whole time — so writing back the copy this function started from erases their bytes
  // from the budget. That loss is silent and cumulative: the cache keeps being measured
  // against a total that only ever undercounts, which is how it outgrows a cap it is still
  // checking. All this pass owns is the visit it recorded and the rows it just deleted.
  index = touchLayout(loadIndex(), docId, layoutKey, now);
  if (drop.length) index = forgetRows(index, drop);
  saveIndex(index);
}

/**
 * Open a (document, layout) pair: report which of its pages are already cached, and record the
 * visit (plus any eviction it triggers) in the background.
 *
 * The returned set is what the reader hangs its whole first paint on — every page in it is a
 * disk read rather than a pdf.js decode — so this waits for the directory listing and nothing
 * else.
 */
export async function openLayout(docId: string, layoutKey: string): Promise<Set<number>> {
  const stored = await listStored(docId, layoutKey);
  void prune(docId, layoutKey).catch(() => {
    /* housekeeping is best effort — a failed prune costs disk, never correctness */
  });
  return stored;
}

/** Read one cached page. Null when it was never written, or the read failed. */
export const readPage = (docId: string, layoutKey: string, n: number): Promise<Blob | null> =>
  getBlob(docId, layoutKey, n);

/**
 * Write one page's pixels. Returns whether they are safely stored — the caller uses that to
 * decide whether the page counts as cached, so a full disk degrades to "renders every time"
 * rather than to a phantom cache entry that reads back as nothing.
 */
export async function writePage(
  docId: string,
  layoutKey: string,
  n: number,
  blob: Blob,
): Promise<boolean> {
  const ok = await putBlob(docId, layoutKey, n, blob);
  if (!ok) return false;
  saveIndex(recordPage(loadIndex(), docId, layoutKey, blob.size, Date.now()));
  return true;
}

/**
 * Delete ONE stored page.
 *
 * For the copy that reads back as nothing: a file the index believes in but the device cannot
 * produce, or one that produces bytes no decoder will accept. Left alone, either survives every
 * session — the directory listing keeps reporting the page as cached, the reader keeps
 * preferring it over the PDF, and the page is blank for ever. Removing it costs one re-render
 * and puts the page back on the honest path.
 *
 * The index row is deliberately NOT adjusted: its byte/page counts are documented as
 * approximate (see `PageIndexRow`), and the re-render that follows writes the page again.
 */
export async function dropPage(docId: string, layoutKey: string, n: number): Promise<void> {
  if (native) {
    try {
      await Filesystem.deleteFile({ path: fileFor(docId, layoutKey, n), directory: PAGE_DIR });
    } catch {
      /* already gone — which is the state we wanted */
    }
    return;
  }
  const store = await bucket();
  if (!store) return;
  try {
    await store.delete(webKey(docId, layoutKey, n));
  } catch {
    /* best effort */
  }
}

/** Drop every cached page of a document, at every layout — for a score being deleted. */
export async function dropDocPages(docId: string): Promise<void> {
  const index = loadIndex();
  const rows = index.filter((r) => r.docId === docId);
  for (const row of rows) await removeLayout(row.docId, row.layoutKey);
  if (native) {
    // Take the document's folder itself, not just the layouts the index knew about — an index
    // lost to a cleared localStorage would otherwise strand the pixels for ever.
    try {
      await Filesystem.rmdir({
        path: `${FS_FOLDER}/${safeSeg(docId)}`,
        directory: PAGE_DIR,
        recursive: true,
      });
    } catch {
      /* already gone */
    }
  }
  // Re-read for the same reason `prune` does: the deletes above are slow, and the snapshot
  // taken before them no longer knows about pages written since.
  saveIndex(forgetRows(loadIndex(), rows));
}

/**
 * The most recently used cached image of a document's FIRST page, at whatever layout it was
 * last read at — or null when nobody has opened it yet.
 *
 * For the library board's covers (see `covers.ts`), which want a picture of page 1 and do not
 * care what width it was drawn at. Every score the player has actually opened already has one
 * of these on disk, so the cover costs a file read and a downscale instead of loading a
 * hundred-megabyte PDF into memory and starting pdf.js — which is the difference between a
 * board that fills in quietly and one that can jetsam the tab while it does.
 *
 * Most-recently-used first because that layout is the one the reader is warmest on: its page 1
 * is the likeliest to actually be there, and the fewest reads that miss is the whole point.
 */
export async function cachedFirstPage(docId: string): Promise<Blob | null> {
  const rows = loadIndex()
    .filter((r) => r.docId === docId && r.pages > 0)
    .sort((a, b) => b.lastUsed - a.lastUsed);
  for (const row of rows) {
    const blob = await getBlob(docId, row.layoutKey, 1);
    if (blob) return blob;
  }
  return null;
}
