import { useEffect, useRef, useState } from "react";
import { loadCover, whenVisible } from "./covers.ts";

/**
 * A document's own first page, laid over its tile on the library board.
 *
 * Deliberately an OVERLAY rather than a replacement: the paper face, its staff lines and its
 * glyph are rendered underneath and stay exactly as they were. So a document whose cover has
 * not arrived — or cannot be made at all, which is every score and every scan whose file lives
 * on another device — looks like it always did, and one whose cover lands simply gains a
 * picture. There is no layout shift and no empty box to design around.
 *
 * The object URL is owned HERE, by the tile that mounts it, and revoked on unmount. Object URLs
 * keep their Blob alive until revoked, so a module-level cache of them would either leak every
 * cover the player has ever scrolled past or revoke pictures out from under visible tiles.
 * `covers.ts` caches the BLOB instead, which has no lifetime to get wrong; minting a URL for it
 * is free.
 *
 * Work starts when the tile comes near the viewport, not when it mounts — the board is not
 * virtualised, so on a big library "mounts" means all of it at once. See `whenVisible`.
 */
export function PageCover({ id }: { id: string }) {
  const host = useRef<HTMLSpanElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  // Only fade in once the decoder has actually painted it; a `src` that is still decoding
  // would otherwise fade a blank rectangle over the face and back.
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let alive = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setShown(false);
    const cancel = whenVisible(el, () => {
      void loadCover(id).then((blob) => {
        if (!alive || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      });
    });
    return () => {
      alive = false;
      cancel();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);

  return (
    <span
      ref={host}
      className={["lib-doc-page", shown ? "is-on" : ""].filter(Boolean).join(" ")}
      aria-hidden="true"
    >
      {url && (
        // `alt=""` and aria-hidden: the tile's caption already names the piece, and a second
        // reading of the same title is noise to a screen reader.
        <img src={url} alt="" decoding="async" onLoad={() => setShown(true)} />
      )}
    </span>
  );
}
