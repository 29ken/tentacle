/** Deterministic "edition cover" identity for a piece or collection. The catalog
 *  has no album artwork, so covers are generated: a deep classical-edition plate
 *  tone picked by hashing the piece identity (stable across sessions), with the
 *  composer's surname as the plate name. */

/** Number of `.cover-tone-N` classes defined in styles.css. */
export const COVER_TONES = 8;

/** Stable tone index for a piece identity (djb2 over the seed). */
export function coverTone(seed: string): number {
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) | 0;
  return Math.abs(h) % COVER_TONES;
}

/** The composer's surname — the big name on the cover plate. Handles "Nicolò
 *  Paganini", "Bach, Johann Sebastian", and single names. */
export function composerSurname(composer?: string | null): string | null {
  if (!composer) return null;
  const c = composer.trim();
  if (!c) return null;
  const comma = c.indexOf(",");
  if (comma > 0) return c.slice(0, comma).trim();
  const words = c.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return words.length ? words[words.length - 1] : null;
}
