/**
 * Line-art icons for the annotation bar.
 *
 * WHY REAL ICONS, not emoji. The bar used single characters (🖊 ▬ ⌫ ✎ T), which render at the
 * mercy of the platform emoji font: different weights, baselines and colours than each other and
 * than the rest of the chrome, and no way to tint one to the ink colour. These are hand-drawn SVG
 * on a 24-unit grid, `currentColor` throughout, so a button can invert on selection and a pen can
 * carry its ink colour without a second art table — the same discipline `StampGlyph` already uses
 * for the violin stamps. Line weight and cap match across the set so the bar reads as one family.
 */
import type { CSSProperties } from "react";

const box: CSSProperties = { display: "block" };

/** Shared wrapper: a 24-grid SVG, stroked in `currentColor`, round caps/joins. */
function Icon({ size = 24, children }: { size?: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={box}
    >
      {children}
    </svg>
  );
}

/** Ballpoint pen — a plain barrel with a fine tip. */
export const PenIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M16.5 4.5 19.5 7.5 9 18l-4 1 1-4z" />
    <path d="M14.5 6.5 17.5 9.5" />
  </Icon>
);

/** Fountain pen — the same barrel with a split NIB, so the two pens read as a pair but distinct. */
export const FountainIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M15.5 4.5 19.5 8.5 11 17l-5 1.5 1.5-5z" />
    <path d="M8.5 15.5 11 18" />
    {/* the nib slit */}
    <path d="M6.6 18.6 9.2 16" strokeWidth={1} />
  </Icon>
);

/** Highlighter — a chisel marker with a broad slanted tip. */
export const HighlighterIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M4 20h6" strokeWidth={2.4} />
    <path d="M14.5 4.5 19.5 9.5 11 18l-4.5.6.6-4.5z" />
    <path d="M13 7 17 11" />
  </Icon>
);

/** Tape — a torn strip of washi tape, matching the GoodNotes cover-up tool. */
export const TapeIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M5 9.5 9.5 5l9.5 9.5L14.5 19z" />
    {/* torn/serrated ends */}
    <path d="M5 9.5 6.2 8.3 7.4 9.5 8.6 8.3 9.5 9.2" strokeWidth={1} />
    <path d="M14.5 19l1.2-1.2 1.2 1.2 1.1-1.1" strokeWidth={1} />
  </Icon>
);

/** Eraser — a block with the wiped corner shaded. */
export const EraserIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M8.5 18.5 4.7 14.7a1.6 1.6 0 0 1 0-2.3l7-7a1.6 1.6 0 0 1 2.3 0l4.6 4.6a1.6 1.6 0 0 1 0 2.3l-6.4 6.2z" />
    <path d="M9 9.5 14.5 15" />
    <path d="M8.5 18.5H20" />
  </Icon>
);

/**
 * Precision eraser — the same block, over a line with a BITE taken out of it.
 *
 * The pair has to be readable at 22px and side by side in a dropdown, so the difference is
 * carried by the LINE rather than by the block: the stroke eraser rests on a whole line (it
 * takes the whole stroke), this one on a line with a gap where it has been (it takes only
 * what it touched). Same block, so the two still read as the same tool in two modes.
 */
export const EraserPreciseIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M8.5 18.5 4.7 14.7a1.6 1.6 0 0 1 0-2.3l7-7a1.6 1.6 0 0 1 2.3 0l4.6 4.6a1.6 1.6 0 0 1 0 2.3l-6.4 6.2z" />
    <path d="M9 9.5 14.5 15" />
    {/* the bitten line: a stub, a gap under the eraser's tip, then the rest */}
    <path d="M8.5 18.5h1.2" />
    <path d="M14 18.5H20" />
  </Icon>
);

/** Text — a serif "A" reads as "type", clearer than a bare T at button size. */
export const TextIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M6 19 12 5l6 14" />
    <path d="M8.2 14h7.6" />
  </Icon>
);

/** A small chevron for a tool that opens a dropdown of options. */
export const ChevronIcon = ({ size = 12 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    style={box}
  >
    <path d="M6 9l6 6 6-6" />
  </svg>
);

/** Undo / redo arrows, matching the icon family. */
export const UndoIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M9 7 4 12l5 5" />
    <path d="M4 12h11a5 5 0 0 1 0 10h-1" />
  </Icon>
);

export const RedoIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M15 7l5 5-5 5" />
    <path d="M20 12H9a5 5 0 0 0 0 10h1" />
  </Icon>
);

/** A "＋" in a dashed ring — the custom-colour affordance, exactly the GoodNotes one. */
export const AddColorIcon = ({ size = 26 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden style={box}>
    <circle cx={12} cy={12} r={10} stroke="currentColor" strokeWidth={1.4} strokeDasharray="2.4 2.4" />
    <path d="M12 8v8M8 12h8" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
  </svg>
);

/**
 * A raised hand — the "Draw with finger" toggle (GoodNotes' finger switch). Highlighted: the
 * finger draws. Off: the finger navigates (pans/scrolls) and only the Pencil writes. Four fingers
 * over a palm that curves down to the wrist, with a thumb on the left.
 */
export const HandIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M8.6 12V6.6a1.15 1.15 0 0 1 2.3 0V11" />
    <path d="M10.9 11V5.4a1.15 1.15 0 0 1 2.3 0V11" />
    <path d="M13.2 11V6.1a1.15 1.15 0 0 1 2.3 0V12.4" />
    <path d="M15.5 12.4V8.9a1.15 1.15 0 0 1 2.3 0v4.6c0 3.5-2.4 6-5.7 6-2 0-3.4-.7-4.6-2.3l-2.3-3a1.2 1.2 0 0 1 1.9-1.45L8.6 14" />
  </Icon>
);
