import { PointF2D } from "opensheetmusicdisplay";
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

/**
 * OSMD hit-testing geometry, kept in its own module so it can value-import
 * `PointF2D` from opensheetmusicdisplay WITHOUT dragging the ~1 MB notation bundle
 * into anything eager: only the lazy score components (ScoreView, AnnotatedScore)
 * import this. (osmdView.ts can't hold it — App.tsx imports that eagerly for
 * prefetch, and annotate.ts can't — its unit test would then have to load OSMD.)
 */

/**
 * The absolute beat (quarter notes from the top) of the note nearest a tap/click
 * point on the rendered sheet, or null if none is close enough. Shared by
 * ScoreView (tap-to-seek) and AnnotatedScore (tap-a-note-for-its-stats) so the two
 * read the exact same geometry. OSMD's GetNearestNote works in "units" (10 px ×
 * the current zoom).
 */
/**
 * Nearest note on ONE page, by page-local graphical position. OSMD's own GetNearestNote
 * scans every MusicPage — and each page's coordinates restart at its own origin — so on a
 * multi-page layout (only the full-screen reader sets a real pageFormat) a tap on page 3
 * matches page 1's note at the same spot. Returns null if the shape isn't what we expect,
 * so the caller can fall back.
 */
function nearestNoteOnPage(page: any, pos: PointF2D): any | null {
  let best: any = null;
  let bestD = Infinity;
  for (const system of page?.MusicSystems ?? []) {
    for (const staffLine of system?.StaffLines ?? []) {
      for (const measure of staffLine?.Measures ?? []) {
        for (const entry of measure?.staffEntries ?? []) {
          for (const gve of entry?.graphicalVoiceEntries ?? []) {
            for (const note of gve?.notes ?? []) {
              const p = note?.PositionAndShape?.AbsolutePosition;
              if (!p) continue;
              const d = Math.hypot(p.x - pos.x, p.y - pos.y);
              if (d < bestD) {
                bestD = d;
                best = note;
              }
            }
          }
        }
      }
    }
  }
  return best;
}

export function beatAtPoint(
  osmd: OpenSheetMusicDisplay,
  host: HTMLElement,
  clientX: number,
  clientY: number,
  /** Restrict the search to this page (0-based). Required for a correct multi-page hit. */
  pageIdx?: number,
): number | null {
  try {
    const rect = host.getBoundingClientRect();
    const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
    const pos = new PointF2D((clientX - rect.left) / unit, (clientY - rect.top) / unit);
    const gs = (osmd as any).GraphicSheet ?? (osmd as any).graphic;
    const pages = gs?.MusicPages;
    if (pageIdx != null && Array.isArray(pages) && pages.length > 1 && pages[pageIdx]) {
      const note = nearestNoteOnPage(pages[pageIdx], pos);
      const pts = note?.sourceNote?.getAbsoluteTimestamp?.();
      // Deliberately no fall-back to the all-page scan here: that IS the wrong-page bug.
      return pts ? pts.RealValue * 4 : null;
    }
    let gNote: any = null;
    if (gs?.GetNearestNote) gNote = gs.GetNearestNote(pos, new PointF2D(15, 15));
    else if (gs?.GetNearestVoiceEntry) gNote = gs.GetNearestVoiceEntry(pos)?.notes?.[0];
    const ts = gNote?.sourceNote?.getAbsoluteTimestamp?.();
    return ts ? ts.RealValue * 4 : null;
  } catch {
    return null;
  }
}
