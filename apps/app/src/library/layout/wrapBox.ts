/**
 * Did the reader's scroll container actually change size — i.e. was this a rotation?
 *
 * Both notation readers re-fit on three signals: a ResizeObserver on the wrap, `orientationchange`,
 * and `visualViewport`'s `resize`. The last two are backups for iOS, where the wrap's box updates a
 * beat after the device turns, and they earn their place. But `visualViewport` ALSO shrinks when
 * the software keyboard rises — the app relies on exactly that in `keyboardInset.ts` — and the
 * readers treated that shrink as a rotation: latch the nearest page, re-fit, and after the settle
 * SNAP the sheet to that page's top. So tapping the text tool (its composer autofocuses, the
 * keyboard follows) scrolled a half-page landscape layout to the top of the page, or to the NEXT
 * page when the player was more than half a slot down, and did it again when the keyboard went.
 *
 * The distinguishing fact is the wrap itself: a rotation changes its box, a keyboard does not (the
 * layout viewport is untouched; only the visual one shrinks). So the re-fit is allowed to run on
 * every signal — it measures the wrap and is a no-op when nothing moved — but the SNAP is gated on
 * the box having changed since the last settled fit. Pure so the gate is pinned by a test.
 */
export interface WrapBox {
  width: number;
  height: number;
}

/** Whether `next` is a different box from the last settled one. Nothing settled yet counts as a
 *  change, so the first fit after mount still snaps as it always has. */
export const wrapBoxMoved = (settled: WrapBox | null, next: WrapBox): boolean =>
  settled === null || settled.width !== next.width || settled.height !== next.height;
