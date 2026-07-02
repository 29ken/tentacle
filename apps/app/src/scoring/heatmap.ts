/**
 * Whole-piece intonation heatmap: one cell per printed measure, colored by the
 * measure's average intonation credit. The annotated sheet shows note detail as
 * you scroll; this is the zoomed-out strip that shows WHERE the piece slips at a
 * glance. Credit mirrors the server's weakest-measure formula exactly, so a
 * measure the report calls weak (< 85) reads yellow/red here — one vocabulary.
 */
import type { NoteResult } from "../api/client.ts";

export interface MeasureCell {
  /** Printed measure number (pickup bar = 0), from the server's per-note field. */
  measure: number;
  /** Average intonation credit 0–100 (server formula); null = no graded notes. */
  credit: number | null;
  notes: number;
}

/** The server's weak-measure cutoff — kept identical so map and plan agree. */
export const HEAT_WEAK = 85;

/** Per-measure cells, first to last printed measure, gaps included as no-data. */
export function measureHeat(notes: NoteResult[]): MeasureCell[] {
  const by = new Map<number, NoteResult[]>();
  for (const n of notes) {
    if (n.pitch_name === "rest" || n.measure == null) continue;
    const list = by.get(n.measure) ?? [];
    list.push(n);
    by.set(n.measure, list);
  }
  if (by.size === 0) return [];
  const lo = Math.min(...by.keys());
  const hi = Math.max(...by.keys());
  const out: MeasureCell[] = [];
  for (let m = lo; m <= hi; m++) {
    const rs = by.get(m);
    if (!rs) {
      out.push({ measure: m, credit: null, notes: 0 });
      continue;
    }
    // Server credit: 100 × (1 − min(|cents|, 60)/60); an unmeasured note scores 0.
    const credits = rs.map((r) =>
      r.cents_off != null ? Math.max(0, 100 * (1 - Math.min(Math.abs(r.cents_off), 60) / 60)) : 0,
    );
    out.push({
      measure: m,
      credit: Math.round(credits.reduce((s, c) => s + c, 0) / credits.length),
      notes: rs.length,
    });
  }
  return out;
}

/** Cell color bucket, reusing the grade vocabulary (and its colorblind palette). */
export function heatGrade(credit: number | null): "green" | "yellow" | "red" | "missing" {
  if (credit == null) return "missing";
  if (credit >= HEAT_WEAK) return "green";
  if (credit >= 60) return "yellow";
  return "red";
}
