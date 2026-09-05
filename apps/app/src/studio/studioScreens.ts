/**
 * Two questions the app shell asks on every render, about the screen on show:
 * is the player *browsing* for something to practise (clock stops), and should
 * the studio's loudness monitor be listening (clock can start itself again)?
 *
 * They live here, out of `App`, because the answer turns on something `App`'s
 * own routing cannot see. A full-screen reader — a scan in `PdfReader`, an
 * engraved score in `FullscreenScore`, an IMSLP page — is not a route: it is
 * portalled over everything from component state three levels down, so `tab` and
 * the push stack still say "Library" while sheet music fills the screen.
 *
 * Reading both answers off routing alone is what stopped the practice clock on
 * the one screen people practise from most. Opening a piece from the studio's
 * "Play a piece" left `browsing` true for as long as the sheet was up, so the
 * clock stayed stopped — and the browse bar that would have said so was hidden
 * under the reader. The only escape was the score reader's "Play along", which
 * pushes a screen and so made the routing recompute; that made a single stop
 * look like a MusicXML-versus-PDF difference (only the score reader has that
 * button) when both formats were stopped the same way. Reached from the Library
 * tab instead of the studio, the same sheet took the other half of the same
 * bug: nothing was browsing, but no mic was open either, so the idle detector
 * paused the clock a minute in however hard the player was playing.
 *
 * So a reader answers both questions itself: finding the piece is over (you are
 * looking at it), and this is a screen to listen on.
 */
export interface StudioScreen {
  /** A practice session is open (of any origin). */
  studioActive: boolean;
  /** A full-screen reader is covering the app (see state/useFullscreenReader). */
  readerOpen: boolean;
}

/**
 * Is the session parked on a screen for *choosing* what to play — the studio's
 * trip to the Library, or a browse push like today's practice set?
 *
 * `onBrowseScreen` is the routing half of the answer; a reader overrides it.
 */
export function studioIsBrowsing(s: StudioScreen & { onBrowseScreen: boolean }): boolean {
  return s.studioActive && !s.readerOpen && s.onBrowseScreen;
}

/**
 * Should the passive loudness monitor hold the mic here?
 *
 * `onMicFreeScreen` is the routing half — the studio lobby, the browse screens,
 * the metronome. Sheet music joins them from wherever it was opened. Whether
 * some *tool* is already holding the mic is not decided here: the monitor stands
 * itself down for that (see `useStudioPlayingMonitor` and `audio/micOwners`),
 * because it is a fact about the mic rather than about the screen.
 */
export function studioShouldListen(s: StudioScreen & { onMicFreeScreen: boolean }): boolean {
  return s.studioActive && (s.readerOpen || s.onMicFreeScreen);
}
