/**
 * Base64 ⟷ raw bytes, shared by everything that stores binary through Capacitor.
 *
 * WHY ITS OWN MODULE: Capacitor's Filesystem writes and reads base64, so every durable binary
 * in the app goes through this pair — the imported PDFs (`useImports`) and the reader's cached
 * page images (`library/pageStore`). Those two also need to reach each other (deleting an
 * import must delete its page cache), and leaving the helpers in `useImports` made that a
 * circular import. They belong to neither store.
 */

/** Base64 of raw bytes, chunked so a multi-MB PDF doesn't overflow the argument
 *  stack of String.fromCharCode(...). */
export function base64FromBytes(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Raw bytes from a base64 string. */
export function bytesFromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
