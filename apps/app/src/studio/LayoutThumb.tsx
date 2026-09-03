import type { StudioLayout } from "../state/useStudioLayout.ts";

/**
 * A twelve-line wireframe of a studio layout, so the picker can be skimmed with
 * the eyes rather than read. Not a screenshot: a screenshot at this size is
 * grey mush, and a shape you can recognise later on the real screen is the
 * whole job. Drawn from the same tokens the rooms are, so it follows the skin.
 */
export function LayoutThumb({ id }: { id: StudioLayout }) {
  // Each entry is a list of [x, y, w, h] blocks on a 40×54 canvas.
  const BLOCKS: Record<StudioLayout, [number, number, number, number][]> = {
    classic: [[4, 4, 32, 12], [4, 19, 7, 7], [12.5, 19, 7, 7], [21, 19, 7, 7], [29, 19, 7, 7], [4, 29, 32, 21]],
    dashboard: [[4, 4, 15, 11], [21, 4, 15, 11], [4, 17, 32, 12], [4, 31, 15, 19], [21, 31, 15, 19]],
    journal: [[4, 4, 32, 9], [4, 16, 32, 4], [4, 22, 32, 4], [4, 28, 32, 4], [4, 34, 32, 4], [4, 44, 32, 6]],
    coach: [[6, 10, 28, 22], [10, 35, 20, 5], [6, 43, 28, 3], [6, 48, 28, 3]],
    repertoire: [[4, 4, 32, 7], [4, 14, 15, 16], [21, 14, 15, 16], [4, 32, 15, 16], [21, 32, 15, 16]],
    chain: [
      [4, 12, 4, 4], [9.5, 12, 4, 4], [15, 12, 4, 4], [20.5, 12, 4, 4], [26, 12, 4, 4], [31.5, 12, 4, 4],
      [4, 17.5, 4, 4], [9.5, 17.5, 4, 4], [15, 17.5, 4, 4], [20.5, 17.5, 4, 4], [26, 17.5, 4, 4], [31.5, 17.5, 4, 4],
      [4, 23, 4, 4], [9.5, 23, 4, 4], [15, 23, 4, 4], [20.5, 23, 4, 4], [26, 23, 4, 4], [31.5, 23, 4, 4],
      [8, 34, 24, 6],
    ],
    journey: [[4, 6, 20, 8], [4, 18, 32, 4], [4, 27, 14, 14], [22, 27, 14, 14], [4, 45, 32, 5]],
    focus: [[10, 8, 20, 20], [6, 33, 28, 12], [10, 48, 20, 3]],
    quiet: [[8, 18, 24, 4], [8, 25, 16, 3], [12, 36, 16, 5]],
  };
  return (
    <svg className="lay-thumb" viewBox="0 0 40 54" aria-hidden="true">
      <rect className="lay-thumb-bg" x="0" y="0" width="40" height="54" rx="4" />
      {BLOCKS[id].map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} rx="1.6" />
      ))}
    </svg>
  );
}
