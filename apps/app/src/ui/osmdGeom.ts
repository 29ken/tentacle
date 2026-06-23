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
export function beatAtPoint(
  osmd: OpenSheetMusicDisplay,
  host: HTMLElement,
  clientX: number,
  clientY: number,
): number | null {
  try {
    const rect = host.getBoundingClientRect();
    const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
    const pos = new PointF2D((clientX - rect.left) / unit, (clientY - rect.top) / unit);
    const gs = (osmd as any).GraphicSheet ?? (osmd as any).graphic;
    let gNote: any = null;
    if (gs?.GetNearestNote) gNote = gs.GetNearestNote(pos, new PointF2D(15, 15));
    else if (gs?.GetNearestVoiceEntry) gNote = gs.GetNearestVoiceEntry(pos)?.notes?.[0];
    const ts = gNote?.sourceNote?.getAbsoluteTimestamp?.();
    return ts ? ts.RealValue * 4 : null;
  } catch {
    return null;
  }
}
