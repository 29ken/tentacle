/**
 * Tentacle's icon set — every glyph the chrome draws, in one family.
 *
 * WHY ONE FILE. The app used to draw its icons three ways: a Material-ish line set here, a thinner
 * set for the annotation bar, and platform emoji (🎙 ⚙ ✎ ★ ✂ 🎓 🔥 …) typed straight into buttons.
 * Emoji are the worst of these — each platform renders them in its own colours, weights and
 * baselines, none of which can be tinted to the surrounding chrome, so a bar with one emoji on it
 * looks pasted together. Three hand-drawn families were only a little better: different stroke
 * weights side by side read as three products. This module is the single source, so a screen that
 * shows a tuner, a metronome, a pen and a close button shows four siblings.
 *
 * THE LANGUAGE. A 24-unit grid, a 1.8-unit round-capped stroke in `currentColor`, and — the thing
 * that makes the set read as designed rather than traced — a soft TINT: each icon's body is filled
 * with `currentColor` at low opacity, so a metronome has a body and a pen has a barrel instead of
 * being a wire outline (the GoodNotes / SF Symbols "hierarchical" look). Because the tint is the
 * icon's own colour it follows the theme, a pressed button's inverted colours, and an ink-coloured
 * pen for free. Pass `filled` for a solid body (the selected state of a toggle such as a bookmark).
 *
 * The five bottom-tab icons keep their heavier 2-unit stroke and no tint on purpose: the tab bar
 * is its own zone (each icon sits in a pill), it reads well as it is, and it was not what the
 * redesign was asked to change.
 *
 * Every icon takes `size` (px; the grid scales) so a caller never has to wrap it in a sized span.
 */
import type { CSSProperties, ReactNode } from "react";

export interface IconProps {
  /** Rendered box in px; the 24-grid scales to it. Default 24. */
  size?: number;
  /** Solid body for a selected/on state; otherwise the body carries the soft tint. */
  filled?: boolean;
  /** Override the family stroke (1.8). Rarely needed — a tiny chevron wants a heavier line. */
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

/** The family stroke weight. */
const STROKE = 1.8;
/** Opacity of the soft tint that fills an icon's body. */
const TINT = 0.18;

/** The frame every icon is drawn in. */
function Icon({
  size = 24,
  strokeWidth = STROKE,
  className,
  style,
  children,
}: Omit<IconProps, "filled"> & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {children}
    </svg>
  );
}

/** The body tint — the icon's own colour at low opacity, or solid when `filled`. */
const tint = (filled?: boolean) => ({ fill: "currentColor", fillOpacity: filled ? 1 : TINT });
/** A solid detail (a pivot, a dot) drawn without an outline. */
const solid = { fill: "currentColor", stroke: "none" } as const;

// ---------------------------------------------------------------------------------------------
// Music tools
// ---------------------------------------------------------------------------------------------

/** Tuner — a needle gauge sitting dead centre: the picture of "in tune". */
export function TunerIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      {/* the meter: a domed dial on a rounded case */}
      <path d="M4 14.5a8 8 0 0 1 16 0v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5z" {...tint(filled)} />
      {/* flat / sharp marks either side of centre */}
      <path d="M6.34 8.84l1.49 1.49M17.66 8.84l-1.49 1.49" />
      {/* the needle, straight up */}
      <path d="M12 14.5V7.6" />
      <circle cx="12" cy="14.5" r="1.6" {...solid} />
    </Icon>
  );
}

/** Metronome — the pyramid with its pendulum mid-swing and the weight on the arm. */
export function MetronomeIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M9.3 3.5h5.4a1 1 0 0 1 .97.76L18.6 18H5.4L8.33 4.26A1 1 0 0 1 9.3 3.5z" {...tint(filled)} />
      <path d="M4.5 18h15v1.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" {...tint(filled)} />
      <path d="M12 16 15.5 7.4" />
      <circle cx="14.5" cy="9.8" r="1.6" {...solid} />
      <circle cx="12" cy="16" r="1.1" {...solid} />
    </Icon>
  );
}

/**
 * Open strings & bow control — a violin with its bow laid beside it.
 *
 * Not a bow ACROSS the strings: four strings under a diagonal read as a tally mark at 20px, and a
 * diagonal across an instrument is the "muted / off" convention. Side by side, both objects keep
 * their silhouettes — the gourd with a scroll, the cambered stick with a frog.
 */
export function OpenStringsIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <g transform="translate(9.2 14.7) scale(0.84) translate(-12 -14.75)" strokeWidth={2.1}>
        <path
          d="M12 7.6c3 0 4.8 1.9 4.8 3.9 0 1.2-.8 1.8-1.3 2.5.6.6 2.3 1.5 2.3 3.6 0 2.5-2.5 4.3-5.8 4.3s-5.8-1.8-5.8-4.3c0-2.1 1.7-3 2.3-3.6-.5-.7-1.3-1.3-1.3-2.5 0-2 1.8-3.9 4.8-3.9z"
          {...tint(filled)}
        />
        <path d="M12 7.6V3.4" />
        <path d="M12 3.6c-.1-1.2 1.2-1.7 1.8-.9.5.7-.2 1.5-1 1.3" strokeWidth={1.8} />
        <path d="M10.2 13.6v2.6M13.8 13.6v2.6" strokeWidth={1.5} />
      </g>
      {/* the bow, upright: cambered stick, straight hair, the frog at the bottom */}
      <path d="M18.6 2.8Q17.2 12 18.6 21.2L19.9 20.6V3.4Z" stroke="none" {...tint(filled)} />
      <path d="M18.6 2.8Q17.2 12 18.6 21.2" strokeWidth={1.9} />
      <path d="M19.9 3.4V20.6" strokeWidth={1} />
      <path d="M17.9 20.3h2.6" strokeWidth={2.3} />
    </Icon>
  );
}

/** Tuning fork — kept for the places that mean the fork itself, not the tuner screen. */
export function TuningForkIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M8.5 3v7.5a3.5 3.5 0 0 0 7 0V3" {...tint(filled)} />
      <path d="M12 14v7M9.5 21h5" />
    </Icon>
  );
}

/** Sound check / adjust — two sliders. */
export function TuneIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4 7.5h16M4 16.5h16" />
      <circle cx="9" cy="7.5" r="2.6" {...tint(filled)} />
      <circle cx="15" cy="16.5" r="2.6" {...tint(filled)} />
    </Icon>
  );
}

/** Recordings — a microphone; the reader's record-a-take button. */
export function RecorderIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <rect x="9" y="3" width="6" height="11" rx="3" {...tint(filled)} />
      <path d="M6.5 11.5a5.5 5.5 0 0 0 11 0" />
      <path d="M12 17v3.5M9 20.5h6" />
    </Icon>
  );
}

/** A violin — body, neck and scroll. */
export function ViolinIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 7.6c3 0 4.8 1.9 4.8 3.9 0 1.2-.8 1.8-1.3 2.5.6.6 2.3 1.5 2.3 3.6 0 2.5-2.5 4.3-5.8 4.3s-5.8-1.8-5.8-4.3c0-2.1 1.7-3 2.3-3.6-.5-.7-1.3-1.3-1.3-2.5 0-2 1.8-3.9 4.8-3.9z"
        {...tint(filled)}
      />
      <path d="M12 7.6V3.4" />
      <path d="M12 3.6c-.1-1.2 1.2-1.7 1.8-.9.5.7-.2 1.5-1 1.3" strokeWidth={1.5} />
      <path d="M10.2 13.6v2.6M13.8 13.6v2.6" strokeWidth={1.3} />
    </Icon>
  );
}

// ---------------------------------------------------------------------------------------------
// Annotation tools
// ---------------------------------------------------------------------------------------------

/** Ballpoint pen — a slim barrel with a clip and a fine conical tip. */
export function PenIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4 20L5.73 15.79L17.36 4.16L19.84 6.64L8.21 18.27Z" {...tint(filled)} />
      <path d="M5.73 15.79L8.21 18.27" />
      <path d="M12.34 10.46L15.74 7.06" strokeWidth={1.2} />
    </Icon>
  );
}

/** Fountain pen — the same barrel with a split nib, so the two pens read as a pair. */
export function FountainPenIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4 20L7.01 14.52L17.36 4.16L19.84 6.64L9.48 16.99Z" {...tint(filled)} />
      <path d="M7.01 14.52L9.48 16.99" />
      <path d="M4 20L6.26 17.74" strokeWidth={1.2} />
      <circle cx="6.97" cy="17.03" r="0.75" {...solid} />
    </Icon>
  );
}

/** Highlighter — a chisel marker over the mark it leaves. */
export function HighlighterIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M5.42 16.52L6.98 12.99L15.63 4.33L19.17 7.87L10.51 16.52L6.98 18.08Z" {...tint(filled)} />
      <path d="M6.98 12.99L10.51 16.52" />
      <path d="M3 21.2h8.5" strokeWidth={3} strokeOpacity={0.5} />
    </Icon>
  );
}

/** Tape — a strip of washi with torn ends; the cover-up tool. */
export function TapeIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <g transform="rotate(-14 12 12)">
        <path
          d="M4.5 8.6H19.5l-1 1.7 1 1.7-1 1.7 1 1.7H4.5l1-1.7-1-1.7 1-1.7z"
          {...tint(filled)}
        />
      </g>
    </Icon>
  );
}

/** Eraser — the block resting on the line it is about to take. */
export function EraserIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4.76 12.21L13.25 3.73L19.47 9.95L10.99 18.44Z" {...tint(filled)} />
      <path d="M7.45 9.53L13.67 15.75" />
      <path d="M10 20h10.5" />
    </Icon>
  );
}

/**
 * Precision eraser — the same block over a line with a bite out of it. The pair has to read side
 * by side in a dropdown, so the difference is carried by the LINE: the stroke eraser rests on a
 * whole line (it takes the whole stroke), this one on a line with a gap where it has been (it
 * takes only what it touched).
 */
export function EraserPreciseIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4.76 12.21L13.25 3.73L19.47 9.95L10.99 18.44Z" {...tint(filled)} />
      <path d="M7.45 9.53L13.67 15.75" />
      <path d="M10 20h1.4M15.4 20h5.1" />
    </Icon>
  );
}

/** Text — a capital A reads as "type" at button size. */
export function TextIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M5.5 19 12 5l6.5 14M8.1 13.6h7.8" />
    </Icon>
  );
}

export function UndoIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M8.5 7.5 4 12l4.5 4.5" />
      <path d="M4 12h10.5a4.5 4.5 0 0 1 0 9H12" />
    </Icon>
  );
}

export function RedoIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M15.5 7.5 20 12l-4.5 4.5" />
      <path d="M20 12H9.5a4.5 4.5 0 0 0 0 9H12" />
    </Icon>
  );
}

/** A raised hand — the "draw with finger" switch. */
export function HandIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M15.5 12.4V8.9a1.15 1.15 0 0 1 2.3 0v4.6c0 3.5-2.4 6-5.7 6-2 0-3.4-.7-4.6-2.3l-2.3-3a1.2 1.2 0 0 1 1.9-1.45L8.6 14V6.6a1.15 1.15 0 0 1 2.3 0V11"
        {...tint(filled)}
      />
      <path d="M10.9 11V5.4a1.15 1.15 0 0 1 2.3 0V11" />
      <path d="M13.2 11V6.1a1.15 1.15 0 0 1 2.3 0V12.4" />
    </Icon>
  );
}

/** A ＋ in a dashed ring — the custom-colour swatch. */
export function AddColorIcon({ size = 26, ...p }: IconProps) {
  return (
    <Icon size={size} {...p}>
      <circle cx="12" cy="12" r="10" strokeWidth={1.4} strokeDasharray="2.4 2.4" />
      <path d="M12 8v8M8 12h8" />
    </Icon>
  );
}

/**
 * Pencil drawing a line — the "mark up this page" toggle in the readers. The line under the tip
 * is what tells it apart from the bar's pens, which sit directly below it on the same screen.
 */
export function PencilIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M6.2 17.8L7.83 13.49L18.26 3.06L20.94 5.74L10.51 16.17Z" {...tint(filled)} />
      <path d="M7.83 13.49L10.51 16.17" />
      <path d="M16.28 5.04L18.96 7.72" />
      <path d="M3.5 20.8H12" />
    </Icon>
  );
}

// ---------------------------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------------------------

export function CloseIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Icon>
  );
}

export function ChevronLeftIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M14.5 6.5 9 12l5.5 5.5" />
    </Icon>
  );
}

export function ChevronRightIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M9.5 6.5 15 12l-5.5 5.5" />
    </Icon>
  );
}

export function ChevronDownIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M6.5 9.5 12 15l5.5-5.5" />
    </Icon>
  );
}

export function ArrowLeftIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </Icon>
  );
}

export function CheckIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M5 12.5l4.5 4.5L19 6.5" />
    </Icon>
  );
}

/** Four corner brackets — "open full screen". */
export function ExpandIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9" />
      <path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9" />
      <path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15" />
      <path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" />
    </Icon>
  );
}

export function SearchIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <circle cx="10.5" cy="10.5" r="6.5" {...tint(filled)} />
      <path d="M15.3 15.3 20.5 20.5" />
    </Icon>
  );
}

/** An eight-tooth gear with the hub cut out. */
export function GearIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M10.14 4.53L10.41 2.43L13.59 2.43L13.86 4.53L15.97 5.4L17.64 4.11L19.89 6.36L18.6 8.03L19.47 10.14L21.57 10.41L21.57 13.59L19.47 13.86L18.6 15.97L19.89 17.64L17.64 19.89L15.97 18.6L13.86 19.47L13.59 21.57L10.41 21.57L10.14 19.47L8.03 18.6L6.36 19.89L4.11 17.64L5.4 15.97L4.53 13.86L2.43 13.59L2.43 10.41L4.53 10.14L5.4 8.03L4.11 6.36L6.36 4.11L8.03 5.4ZM12 9.3a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 1 0 0-5.4z"
        fillRule="evenodd"
        {...tint(filled)}
      />
    </Icon>
  );
}

export function BellIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M18 9a6 6 0 0 0-12 0c0 6.5-2.5 8-2.5 8h17S18 15.5 18 9z" {...tint(filled)} />
      <path d="M10.3 20.5a2 2 0 0 0 3.4 0" />
    </Icon>
  );
}

export function ClockIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <circle cx="12" cy="12" r="8.5" {...tint(filled)} />
      <path d="M12 7.5V12l3.2 2" />
    </Icon>
  );
}

/** Scissors — split a page. */
export function ScissorsIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <circle cx="6.2" cy="6.2" r="2.6" {...tint(filled)} />
      <circle cx="6.2" cy="17.8" r="2.6" {...tint(filled)} />
      <path d="M8.1 8.1 20 19.7M8.1 15.9 20 4.3" />
    </Icon>
  );
}

/** Speaker with the sound crossed out — the silent-switch warning. */
export function MuteIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M3.5 9.5h3.4l4.6-3.8v12.6l-4.6-3.8H3.5a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z"
        {...tint(filled)}
      />
      <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" />
    </Icon>
  );
}

/** Double-headed vertical arrow — pages turn up and down. */
export function ArrowsVerticalIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M12 4.5v15M8.5 8 12 4.5 15.5 8M8.5 16l3.5 3.5 3.5-3.5" />
    </Icon>
  );
}

/** Double-headed horizontal arrow — pages turn left and right. */
export function ArrowsHorizontalIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M4.5 12h15M8 8.5 4.5 12 8 15.5M16 8.5l3.5 3.5-3.5 3.5" />
    </Icon>
  );
}

/** Arrow to the top-right — this row leaves the app (a download, an external link). */
export function ArrowUpRightIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M7 17 17 7M9.5 7H17v7.5" />
    </Icon>
  );
}

export function PlusIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M12 5.5v13M5.5 12h13" />
    </Icon>
  );
}

export function MinusIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M5.5 12h13" />
    </Icon>
  );
}

/** Transport stop — a solid rounded square. */
export function StopIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" {...solid} />
    </Icon>
  );
}

/** Transport record — a ring with the solid dot inside. */
export function RecordIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.2" {...solid} />
    </Icon>
  );
}

/** A bin with its lid lifted — delete. */
export function TrashIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M6 7.5l.9 11.7a1.5 1.5 0 0 0 1.5 1.3h7.2a1.5 1.5 0 0 0 1.5-1.3L18 7.5z" {...tint(filled)} />
      <path d="M4 7.5h16M9.5 7.5V5.2a1.2 1.2 0 0 1 1.2-1.2h2.6a1.2 1.2 0 0 1 1.2 1.2v2.3" />
      <path d="M10 11.5v5.5M14 11.5v5.5" />
    </Icon>
  );
}

/** Box-with-up-arrow: share / export / save out. */
export function ShareIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7" {...tint(filled)} />
      <path d="M12 3.5v11M8 7.5l4-4 4 4" />
    </Icon>
  );
}

// ---------------------------------------------------------------------------------------------
// Practice, progress and social
// ---------------------------------------------------------------------------------------------

/** Concentric rings — scales, goals, "your playing". */
export function TargetIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 1 0 0-17zm0 4.3a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 1 0 0-8.4z"
        fillRule="evenodd"
        {...tint(filled)}
      />
      <circle cx="12" cy="12" r="1.4" {...solid} />
    </Icon>
  );
}

export function PlayIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
    </Icon>
  );
}

export function PauseIcon(p: IconProps) {
  return (
    <Icon {...p}>
      <rect x="6.8" y="5.5" width="3.6" height="13" rx="1.3" {...solid} />
      <rect x="13.6" y="5.5" width="3.6" height="13" rx="1.3" {...solid} />
    </Icon>
  );
}

/** Three bars — a score / results chart. */
export function ScoreIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <rect x="4.5" y="13" width="3.6" height="7.5" rx="1.2" {...tint(filled)} />
      <rect x="10.2" y="6.5" width="3.6" height="14" rx="1.2" {...tint(filled)} />
      <rect x="15.9" y="10" width="3.6" height="10.5" rx="1.2" {...tint(filled)} />
    </Icon>
  );
}

/** Achievements — a two-handled cup on a stem. */
export function TrophyIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M7 3.5h10v5.5a5 5 0 0 1-10 0z" {...tint(filled)} />
      <path d="M7 5.5H4.5A2.5 2.5 0 0 0 7 8M17 5.5h2.5A2.5 2.5 0 0 1 17 8" />
      <path d="M12 14v4M8.5 20.5h7" />
    </Icon>
  );
}

/** A five-point star — bookmarks, favourites. */
export function StarIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 3.6L14.41 9.28L20.56 9.82L15.9 13.87L17.29 19.88L12 16.7L6.71 19.88L8.1 13.87L3.44 9.82L9.59 9.28Z"
        {...tint(filled)}
      />
    </Icon>
  );
}

export function HeartIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 20.5 4.7 13a4.6 4.6 0 0 1 0-6.5 4.4 4.4 0 0 1 6.3 0l1 1 1-1a4.4 4.4 0 0 1 6.3 0 4.6 4.6 0 0 1 0 6.5Z"
        {...tint(filled)}
      />
    </Icon>
  );
}

export function CommentIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.2 0-2.4-.3-3.4-.8L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5Z"
        {...tint(filled)}
      />
    </Icon>
  );
}

/** A flame — a streak, a combo. */
export function FlameIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 21.5c-4 0-6.5-2.7-6.5-6.2 0-2.4 1.2-4.2 2.6-5.9.3 1.4 1 2.4 2 3-.5-3.2.7-6.4 3.4-8.9-.1 2.9 1.2 4.4 2.5 6 1.2 1.5 2.5 3.1 2.5 5.8 0 3.5-2.5 6.2-6.5 6.2z"
        {...tint(filled)}
      />
      <path d="M12 21.5c-1.8 0-3-1.2-3-2.9 0-1.5 1.1-2.5 2.1-3.7.6.9 1.3 1.4 2 1.7.9.7 1.9 1.3 1.9 2 0 1.7-1.2 2.9-3 2.9z" />
    </Icon>
  );
}

/** Sparkles — a big four-point star with two small ones. */
export function SparklesIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path
        d="M12 3.5c.7 4.8 2.7 6.8 7.5 7.5-4.8.7-6.8 2.7-7.5 7.5-.7-4.8-2.7-6.8-7.5-7.5 4.8-.7 6.8-2.7 7.5-7.5z"
        {...tint(filled)}
      />
      <path d="M5.2 15c.3 1.9 1 2.6 2.6 2.6-1.6.3-2.3 1-2.6 2.6-.3-1.6-1-2.3-2.6-2.6 1.6-.3 2.3-1 2.6-2.6z" {...tint(filled)} strokeWidth={1.4} />
      <path d="M19.5 2.5c.2 1.5.7 2 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2z" {...tint(filled)} strokeWidth={1.4} />
    </Icon>
  );
}

/** A mortarboard — a commitment, a course. */
export function GraduationCapIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M2.5 9.5 12 5l9.5 4.5L12 14z" {...tint(filled)} />
      <path d="M6.5 11.4v4.1c0 1.6 2.5 2.8 5.5 2.8s5.5-1.2 5.5-2.8v-4.1" />
      <path d="M21.5 9.5v4.5" />
    </Icon>
  );
}

/** A crescent moon — a blackout, a rest day. */
export function MoonIcon({ filled, ...p }: IconProps) {
  return (
    <Icon {...p}>
      <path d="M20 14.6A8.5 8.5 0 0 1 9.4 4a8.5 8.5 0 1 0 10.6 10.6z" {...tint(filled)} />
    </Icon>
  );
}

// ---------------------------------------------------------------------------------------------
// Bottom tab bar — a heavier 2-unit stroke and no tint, deliberately (see the header).
// ---------------------------------------------------------------------------------------------

const TAB = 2;

export function HomeIcon({ filled, ...p }: IconProps) {
  const body = filled ? "currentColor" : "none";
  return (
    <Icon strokeWidth={TAB} {...p}>
      <path d="M4 11.5 12 4l8 7.5" fill={body} />
      <path d="M6 10.5V20h12v-9.5" fill={body} />
    </Icon>
  );
}

/** Community — two people, the nearer one in front. */
export function PeopleIcon({ filled, ...p }: IconProps) {
  // Heads fill, shoulders stay stroked — the same split PersonIcon uses, so the
  // two tabs that show a person read as one family in both states.
  const head = filled ? "currentColor" : "none";
  return (
    <Icon strokeWidth={TAB} {...p}>
      <circle cx="9" cy="8" r="3.2" fill={head} />
      <path d="M3.5 19c.7-3 2.9-4.6 5.5-4.6s4.8 1.6 5.5 4.6" />
      <circle cx="16.8" cy="9.5" r="2.4" fill={head} />
      <path d="M15.7 14.6c2.3.2 4.1 1.6 4.8 4.4" />
    </Icon>
  );
}

/** Studio / play-along — a vocal-style mic on a stand. */
export function MicIcon({ filled, ...p }: IconProps) {
  return (
    <Icon strokeWidth={TAB} {...p}>
      <rect x="9" y="3" width="6" height="11" rx="3" fill={filled ? "currentColor" : "none"} />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <path d="M12 17v4M9 21h6" />
    </Icon>
  );
}

/** Library — a stack of books on a shelf. */
export function BookIcon({ filled, ...p }: IconProps) {
  // Only the two upright spines fill. The leaning book overlaps the second one,
  // so filling it too would merge them into one blob at 24px — same reason
  // MicIcon fills its capsule but not the stand.
  const spine = filled ? "currentColor" : "none";
  return (
    <Icon strokeWidth={TAB} {...p}>
      <rect x="4" y="4" width="5" height="16" rx="1" fill={spine} />
      <rect x="11" y="4" width="5" height="16" rx="1" fill={spine} />
      <path d="M17.5 5.2l2.8.7-3.3 14.6-2.8-.7" />
    </Icon>
  );
}

/** Account — a single person silhouette. */
export function PersonIcon({ filled, ...p }: IconProps) {
  return (
    <Icon strokeWidth={TAB} {...p}>
      <circle cx="12" cy="8" r="3.6" fill={filled ? "currentColor" : "none"} />
      <path d="M5 20c.8-3.8 3.5-5.8 7-5.8s6.2 2 7 5.8" />
    </Icon>
  );
}
