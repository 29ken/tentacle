import type { ScorePart } from "../api/client.ts";

/**
 * Names for the part picker that a reader can actually tell apart.
 *
 * Parts are named after their instrument, which is useless exactly when it matters: a piano
 * grand staff arrives as two parts BOTH called "Piano" (or "Flügel"), and a trombone trio as
 * three called "Trombone". Number the repeats so they're distinguishable; leave names that
 * are already unique alone, since "Violin" beats "Violin 1" when there is only one.
 */
export function partLabels(parts: ScorePart[]): string[] {
  const total = new Map<string, number>();
  for (const p of parts) total.set(p.name, (total.get(p.name) ?? 0) + 1);

  const seen = new Map<string, number>();
  return parts.map((p) => {
    if ((total.get(p.name) ?? 0) < 2) return p.name;
    const n = (seen.get(p.name) ?? 0) + 1;
    seen.set(p.name, n);
    return `${p.name} ${n}`;
  });
}
