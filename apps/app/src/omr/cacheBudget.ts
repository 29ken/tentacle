/**
 * Keeping the reader's module-global score caches inside a MEMORY budget, not just an entry
 * count (see `ScoreView`'s `renderCache` and `xmlCache`).
 *
 * WHY A COUNT IS NOT ENOUGH HERE. Both caches hold whole scores: one holds OSMD's serialized
 * markup for an entire multi-page engraving, the other the MusicXML it was built from. Twenty of
 * either is a number with no upper bound on it — a teacher browsing parts, or one piece opened at
 * two note sizes (the render key carries the size, so that is two entries), and the maps live at
 * module scope, so nothing an unmount does releases them. On a WKWebView that profile ends as a
 * WebContent kill, which the user experiences as the app relaunching itself mid-practice.
 *
 * The measure is CHARACTERS, not bytes: it is the only size a string will tell you cheaply, and
 * it is proportional to what the engine holds (one or two bytes per character depending on how
 * the string was built), which is all a budget needs to be.
 *
 * Pure and DOM-free so the eviction order is pinned by a test rather than by watching a device
 * run out of memory.
 */

/**
 * Evict oldest-first until `map` is inside BOTH budgets.
 *
 * Insertion order is the recency order: both callers `delete` then `set` on a hit, which moves
 * the entry to the end, so `map.keys().next()` is the least recently used. The last entry is
 * never evicted for the byte budget alone — it is the score being read right now, and dropping
 * it would cost a re-render to free memory the reader is about to allocate again anyway.
 */
export function trimToBudget<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  maxChars: number,
  charsOf: (value: V) => number,
): void {
  const dropOldest = (): V | undefined => {
    const oldest = map.keys().next();
    if (oldest.done) return undefined;
    const value = map.get(oldest.value);
    map.delete(oldest.value);
    return value;
  };

  while (map.size > maxEntries) dropOldest();

  let total = 0;
  for (const value of map.values()) total += Math.max(0, charsOf(value) || 0);
  while (total > maxChars && map.size > 1) {
    const dropped = dropOldest();
    if (dropped === undefined) return;
    total -= Math.max(0, charsOf(dropped) || 0);
  }
}

/**
 * Is this render worth keeping as the instant-reopen snapshot — did it actually draw?
 *
 * The same question `ScoreView.hasRenderedContent` asks of the live host (a sized SVG), asked
 * of the captured markup instead. It matters because the snapshot is painted on the NEXT open
 * with the spinner skipped — "the user already sees the sheet" — so a blank render cached here
 * is a blank sheet with no progress bar for the whole parse and layout next time. The write
 * used to run after every load regardless: a render into a momentarily zero-sized container
 * (the live stage taking over) drew nothing, scheduled its retry, and fell through to the cache
 * anyway; the retry then healed the screen but never refreshed the entry.
 */
export function isDrawnSnapshot(html: string, height: number): boolean {
  return height > 1 && /<svg[\s>]/i.test(html);
}
