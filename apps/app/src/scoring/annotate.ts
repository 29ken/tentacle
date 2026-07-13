/**
 * Annotation engine for the performance sheet: how a graded report is painted onto
 * an OSMD-rendered score. Pure logic (no React) so it can be reasoned about and
 * tested on its own — the <AnnotatedScore> component just drives it.
 *
 * Three signals, three channels:
 *   • notehead colour = intonation (how far off)      — OSMD native NoteheadColor
 *   • stem colour     = timing (rushed / dragging)    — OSMD native StemColor
 *   • ↑/↓ arrow       = direction (sharp / flat)      — HTML overlay (see computeArrows)
 *
 * Results are matched to notes by absolute beat (quarter notes from the top) — the
 * same key the score pipeline uses (`ExpectedNote.beat_start` == OSMD's note
 * timestamp ×4), so the mapping is exact rather than relying on list order.
 */

import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import type { NoteResult, PitchResult } from "../api/client.ts";

// --- Colour scheme -----------------------------------------------------------
// Concrete hexes (OSMD needs literal colours). Intonation hues match
// --tune-green/yellow/red; timing hues are kept distinct from them so the two
// dimensions never read ambiguously.
export const PITCH_COLOR: Record<string, string> = {
  green: "#1e7c40",
  yellow: "#9b6f00",
  red: "#c2362b",
  missing: "#8a8a85",
};
/** Colorblind-safe intonation hues, mirroring styles.css `html[data-cb]` (Okabe–Ito).
 *  OSMD noteheads need literal colours, so we can't read the CSS var — swap the map
 *  when the opt-in palette is active. "In tune" becomes blue, off the red/green axis. */
export const PITCH_COLOR_CB: Record<string, string> = {
  green: "#0072b2",
  yellow: "#b25f00",
  red: "#d55e00",
  missing: "#8a8a85",
};

/** The intonation palette to paint with — colorblind-safe when the user opted in
 *  (useTheme sets `html[data-cb]`). Read live so it follows the toggle without a
 *  hard dependency on the theme store. */
export function pitchColors(): Record<string, string> {
  const cb =
    typeof document !== "undefined" && document.documentElement.hasAttribute("data-cb");
  return cb ? PITCH_COLOR_CB : PITCH_COLOR;
}
export const RUSHED_COLOR = "#2563eb"; // played early  (stem)
export const DRAGGING_COLOR = "#7c3aed"; // played late  (stem)
export const TIMING_TOL_MS = 50; // within this of the beat = on time (server TIMING_GOOD_MS)

/** One ↑/↓ direction marker, positioned in the score container's content space. */
export interface Arrow {
  key: string;
  left: number;
  top: number;
  dir: "up" | "down";
  color: string;
  /** Severity, so the overlay can show "slightly off" (yellow → single arrow) vs
   *  "out of tune" (red → doubled, bold arrow) without relying on colour alone. */
  grade: NoteResult["grade"];
  label: string;
}

// --- Beat → result matching --------------------------------------------------

/** A beat → result lookup that tolerates tiny float drift (tuplets) by nearest match. */
export function makeBeatLookup(notes: NoteResult[]): (beat: number) => NoteResult | null {
  const graded = notes
    .filter((n) => n.pitch_name !== "rest" && n.beat_start != null)
    .map((n) => ({ beat: n.beat_start as number, res: n }))
    .sort((a, b) => a.beat - b.beat);
  return (beat: number): NoteResult | null => {
    let best: NoteResult | null = null;
    let bestDiff = 0.03; // ~1/32 note tolerance
    for (const g of graded) {
      const d = Math.abs(g.beat - beat);
      if (d <= bestDiff) {
        best = g.res;
        bestDiff = d;
      }
      if (g.beat - beat > bestDiff) break; // sorted — no closer match ahead
    }
    return best;
  };
}

/** The absolute beat of an OSMD source/graphical note (quarter notes from the top). */
function noteBeat(srcNote: any): number | null {
  try {
    return srcNote.getAbsoluteTimestamp().RealValue * 4;
  } catch {
    return null;
  }
}

/**
 * The per-pitch verdict a specific notehead of a double stop / chord wears. The
 * server grades each chord pitch on its own (`chord_notes`) — the lower string can
 * be flat while the upper is clean — so a chord's heads must NOT all be painted
 * with the chord-level roll-up. Matched by frequency (nearest `target_hz`, within
 * a quarter tone) so enharmonic spelling differences between OSMD and the server
 * can't break the pairing. Returns null for single notes and unmatched heads —
 * callers fall back to the chord-level result.
 */
export function chordPitchAt(
  res: NoteResult,
  noteHz: number | null | undefined,
): PitchResult | null {
  const chord = res.chord_notes;
  if (!chord?.length || noteHz == null || !(noteHz > 0)) return null;
  let best: PitchResult | null = null;
  let bestCents = 50; // must sit within a quarter tone of the printed pitch
  for (const p of chord) {
    if (!(p.target_hz > 0)) continue;
    const d = Math.abs(1200 * Math.log2(p.target_hz / noteHz));
    if (d < bestCents) {
      best = p;
      bestCents = d;
    }
  }
  return best;
}

/** The printed frequency of an OSMD source note (null when unavailable). */
function noteHz(srcNote: any): number | null {
  try {
    const f = srcNote?.Pitch?.Frequency;
    return typeof f === "number" && f > 0 ? f : null;
  } catch {
    return null;
  }
}

// --- Painting ----------------------------------------------------------------

/**
 * Colour every notehead (intonation) and stem (timing) from the report onto the
 * loaded OSMD sheet. Must run BEFORE `osmd.render()` — OSMD reads these source-note
 * colours during rendering.
 */
export function colorNotes(osmd: OpenSheetMusicDisplay, notes: NoteResult[]): void {
  const lookup = makeBeatLookup(notes);
  const colors = pitchColors();
  const sheet: any = (osmd as any).Sheet;
  if (!sheet?.Instruments) return;
  for (const instrument of sheet.Instruments) {
    for (const voice of instrument.Voices ?? []) {
      for (const ve of voice.VoiceEntries ?? []) {
        let entryRes: NoteResult | null = null;
        for (const note of ve.Notes ?? []) {
          if (note.isRest?.()) continue;
          const beat = noteBeat(note);
          if (beat == null) continue;
          const res = lookup(beat);
          if (!res) continue;
          entryRes = entryRes ?? res;
          // A double stop is graded per pitch — paint THIS head's own verdict,
          // not the chord roll-up (fall back to it when the head can't be matched).
          const grade = chordPitchAt(res, noteHz(note))?.grade ?? res.grade;
          note.NoteheadColor = colors[grade] ?? colors.missing;
        }
        // Stem colour = timing, only when measured and actually off the beat, so
        // on-time notes keep default stems and off-beat ones stand out.
        const t = entryRes?.timing_ms_off;
        if (t != null && Math.abs(t) > TIMING_TOL_MS) {
          ve.StemColor = t < 0 ? RUSHED_COLOR : DRAGGING_COLOR;
        }
      }
    }
  }
}

/**
 * The exact on-screen rectangle of a note's drawn NOTEHEAD (not its stem/flags):
 * OSMD's VexFlowGraphicalNote exposes the note's SVG group; the `.vf-notehead`
 * children inside it are the actual rendered heads (one per chord pitch —
 * `indexInEntry` picks this note's own). Real DOM geometry, so it is exact at any
 * zoom and layout. Returns null when unavailable (caller falls back to unit math).
 */
function noteheadClientRect(gnote: any, indexInEntry: number): DOMRect | null {
  try {
    const g: SVGGElement | null = gnote?.getSVGGElement?.() ?? null;
    if (!g || typeof g.getBoundingClientRect !== "function") return null;
    const heads = g.querySelectorAll?.(".vf-notehead");
    const el = heads && heads.length > 0 ? heads[Math.min(indexInEntry, heads.length - 1)] : g;
    const r = (el as Element).getBoundingClientRect();
    return r.width > 0 || r.height > 0 ? r : null;
  } catch {
    return null;
  }
}

/** The wrap geometry `clientPointToWrapSpace` needs (HTMLElement satisfies it). */
export interface WrapLayout {
  offsetWidth: number;
  offsetHeight: number;
  scrollLeft: number;
  scrollTop: number;
}

/**
 * Convert a client-space point (from getBoundingClientRect) into ``wrap``'s
 * layout space — the space its absolutely-positioned overlays are laid out in.
 * The two differ whenever an ancestor transform is active: the page-entry
 * animation holds the whole page at scale(0.985) for ~380 ms, and the first
 * OSMD render usually lands inside that window, so raw client-rect deltas would
 * bake the shrunken positions into the arrows (off until something recomputed
 * them). The wrap's own measured rect shrinks by the same factor, so dividing
 * the deltas by its visual scale recovers exact layout px at any animation
 * instant. Pure, so the correction is unit-testable.
 */
export function clientPointToWrapSpace(
  x: number,
  y: number,
  wrapRect: { left: number; top: number; width: number; height: number },
  wrap: WrapLayout,
): { left: number; top: number } {
  const scaleX = wrap.offsetWidth ? wrapRect.width / wrap.offsetWidth : 1;
  const scaleY = wrap.offsetHeight ? wrapRect.height / wrap.offsetHeight : 1;
  return {
    left: (x - wrapRect.left) / scaleX + wrap.scrollLeft,
    top: (y - wrapRect.top) / scaleY + wrap.scrollTop,
  };
}

/**
 * Build a ↑/↓ overlay for every OFF note (yellow/red). Must run AFTER `osmd.render()`.
 * Anchored to the drawn notehead's own SVG geometry (exact at any zoom/layout),
 * converted into the scroll wrap's content space so arrows ride the sheet when it
 * scrolls (transform-aware — see `clientPointToWrapSpace`); falls back to OSMD
 * layout units (UnitInPixels × zoom) only when a note has no SVG element to measure.
 */
export function computeArrows(
  osmd: OpenSheetMusicDisplay,
  notes: NoteResult[],
  host: HTMLElement,
): Arrow[] {
  const lookup = makeBeatLookup(notes);
  const colors = pitchColors();
  // The arrows are absolutely positioned inside the scroll wrap (the host's
  // offset parent), so convert client rects into its content space.
  const wrap = (host.offsetParent as HTMLElement | null) ?? host.parentElement ?? host;
  const wrapRect = wrap.getBoundingClientRect();
  // Fallback unit math (only when a note has no SVG element to measure).
  const unit = ((osmd as any).EngravingRules?.UnitInPixels ?? 10) * ((osmd as any).zoom ?? 1);
  const baseLeft = host.offsetLeft;
  const baseTop = host.offsetTop;
  const out: Arrow[] = [];
  const measureList: any[][] = (osmd as any).GraphicSheet?.MeasureList ?? [];
  for (const perStaff of measureList) {
    for (const gm of perStaff ?? []) {
      for (const se of gm?.staffEntries ?? []) {
        for (const gve of se?.graphicalVoiceEntries ?? []) {
          const gnotes: any[] = gve?.notes ?? [];
          for (let ni = 0; ni < gnotes.length; ni++) {
            const gnote = gnotes[ni];
            const src = gnote?.sourceNote;
            if (!src || src.isRest?.()) continue;
            const beat = noteBeat(src);
            if (beat == null) continue;
            const res = lookup(beat);
            if (!res) continue;
            // Per-pitch verdict for double stops: each head gets its own arrow
            // direction & severity (the chord-level cents describe only one pitch).
            const pitchRes = chordPitchAt(res, noteHz(src));
            const grade = pitchRes ? pitchRes.grade : res.grade;
            const centsOff = pitchRes ? pitchRes.cents_off : res.cents_off;
            if (centsOff == null || (grade !== "yellow" && grade !== "red")) {
              continue;
            }
            let left: number;
            let top: number;
            const rect = noteheadClientRect(gnote, ni);
            if (rect) {
              // Anchor: top-centre of the drawn notehead itself.
              const pt = clientPointToWrapSpace(rect.left + rect.width / 2, rect.top, wrapRect, wrap);
              left = pt.left;
              top = pt.top;
            } else {
              const pos =
                gnote?.PositionAndShape?.AbsolutePosition ?? se?.PositionAndShape?.AbsolutePosition;
              if (!pos) continue;
              left = baseLeft + pos.x * unit;
              top = baseTop + pos.y * unit;
            }
            const sharp = centsOff > 0;
            const cents = Math.round(centsOff);
            const name = pitchRes?.pitch_name ?? res.pitch_name;
            out.push({
              key: `${res.index}:${ni}`, // per head — a chord's heads share res.index
              left,
              top,
              dir: sharp ? "up" : "down",
              color: colors[grade],
              grade,
              label: `${name} ${cents > 0 ? "+" : ""}${cents}¢ ${sharp ? "sharp" : "flat"}`,
            });
          }
        }
      }
    }
  }
  return out;
}

// --- Misc --------------------------------------------------------------------

/** Plain MusicXML fetch (no shared cache — the report view loads each piece once). */
export async function fetchXml(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
  return r.text();
}
