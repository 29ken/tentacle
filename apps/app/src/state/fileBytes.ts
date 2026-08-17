/**
 * Read a file the device already holds as raw bytes, WITHOUT the base64 round-trip.
 *
 * Capacitor's Filesystem hands a file to JS as base64, which is how every binary in this app
 * used to arrive. On a 200 kB part that is invisible. On a 40 MB IMSLP scan it is the wall:
 *
 *   40 MB file → 53 MB base64 String (native) → the bridge's JSON → a 53 MB JS string →
 *   `atob` → a 40 MB binary string → a 40-million-iteration per-byte loop → a 40 MB array.
 *
 * Four full copies and a loop long enough to freeze the main thread, before anything has
 * looked at the PDF. The web content process is routinely memory-killed part-way, which from
 * the outside is simply "the app died".
 *
 * `convertFileSrc` + `fetch` is the same read with none of that: Capacitor already serves any
 * readable path over its own scheme (`/_capacitor_file_`, see WebViewAssetHandler), so the
 * bytes cross as a binary response and land as ONE ArrayBuffer. No JS string, no loop.
 *
 * The base64 route is kept only as a fallback for a shell whose scheme handler refuses the
 * path — the correctness of a small import should not depend on a fast path being available.
 */
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { bytesFromBase64 } from "./base64.ts";

/** Absolute file:// URI for a path, resolving a Capacitor `Directory` when one is given.
 *  `convertFileSrc` needs a real filesystem path — a directory-relative one means nothing
 *  to it. */
async function absoluteUri(path: string, directory?: Directory): Promise<string> {
  if (!directory) return path;
  return (await Filesystem.getUri({ path, directory })).uri;
}

/**
 * Bytes of a file on the device, or null if it can't be read.
 *
 * `path` is either an absolute `file://` URL (a share's Inbox file, a native download) or a
 * path relative to `directory`. The explicit `<ArrayBuffer>` matters: a bare `Uint8Array`
 * widens to `ArrayBufferLike`, which is not a valid `BlobPart` and so can't be handed to
 * `new File([...])` by the callers that build one.
 */
export async function readFileBytes(
  path: string,
  directory?: Directory,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await fetch(Capacitor.convertFileSrc(await absoluteUri(path, directory)));
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {
      /* fall through to the base64 read below */
    }
  }
  try {
    const r = await Filesystem.readFile(directory ? { path, directory } : { path });
    return typeof r.data === "string" ? bytesFromBase64(r.data) : null;
  } catch {
    return null;
  }
}

/** Best-effort delete of a file we were handed (a download, a shared file) once it has been
 *  imported. Failing to clean up is never worth failing the import over. */
export async function deleteFileAt(path: string, directory?: Directory): Promise<void> {
  try {
    await Filesystem.deleteFile(directory ? { path, directory } : { path });
  } catch {
    /* already gone, or somewhere we can't write — the system reclaims tmp either way */
  }
}
