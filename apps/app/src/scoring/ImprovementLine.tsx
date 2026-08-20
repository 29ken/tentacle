/**
 * "6 better than your last go", under the score.
 *
 * One component rather than the same JSX in three places: the live take, the
 * full report and the scale drill all show this, and a player who sees it worded
 * or coloured differently on each screen learns to distrust it.
 *
 * Only a genuine gain is coloured. A dip is shown in the ordinary text colour,
 * never the red the app reserves for things that need fixing — the score already
 * said the take was weaker, and saying it twice, in alarm colours, is how a
 * beginner decides they are bad at this.
 */
import type { CSSProperties } from "react";
import { isGain, type Improvement } from "./improvement.ts";

export function ImprovementLine({
  value,
  style,
}: {
  value: Improvement | null;
  style?: CSSProperties;
}) {
  if (!value) return null;
  return (
    <span
      className="hint"
      style={{
        display: "block",
        fontWeight: 700,
        margin: "2px 0 0",
        // Same dead token as TuneCheckOverlay: --md-sys-color-* is not a name this
        // app defines, so a gain was always the hardcoded #7ad0a8 mint and never
        // followed the theme or the colourblind palette (html[data-cb]).
        color: isGain(value.kind) ? "var(--grade-green)" : undefined,
        ...style,
      }}
    >
      {value.label}
    </span>
  );
}
