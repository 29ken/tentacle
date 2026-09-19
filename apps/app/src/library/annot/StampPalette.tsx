/**
 * The annotation tool bar and the violin stamp palette — one component, two very different
 * surfaces underneath it.
 *
 * WHY IT IS SHARED. `PdfReader` marks a raster scan and `ScoreView` marks engraved notation;
 * their anchors, their coordinate spaces and their storage are entirely different, and the
 * marks they produce are different objects. What is IDENTICAL is the vocabulary — the same stamp
 * set (violin marks plus the general-music glyphs), the same pen/highlighter/eraser, the same
 * undo — and the muscle memory that
 * goes with it. A player who learns where the down-bow button is on a scan must find it in the
 * same place on a MusicXML piece, so the bar is written once and mounted twice rather than
 * being convergently evolved in two files.
 *
 * WHY THE GLYPHS COME FROM `exportPdf.STAMP_ART`. That table is what the reader draws and what
 * the PDF exporter burns in, so sourcing the buttons from it means the button always shows the
 * mark that will actually be placed — including the two bow signs, which are drawn as vector
 * polylines rather than characters. Unicode has U+2293 and U+2228, and they are close enough to
 * read in prose, but at button size in a UI font the down-bow renders with the wrong stroke
 * weight and the up-bow is a maths operator with the wrong proportions. Drawing them is a few
 * lines and gets them right; nothing here ships a placeholder box.
 *
 * THE LAYOUT IS A USE-CASE DECISION, NOT A STYLE ONE. The user is standing at a music stand
 * holding a violin: one hand is occupied, the iPad is upright, and the thing they are marking
 * is the passage they just played wrong. That gives three hard requirements, and each one is
 * why some obvious alternative was not built:
 *   - Targets are `TOUCH_TARGET_PX` and the bar never becomes a scrolling strip of tiny icons,
 *     because a mis-tap while holding an instrument costs an undo and a re-aim.
 *   - The bar DOCKS, and can be dragged to any of the four edges or parked in any of the four
 *     corners (`useDockDrag` — touch it and it moves, no hold), because a fixed bottom bar sits
 *     exactly on top of the last system of a page — which is statistically the passage being
 *     marked, since that is where a page's music runs out. A corner park folds the bar down to
 *     the one armed tool, Apple's Markup answer to "I need the whole page and one pen".
 *   - The stamp grid opens as a PANEL over the sheet and closes on pick. A permanently visible
 *     grid of this many symbols would eat the screen; a nested menu would cost two taps per
 *     mark. One tap to open, one to pick, and the bar remembers the pick so a run of the same
 *     fingering is one tap each. The panel scrolls, and the symbols are sectioned so the eye
 *     jumps to "Dynamics" or "Navigation" rather than scanning a wall of glyphs.
 *
 * Per project policy this is functional chrome, not decorative: no animation, no theming beyond
 * what is needed for the marks to read against a white page and a grey reader background.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
  MARK_FONT_FAMILY,
  PEN_COLOR,
  STAMP_ART,
  STAMP_STROKE_FRACTION,
  TAPE_COLOR,
  type StampArt,
} from "./exportPdf.ts";
import type { StampSymbol } from "./types.ts";
import { type AnnotTool } from "../layout/penRouting.ts";
import {
  AddColorIcon,
  ChevronDownIcon,
  EraserIcon,
  EraserPreciseIcon,
  FountainPenIcon,
  HandIcon,
  HighlighterIcon,
  PenIcon,
  RedoIcon,
  TapeIcon,
  TextIcon,
  UndoIcon,
} from "../../ui/icons.tsx";
import { isCorner, isVerticalSide, type DockCorner, type DockSide } from "./dockDrag.ts";
import { useDockDrag } from "./useDockDrag.ts";

/** Which nib the pen button draws with — chosen in the pen's dropdown. */
export type PenStyle = "ball" | "fountain";

/**
 * What the eraser takes — chosen in the eraser's dropdown.
 *
 *   stroke  — the whole mark under the tip goes. One stroke is one intention (a 2 that
 *             should be a 3), and this stays the default because that is the edit this
 *             audience makes most and the one that is fastest when it is right.
 *   precise — only the part the eraser passed over, cutting the stroke and keeping the
 *             rest. The mode for a phrase-long slur with one bad end, where whole-stroke
 *             erase costs the whole slur. See `annot/erasePrecise.ts`.
 */
export type EraserMode = "stroke" | "precise";

/**
 * The tools the bar can offer — every `penRouting.AnnotTool`, `text` included.
 *
 * `text` was once palette-only, because free text needs a re-layout-proof anchor and a place to
 * type that is not under the keyboard, and only a fixed raster page (a scan) offered both. The
 * FROZEN engraving now offers the first (it is laid out once and zoomed by transform, so a pixel
 * anchor holds) and the score shells dock a composer panel clear of the keyboard for the second —
 * so the score readers pass `allowText` too. A surface that still wants it hidden omits the prop
 * and the button is not rendered, rather than rendered inert.
 */
export type PaletteTool = AnnotTool;

/**
 * Minimum tap target, in CSS pixels.
 *
 * Apple's HIG says 44; this is 48. The extra 4px is bought deliberately: these buttons are
 * pressed by someone whose other hand is holding a violin, often with the iPad at arm's length
 * on a stand rather than in the hand, and the cost of a mis-tap here is a stray mark on a part.
 */
export const TOUCH_TARGET_PX = 48;

/** Where the bar may sit — the geometry lives in `dockDrag`, the gesture in `useDockDrag`. */
export { DOCK_SIDES, DOCK_EDGES, DOCK_CORNERS, type DockSide } from "./dockDrag.ts";

/**
 * Which way the "put me away" chevron points when the bar is expanded in a corner:
 * at the corner it will fold back into. `ChevronDownIcon` draws a ⌄, so 0° is "down".
 */
const CORNER_CHEVRON_DEG: Record<DockCorner, number> = {
  topLeft: 135,
  topRight: -135,
  bottomLeft: 45,
  bottomRight: -45,
};

/**
 * The palette, grouped the way a player thinks about it.
 *
 * Two levels, and both are a pedagogy claim rather than a taxonomy. The SECTIONS are the two
 * hands plus the strings, because that is how a violinist classifies a marking before they
 * classify it any other way — "is this something my left hand does?" is answered before "is
 * this a number?". Inside a section the order is frequency-first: fingerings before positions
 * (a part carries ten fingerings for every position mark), bow direction before bow placement
 * (likewise). Alphabetical order would put `bowFrog` before `bowUp` and separate the two signs
 * that are always chosen between.
 */
export const STAMP_SECTIONS: {
  section: string;
  groups: { label: string; symbols: StampSymbol[] }[];
}[] = [
  {
    section: "Left hand",
    groups: [
      { label: "Fingering", symbols: ["finger0", "finger1", "finger2", "finger3", "finger4"] },
      { label: "Position", symbols: ["pos1", "pos2", "pos3", "pos4", "pos5", "pos6", "pos7"] },
    ],
  },
  {
    section: "Right hand",
    groups: [
      { label: "Bow", symbols: ["bowDown", "bowUp"] },
      { label: "Placement", symbols: ["bowTip", "bowFrog", "bowWhole", "bowUpper", "bowLower"] },
    ],
  },
  {
    section: "Strings",
    groups: [{ label: "String", symbols: ["sulG", "sulD", "sulA", "sulE"] }],
  },
  // The general-music tier. Ordered the way a part is read: how loud, how attacked, decorated,
  // played, shaped, then where to jump. Within a group, the common ones lead.
  {
    section: "Dynamics",
    groups: [
      { label: "Level", symbols: ["dynPPP", "dynPP", "dynP", "dynMP", "dynMF", "dynF", "dynFF", "dynFFF"] },
      { label: "Accented", symbols: ["dynFP", "dynSF", "dynSFZ", "dynFZ"] },
    ],
  },
  {
    section: "Articulation",
    groups: [
      { label: "Attack", symbols: ["artStaccato", "artStaccatiss", "artAccent", "artMarcato", "artTenuto"] },
      { label: "Held", symbols: ["artFermata"] },
    ],
  },
  {
    section: "Ornaments",
    groups: [{ label: "Ornament", symbols: ["ornTrill", "ornMordent", "ornMordentLow", "ornTurn"] }],
  },
  {
    section: "Technique",
    groups: [
      { label: "Bow", symbols: ["techPizz", "techArco"] },
      { label: "Left hand", symbols: ["techHarmonic", "techLHPizz"] },
    ],
  },
  {
    section: "Expression",
    groups: [
      { label: "Tempo", symbols: ["exprRit", "exprRall", "exprAccel", "exprATempo", "exprRubato"] },
      { label: "Shape", symbols: ["exprCresc", "exprDim", "exprPoco", "exprMolto"] },
      { label: "Character", symbols: ["exprDolce", "exprEspr", "exprLegato", "exprSim", "exprSempre", "exprSub"] },
    ],
  },
  {
    section: "Navigation",
    groups: [
      { label: "Repeats", symbols: ["navSegno", "navCoda", "navToCoda", "navDC", "navDS", "navFine"] },
      { label: "Register", symbols: ["navOttavaUp", "navOttavaDown"] },
      { label: "Pauses", symbols: ["navBreath", "navCaesura", "navGP"] },
    ],
  },
];

/**
 * Ink colours offered.
 *
 * Four, not a colour wheel. Marking a part is a convention-bound activity: red for what a
 * teacher told you (which is why `exportPdf.PEN_COLOR` is red and why it leads this list),
 * graphite for your own working marks, blue for bowings copied from another edition, green for
 * anything you are still deciding. A picker with 16M colours makes that convention harder to
 * keep, not easier, and would put a hue slider in a bar that has to be usable one-handed. If
 * Ken wants a fifth, it goes here.
 *
 * The HIGHLIGHTER is deliberately not on this list: it has one colour (`HIGHLIGHTER_COLOR`),
 * because a translucent band is only readable through in yellow, and a dark "highlighter" is
 * just a thick pen.
 */
export const INK_COLORS: { label: string; value: string }[] = [
  { label: "Teacher red", value: PEN_COLOR },
  { label: "Pencil", value: "#1f2937" },
  { label: "Blue", value: "#2563eb" },
  { label: "Green", value: "#16a34a" },
];

/**
 * Stroke widths, as MULTIPLES of the surface's own default width.
 *
 * A multiplier rather than an absolute size because the two surfaces measure ink in different
 * units — staff spaces on engraved notation, page-height fractions on a scan — and both have
 * already chosen a defensible default for each tool. Scaling that default keeps a "fine" pen
 * fine on both, where any absolute number would be right on one surface and wrong on the other.
 */
export const INK_WIDTH_SCALES: { label: string; scale: number }[] = [
  { label: "Fine", scale: 1 },
  { label: "Medium", scale: 1.8 },
  { label: "Bold", scale: 3 },
];

export interface StampPaletteProps {
  tool: PaletteTool;
  onToolChange: (tool: PaletteTool) => void;
  stampSymbol: StampSymbol;
  onStampChange: (symbol: StampSymbol) => void;
  inkColor: string;
  onInkColorChange: (color: string) => void;
  /**
   * Stroke width multiplier. OPTIONAL, and the control is only rendered when the surface can
   * honour it — `ScoreView`'s overlay currently fixes ink width per tool, and a width control
   * that silently did nothing there would be worse than no control at all.
   */
  inkWidthScale?: number;
  onInkWidthScaleChange?: (scale: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** See `PaletteTool`: only a fixed raster page can carry a text mark. */
  allowText?: boolean;
  /** Surface-specific trailing buttons (export a marked PDF, open the page-break editor). */
  extra?: ReactNode;
  /** Chrome hidden by a tap on the page. Kept MOUNTED so the open panel and tool survive. */
  hidden?: boolean;
  /**
   * Is the FINGER demoted to navigation right now — the Pencil writes, the finger pans/scrolls?
   * The INVERSE of the "Draw with finger" toggle this bar renders (`penMode` on ⇔ Draw-with-finger
   * off). See `penPresence.penMode`: the app can detect a Pencil arriving and never leaving, so the
   * default is set when the tools open, and from then on this is the user's own switch.
   */
  penMode?: boolean;
  /**
   * Extra clearance above the bottom edge, in px, for a surface that has something else docked
   * down there — the PDF reader's page filmstrip. Without it the bar floats on top of the strip
   * and each swallows the other's taps. The reader passes the CURRENT chrome state, so the bar
   * rides down into the freed space when the banners hide and back up when they return.
   */
  bottomInset?: number;
  /** Same, for the top edge — clearance under the reader's top bar when docked "top". */
  topInset?: number;
  /** Turn Pencil mode on/off. When absent the toggle is not rendered (a surface that does not
   *  manage pen mode should not show a control for it). */
  onPenModeChange?: (on: boolean) => void;
  /**
   * The pen's nib — ball or fountain — chosen in the pen dropdown. When `onPenStyleChange` is
   * absent the pen has no dropdown and is a plain ballpoint; a surface that cannot render a
   * pressure-varying stroke (only the raster reader can today) simply omits it.
   */
  penStyle?: PenStyle;
  onPenStyleChange?: (style: PenStyle) => void;
  /** The TAPE tool (opaque cover-up). Offered only where `onTapeColorChange` is supplied, i.e. the
   *  raster reader; its options — colour and the straight-line toggle — live in its dropdown. */
  tapeColor?: string;
  onTapeColorChange?: (color: string) => void;
  tapeStraight?: boolean;
  onTapeStraightChange?: (straight: boolean) => void;
  /**
   * What the eraser takes — whole strokes, or only what it passes over. When
   * `onEraserModeChange` is absent the eraser has no dropdown and stays the whole-stroke
   * one, so a surface that cannot cut strokes (it would have to accept marks being
   * REPLACED, not just removed) simply does not offer the choice.
   */
  eraserMode?: EraserMode;
  onEraserModeChange?: (mode: EraserMode) => void;
}

/** Does this armed tool tint its bar icon with the ink colour (so the bar answers "what will this
 *  draw?" without opening the panel)? The pen and highlighter do; a stamp/eraser/text do not. */
const inkTinted = (t: PaletteTool): boolean => t === "pen" || t === "fountain" || t === "highlighter";

export function StampPalette({
  tool,
  onToolChange,
  stampSymbol,
  onStampChange,
  inkColor,
  onInkColorChange,
  inkWidthScale,
  onInkWidthScaleChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  allowText = false,
  extra,
  hidden = false,
  penMode = false,
  onPenModeChange,
  bottomInset = 0,
  topInset = 0,
  penStyle = "ball",
  onPenStyleChange,
  tapeColor = TAPE_COLOR,
  onTapeColorChange,
  tapeStraight = false,
  onTapeStraightChange,
  eraserMode = "stroke",
  onEraserModeChange,
}: StampPaletteProps) {
  /** Which tool's dropdown is open, if any. Held rather than derived so the pen dropdown can stay
   *  open while you switch between ball and fountain inside it. Reset whenever the armed tool moves
   *  away from it, below, so it can never float over the wrong tool. */
  const [openFor, setOpenFor] = useState<PaletteTool | null>(null);

  /** The bar itself is the drag handle: press and drag it (no hold) to lift, drop it at any
   *  edge or corner. Lifting closes an open dropdown so the panel is not left floating at the
   *  old edge while the bar travels. */
  const { side, drag, startPress } = useDockDrag("bottom", () => setOpenFor(null));

  /**
   * Has a corner-parked bar been opened back up?
   *
   * A corner is a PARK, the way it is in Apple's Markup palette: the bar folds down to the one
   * tool that is armed, because the reason to fling it into a corner is to get a full-length
   * bar off the music. Tapping that button opens the bar again — in place, at the same corner,
   * because the bar is where the user put it and expanding by teleporting back to an edge would
   * undo the very thing they just asked for. The chevron at the corner end folds it away again.
   *
   * Any re-dock resets this: landing in a corner parks, landing on an edge is always full-length.
   */
  const [cornerOpen, setCornerOpen] = useState(false);
  useEffect(() => {
    setCornerOpen(false);
    setOpenFor(null);
  }, [side]);
  const parked = isCorner(side) && !cornerOpen;

  const isPen = tool === "pen" || tool === "fountain";
  const tapeOffered = onTapeColorChange != null;

  /** The tool the pen BUTTON arms, following the chosen nib. */
  const penTool: PaletteTool = penStyle === "fountain" ? "fountain" : "pen";

  /** Which dropdown a tool owns; `null` means the tool has none (a tap just arms it). */
  const panelFor = (t: PaletteTool): PaletteTool | null => {
    if (t === "stamp") return "stamp";
    if (t === "pen" || t === "fountain") return "pen";
    if (t === "highlighter") return "highlighter";
    if (t === "tape") return "tape";
    if (t === "eraser") return onEraserModeChange ? "eraser" : null;
    return null;
  };

  const openDropdown =
    openFor && (openFor === panelFor(tool) || (openFor === "pen" && isPen)) ? openFor : null;

  /** Tapping an unarmed tool arms it and opens its dropdown; tapping the armed one toggles it. */
  const pick = (next: PaletteTool): void => {
    const wasArmed = tool === next || (next === penTool && isPen);
    onToolChange(next);
    const panel = panelFor(next);
    setOpenFor(panel && !(wasArmed && openFor === panel) ? panel : null);
  };

  // opacity alone only hides it from EYES. The bar stays mounted on purpose (see
  // `hidden` above), so without this every tool button and the whole stamp grid
  // kept its place in the tab order and its voice in the screen reader while
  // invisible — and activating one arms a tool or drops a stamp on the score
  // with nothing on screen to explain it. `visibility` takes the subtree out of
  // both, stays mounted, and still fades: it transitions as a step that holds
  // "visible" until the opacity has finished.
  const dim = (base: CSSProperties): CSSProperties =>
    hidden ? { ...base, opacity: 0, pointerEvents: "none", visibility: "hidden" } : base;

  /** Preset dots + a custom-colour picker, the GoodNotes colour row. */
  const colourRow = (value: string, onChange: (c: string) => void): ReactNode => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
      {INK_COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          aria-label={c.label}
          title={c.label}
          aria-pressed={value.toLowerCase() === c.value.toLowerCase()}
          style={{ ...dotStyle(value.toLowerCase() === c.value.toLowerCase()), background: c.value }}
          onClick={() => onChange(c.value)}
        />
      ))}
      {/* The custom colour: a dashed ⊕ that opens the OS colour picker. The input is laid over the
          swatch, transparent, so the tap target and the visible affordance are the same element. */}
      <label style={{ ...dotStyle(false), position: "relative", overflow: "hidden" }} title="Custom colour">
        <span style={{ color: "#fff", display: "flex" }}>
          <AddColorIcon size={24} />
        </span>
        <input
          type="color"
          value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Custom colour"
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer" }}
        />
      </label>
    </div>
  );

  const widthRow = (): ReactNode =>
    onInkWidthScaleChange ? (
      <>
        <div style={groupLabelStyle}>Width</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {INK_WIDTH_SCALES.map((w) => (
            <button
              key={w.label}
              type="button"
              aria-label={w.label}
              aria-pressed={(inkWidthScale ?? 1) === w.scale}
              style={widthSwatchStyle((inkWidthScale ?? 1) === w.scale)}
              onClick={() => onInkWidthScaleChange(w.scale)}
            >
              {/* A line whose thickness previews the width, like GoodNotes. */}
              <span style={{ width: 26, height: Math.round(2 + w.scale * 2.2), borderRadius: 999, background: "currentColor" }} />
            </button>
          ))}
        </div>
      </>
    ) : null;

  /**
   * The face of one tool, drawn the way its own button draws it.
   *
   * Exists for the parked bar, which is nothing but this: the single icon that answers "what
   * will the next stroke be?" while the rest of the bar is folded away. Sourcing it here rather
   * than hard-coding a pen means the parked button follows the nib, the eraser mode and the
   * chosen stamp exactly as the full bar does.
   */
  const toolIcon = (t: PaletteTool): ReactNode => {
    switch (t) {
      case "pen":
      case "fountain":
        return penStyle === "fountain" ? <FountainPenIcon /> : <PenIcon />;
      case "highlighter":
        return <HighlighterIcon />;
      case "tape":
        return <TapeIcon />;
      case "stamp":
        return <StampGlyph symbol={stampSymbol} size={22} />;
      case "text":
        return <TextIcon />;
      case "eraser":
        return eraserMode === "precise" ? <EraserPreciseIcon /> : <EraserIcon />;
      default:
        return <HandIcon />;
    }
  };

  /** One tool button, optionally with a dropdown chevron. */
  const toolButton = (
    t: PaletteTool,
    label: string,
    icon: ReactNode,
    active: boolean,
    hasDropdown: boolean,
  ): ReactNode => (
    <button
      key={t}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      style={buttonStyle(active)}
      onClick={() => pick(t)}
    >
      <span style={{ color: active && inkTinted(t) ? inkColor : undefined, display: "flex", alignItems: "center", gap: 1 }}>
        {icon}
        {hasDropdown && <ChevronDownIcon size={12} strokeWidth={2.6} />}
      </span>
    </button>
  );

  /**
   * The "fold me away" chevron, shown only on a bar that is open in a corner.
   *
   * A corner-parked bar has to be re-openable and re-parkable, and dragging it out and back for
   * every mark would be absurd — so the open state carries one explicit control that folds it
   * to the armed tool again. It points AT its corner, and it sits at the corner end of the bar
   * (leading at a left corner, trailing at a right one) so the fold reads as a direction rather
   * than a mystery button.
   */
  const cornerSide = isCorner(side) ? side : null;
  const foldFirst = cornerSide === "topLeft" || cornerSide === "bottomLeft";
  const foldButton = cornerSide && (
    <button
      type="button"
      aria-label="Hide annotation tools"
      title="Hide annotation tools"
      aria-expanded
      style={buttonStyle(false)}
      onClick={() => {
        setCornerOpen(false);
        setOpenFor(null);
      }}
    >
      <span style={{ display: "flex", transform: `rotate(${CORNER_CHEVRON_DEG[cornerSide]}deg)` }}>
        <ChevronDownIcon size={20} strokeWidth={2.4} />
      </span>
    </button>
  );
  const foldAway = foldButton && (
    <>
      {foldFirst && foldButton}
      <span style={dividerStyle(side)} />
      {!foldFirst && foldButton}
    </>
  );

  return (
    <>
      {openDropdown === "stamp" && (
        <div style={dim(panelStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="group" aria-label="Stamps">
          {STAMP_SECTIONS.map((sec) => (
            <div key={sec.section} style={{ marginBottom: 10 }}>
              <div style={sectionStyle}>{sec.section}</div>
              {sec.groups.map((group) => (
                <div key={group.label} style={{ marginBottom: 6 }}>
                  <div style={groupLabelStyle}>{group.label}</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {group.symbols.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        aria-label={SYMBOL_NAMES[sym]}
                        title={SYMBOL_NAMES[sym]}
                        aria-pressed={stampSymbol === sym}
                        style={swatchStyle(stampSymbol === sym)}
                        onClick={() => {
                          onStampChange(sym);
                          onToolChange("stamp");
                          setOpenFor(null);
                        }}
                      >
                        <StampGlyph symbol={sym} size={26} />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {openDropdown === "pen" && (
        <div style={dim(panelStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="group" aria-label="Pen">
          {onPenStyleChange && (
            <>
              <div style={groupLabelStyle}>Pen</div>
              <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                {(
                  [
                    { style: "ball", label: "Ball pen", icon: <PenIcon size={22} /> },
                    { style: "fountain", label: "Fountain pen", icon: <FountainPenIcon size={22} /> },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.style}
                    type="button"
                    aria-label={o.label}
                    aria-pressed={penStyle === o.style}
                    style={{ ...optionStyle(penStyle === o.style), gap: 6 }}
                    onClick={() => {
                      onPenStyleChange(o.style);
                      onToolChange(o.style === "fountain" ? "fountain" : "pen");
                    }}
                  >
                    {o.icon}
                    {o.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div style={groupLabelStyle}>Colour</div>
          <div style={{ marginBottom: 10 }}>{colourRow(inkColor, onInkColorChange)}</div>
          {widthRow()}
        </div>
      )}

      {openDropdown === "highlighter" && (
        <div style={dim(panelStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="group" aria-label="Highlighter">
          {/* The highlighter has one fixed colour by design (a translucent band only reads through
              in yellow), so its dropdown is width alone. */}
          {widthRow() ?? <div style={groupLabelStyle}>Highlighter</div>}
        </div>
      )}

      {openDropdown === "tape" && (
        <div style={dim(panelStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="group" aria-label="Tape">
          <div style={groupLabelStyle}>Tape</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            <button
              type="button"
              aria-pressed={!tapeStraight}
              style={optionStyle(!tapeStraight)}
              onClick={() => onTapeStraightChange?.(false)}
            >
              Freeform
            </button>
            <button
              type="button"
              aria-pressed={tapeStraight}
              style={optionStyle(tapeStraight)}
              onClick={() => onTapeStraightChange?.(true)}
            >
              Straight
            </button>
          </div>
          <div style={groupLabelStyle}>Colour</div>
          <div style={{ marginBottom: 10 }}>{colourRow(tapeColor, (c) => onTapeColorChange?.(c))}</div>
          {widthRow()}
        </div>
      )}

      {openDropdown === "eraser" && (
        <div style={dim(panelStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="group" aria-label="Eraser">
          <div style={groupLabelStyle}>Eraser</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
            {(
              [
                { mode: "stroke", label: "Whole stroke", icon: <EraserIcon size={22} /> },
                { mode: "precise", label: "Precise", icon: <EraserPreciseIcon size={22} /> },
              ] as const
            ).map((o) => (
              <button
                key={o.mode}
                type="button"
                aria-label={o.label}
                aria-pressed={eraserMode === o.mode}
                style={{ ...optionStyle(eraserMode === o.mode), gap: 6 }}
                onClick={() => {
                  onEraserModeChange?.(o.mode);
                  onToolChange("eraser");
                }}
              >
                {o.icon}
                {o.label}
              </button>
            ))}
          </div>
          {/* One line, because the difference is not obvious from two eraser icons and the
              cost of picking the wrong one is a slur the user has to redraw. */}
          <div style={{ ...groupLabelStyle, opacity: 0.75, maxWidth: 220 }}>
            {eraserMode === "precise"
              ? "Rubs out only where you drag, cutting the stroke."
              : "Removes the whole stroke you touch."}
          </div>
        </div>
      )}

      <div
        style={dim(barStyle(side, bottomInset, topInset, drag))}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={startPress}
        role="toolbar"
      >
        {parked ? (
          /* Parked in a corner: the armed tool and nothing else. It is the "what will I draw?"
             read-out, the button that opens the bar back up, and — since the whole bar is the
             drag handle — the grip that flings it somewhere else, all in one 48px target. */
          <button
            type="button"
            aria-label="Show annotation tools"
            title="Show annotation tools"
            aria-expanded={false}
            style={buttonStyle(false)}
            onClick={() => setCornerOpen(true)}
          >
            <span style={{ color: inkTinted(tool) ? inkColor : undefined, display: "flex", alignItems: "center" }}>
              {toolIcon(tool)}
            </span>
          </button>
        ) : (
          <>
            {foldFirst && foldAway}
            {toolButton(penTool, "Pen", penStyle === "fountain" ? <FountainPenIcon /> : <PenIcon />, isPen, !!onPenStyleChange)}
            {toolButton("highlighter", "Highlighter", <HighlighterIcon />, tool === "highlighter", true)}
            {tapeOffered && toolButton("tape", "Tape", <TapeIcon />, tool === "tape", true)}
            {toolButton("stamp", "Stamp", <StampGlyph symbol={stampSymbol} size={22} />, tool === "stamp", true)}
            {allowText && toolButton("text", "Text", <TextIcon />, tool === "text", false)}
            {toolButton(
              "eraser",
              eraserMode === "precise" ? "Erase precisely" : "Erase",
              eraserMode === "precise" ? <EraserPreciseIcon /> : <EraserIcon />,
              tool === "eraser",
              !!onEraserModeChange,
            )}

            {/* The single "Draw with finger" toggle — GoodNotes' finger switch, and it replaces BOTH the
                old ✋ read tool and the ✐ Pencil-mode button. The Pencil ALWAYS draws; this decides only
                what the FINGER does. Highlighted: the finger draws too. Off: the finger navigates and
                only the Pencil writes. This is our `prefersPencilOnlyDrawing`, and like Apple's it is
                REMEMBERED device-wide: tapping it writes the preference the next tools-open reads back
                (see `penPresence`), so a user only ever has to say it once. Shown whenever the surface
                manages pen mode — it is the read/navigate switch even on a phone. */}
            {onPenModeChange && (
              <button
                type="button"
                aria-label={penMode ? "Draw with finger off" : "Draw with finger on"}
                title={
                  penMode
                    ? "Finger navigates — the Pencil writes. Tap to draw with the finger."
                    : "Finger draws. Tap so the finger navigates instead."
                }
                aria-pressed={!penMode}
                style={buttonStyle(!penMode)}
                onClick={() => onPenModeChange(!penMode)}
              >
                <HandIcon />
              </button>
            )}

            <span style={dividerStyle(side)} />

            <button type="button" aria-label="Undo" title="Undo" style={buttonStyle(false)} disabled={!canUndo} onClick={onUndo}>
              <UndoIcon size={22} />
            </button>
            <button type="button" aria-label="Redo" title="Redo" style={buttonStyle(false)} disabled={!canRedo} onClick={onRedo}>
              <RedoIcon size={22} />
            </button>

            {extra != null && (
              <>
                <span style={dividerStyle(side)} />
                {extra}
              </>
            )}
            {!foldFirst && foldAway}
          </>
        )}
      </div>
    </>
  );
}

/**
 * Font size for a text stamp, in unit-box fractions, chosen so the whole label sits inside the
 * button's viewBox — an outer `<svg>` clips at its edges, so "a tempo" and "sempre" have to be
 * set smaller than "3" or they lose their ends. The single digit stays large; the tiers shrink
 * as the abbreviation lengthens.
 */
function stampTextFontSize(len: number): number {
  if (len <= 1) return 0.8;
  if (len <= 2) return 0.5;
  if (len <= 3) return 0.42;
  if (len <= 4) return 0.34;
  if (len <= 6) return 0.26;
  return 0.2;
}

/**
 * The SVG elements for a `vector` stamp — the shared renderer behind the palette button, the
 * marked page (`PdfReader`) and the engraved overlay (`MarkOverlay`), so every surface draws
 * the identical fermata. `ox`/`oy`/`scale` place and size the unit-box art in the caller's own
 * coordinate space; `color` is a concrete colour on the page or `"currentColor"` on a button
 * that tints on selection. Painted strokes → fills → discs → rings, matching the canvas order.
 */
export function stampVectorNodes(
  art: Extract<StampArt, { kind: "vector" }>,
  ox: number,
  oy: number,
  scale: number,
  color: string,
  keyPrefix: string,
): ReactNode[] {
  const pts = (poly: { x: number; y: number }[]): string =>
    poly.map((p) => `${ox + p.x * scale},${oy + p.y * scale}`).join(" ");
  const strokeW = STAMP_STROKE_FRACTION * scale;
  const nodes: ReactNode[] = [];
  (art.strokes ?? []).forEach((s, i) =>
    nodes.push(
      <polyline
        key={`${keyPrefix}s${i}`}
        points={pts(s)}
        fill="none"
        stroke={color}
        strokeWidth={strokeW}
        strokeLinecap="round"
        strokeLinejoin="round"
      />,
    ),
  );
  (art.fills ?? []).forEach((f, i) =>
    nodes.push(<polygon key={`${keyPrefix}f${i}`} points={pts(f)} fill={color} stroke="none" />),
  );
  (art.discs ?? []).forEach((d, i) =>
    nodes.push(<circle key={`${keyPrefix}d${i}`} cx={ox + d.x * scale} cy={oy + d.y * scale} r={d.r * scale} fill={color} />),
  );
  (art.rings ?? []).forEach((rg, i) =>
    nodes.push(
      <circle
        key={`${keyPrefix}r${i}`}
        cx={ox + rg.x * scale}
        cy={oy + rg.y * scale}
        r={rg.r * scale}
        fill="none"
        stroke={color}
        strokeWidth={strokeW}
      />,
    ),
  );
  return nodes;
}

/**
 * One stamp drawn at UI size, from the same descriptors the page and the export use.
 *
 * `currentColor` throughout so a button can invert on selection without a second art table.
 *
 * `fit` picks which of two jobs the glyph is doing, and it only ever changes a TEXT stamp:
 *
 *   - `"button"` (the default) is a PICKER TILE. Every symbol has to sit legibly inside the same
 *     small square next to 74 others, so a long label is stepped down until it fits the unit box
 *     (`stampTextFontSize`) — "a tempo" set at "3"'s size would run out of its tile.
 *   - `"mark"` is what actually LANDS. `drawStamp` and `MarkShape` both set a text stamp at the
 *     full stamp height (`markFont(size)` / `fontSize={size}`) with no per-length step-down, so a
 *     preview claiming to show the mark must do the same. Rendered at button fit, the Pencil-hover
 *     preview of "a tempo" was a fifth of the height of the stamp it was previewing.
 *
 * Vector and poly art is identical either way: it is authored inside the unit box already.
 */
export function StampGlyph({
  symbol,
  size,
  fit = "button",
}: {
  symbol: StampSymbol;
  size: number;
  fit?: "button" | "mark";
}) {
  const art = STAMP_ART[symbol];
  if (!art) return null;
  return (
    <svg width={size} height={size} viewBox="-0.5 -0.5 1 1" aria-hidden style={{ display: "block", overflow: "visible" }}>
      {art.kind === "text" ? (
        <text
          x={0}
          y={0}
          fill="currentColor"
          fontFamily={MARK_FONT_FAMILY}
          // On a button the multi-character labels ("sul G", "a tempo") have to fit the same unit
          // box as "3"; as a mark they are set at the full stamp height, like the page draws them.
          fontSize={fit === "mark" ? 1 : stampTextFontSize(art.text.length)}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {art.text}
        </text>
      ) : art.kind === "poly" ? (
        <polyline
          points={art.points.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth={STAMP_STROKE_FRACTION}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        stampVectorNodes(art, 0, 0, 1, "currentColor", "g")
      )}
    </svg>
  );
}

/**
 * What each symbol is called out loud.
 *
 * The accessible name and the tooltip, and the reason the buttons are not labelled with their
 * enum keys: "bowUpper" is not what a violinist calls the upper half, and a screen reader
 * saying "sulG" instead of "sul G" is the kind of detail that makes an app feel like it was
 * written by someone who does not play.
 */
const SYMBOL_NAMES: Record<StampSymbol, string> = {
  finger0: "Open string",
  finger1: "First finger",
  finger2: "Second finger",
  finger3: "Third finger",
  finger4: "Fourth finger",
  pos1: "First position",
  pos2: "Second position",
  pos3: "Third position",
  pos4: "Fourth position",
  pos5: "Fifth position",
  pos6: "Sixth position",
  pos7: "Seventh position",
  bowDown: "Down bow",
  bowUp: "Up bow",
  bowTip: "At the point",
  bowFrog: "At the frog",
  bowWhole: "Whole bow",
  bowUpper: "Upper half",
  bowLower: "Lower half",
  sulG: "On the G string",
  sulD: "On the D string",
  sulA: "On the A string",
  sulE: "On the E string",
  dynPPP: "Pianississimo",
  dynPP: "Pianissimo",
  dynP: "Piano",
  dynMP: "Mezzo-piano",
  dynMF: "Mezzo-forte",
  dynF: "Forte",
  dynFF: "Fortissimo",
  dynFFF: "Fortississimo",
  dynFP: "Fortepiano",
  dynSF: "Sforzando",
  dynSFZ: "Sforzando (sfz)",
  dynFZ: "Forzando",
  artStaccato: "Staccato",
  artStaccatiss: "Staccatissimo",
  artAccent: "Accent",
  artMarcato: "Marcato",
  artTenuto: "Tenuto",
  artFermata: "Fermata",
  ornTrill: "Trill",
  ornMordent: "Mordent",
  ornMordentLow: "Lower mordent",
  ornTurn: "Turn",
  techPizz: "Pizzicato",
  techArco: "Arco",
  techHarmonic: "Harmonic",
  techLHPizz: "Left-hand pizzicato",
  exprRit: "Ritardando",
  exprRall: "Rallentando",
  exprAccel: "Accelerando",
  exprATempo: "A tempo",
  exprRubato: "Rubato",
  exprCresc: "Crescendo",
  exprDim: "Diminuendo",
  exprPoco: "Poco",
  exprMolto: "Molto",
  exprDolce: "Dolce",
  exprEspr: "Espressivo",
  exprLegato: "Legato",
  exprSim: "Simile",
  exprSempre: "Sempre",
  exprSub: "Subito",
  navSegno: "Segno",
  navCoda: "Coda",
  navToCoda: "To Coda",
  navDC: "Da capo",
  navDS: "Dal segno",
  navFine: "Fine",
  navOttavaUp: "Ottava (8va)",
  navOttavaDown: "Ottava bassa (8vb)",
  navBreath: "Breath mark",
  navCaesura: "Caesura",
  navGP: "Grand pause",
};

const EDGE = "calc(env(safe-area-inset-bottom, 0px) + 14px)";
const EDGE_TOP = "calc(env(safe-area-inset-top, 0px) + 14px)";
const EDGE_LEFT = "calc(env(safe-area-inset-left, 0px) + 14px)";
const EDGE_RIGHT = "calc(env(safe-area-inset-right, 0px) + 14px)";

/**
 * Where the bar sits for each dock side, with the reader's banner insets.
 *
 * `bottomInset`/`topInset` track the LIVE chrome (the filmstrip and the top bar), so the bar
 * slides down into the freed space when the banners hide and back up when they return — the
 * `transition` on the offsets is what makes that read as riding with them rather than teleporting.
 * A left/right dock turns the bar into a COLUMN pinned to the screen edge, centred vertically;
 * banner insets do not apply there (the side edges have no banner to clear).
 *
 * A CORNER is pinned on both axes and centred on neither — no `transform`, so it grows inward
 * from the corner it was dropped in. It still clears the top/bottom banner, because a corner is
 * on one of those edges too. Parked, it is one button wide and that is the point; opened, it is
 * the same row of tools running away from the corner into the page.
 */
const barPlacement = (side: DockSide, bottomInset: number, topInset: number): CSSProperties => {
  const top = { top: `calc(${EDGE_TOP} + ${topInset}px)` };
  const bottom = { bottom: `calc(${EDGE} + ${bottomInset}px)` };
  switch (side) {
    case "bottom":
      return { ...bottom, left: "50%", transform: "translateX(-50%)" };
    case "top":
      return { ...top, left: "50%", transform: "translateX(-50%)" };
    case "left":
      return { left: EDGE_LEFT, top: "50%", transform: "translateY(-50%)" };
    case "right":
      return { right: EDGE_RIGHT, top: "50%", transform: "translateY(-50%)" };
    case "topLeft":
      return { ...top, left: EDGE_LEFT };
    case "topRight":
      return { ...top, right: EDGE_RIGHT };
    case "bottomLeft":
      return { ...bottom, left: EDGE_LEFT };
    case "bottomRight":
      return { ...bottom, right: EDGE_RIGHT };
  }
};

const barStyle = (
  side: DockSide,
  bottomInset = 0,
  topInset = 0,
  drag: { dx: number; dy: number } | null = null,
): CSSProperties => {
  const placement = barPlacement(side, bottomInset, topInset);
  return {
    position: "absolute",
    ...placement,
    zIndex: 1002,
    display: "flex",
    flexDirection: isVerticalSide(side) ? "column" : "row",
    alignItems: "center",
    gap: 4,
    padding: isVerticalSide(side) ? "8px 6px" : "6px 8px",
    borderRadius: 999,
    background: "rgba(0,0,0,.78)",
    ...(isVerticalSide(side)
      ? { maxHeight: "92vh", overflowY: "auto" }
      : { maxWidth: "96vw", overflowX: "auto" }),
    transition: "opacity .2s, visibility .2s, top .25s, bottom .25s",
    // Lifted for a drag: ride with the finger from the docked spot, visibly raised, with the
    // dock transition off so tracking is 1:1 rather than eased. The scale + shadow is the
    // "you have grabbed it" cue that answers the lift haptic.
    ...(drag && {
      transform: `${placement.transform ?? ""} translate(${drag.dx}px, ${drag.dy}px) scale(1.03)`,
      boxShadow: "0 8px 28px rgba(0,0,0,.5)",
      transition: "opacity .2s, visibility .2s",
    }),
  };
};

/**
 * The panel opens on the far side of the bar from its edge, so the bar is never covered.
 *
 * From a corner it opens inward along the SHORT axis — below a top corner, above a bottom one —
 * and stays flush with the corner's own flank, so the panel and the bar read as one stack rather
 * than a panel that wandered off to the middle of the screen.
 */
const panelStyle = (side: DockSide, bottomInset = 0, topInset = 0): CSSProperties => {
  const clear = TOUCH_TARGET_PX + 18;
  const below = { top: `calc(${EDGE_TOP} + ${clear + topInset}px)` };
  const above = { bottom: `calc(${EDGE} + ${clear + bottomInset}px)` };
  const place: CSSProperties =
    side === "bottom"
      ? { ...above, left: "50%", transform: "translateX(-50%)" }
      : side === "top"
        ? { ...below, left: "50%", transform: "translateX(-50%)" }
        : side === "left"
          ? { left: `calc(${EDGE_LEFT} + ${clear}px)`, top: "50%", transform: "translateY(-50%)" }
          : side === "right"
            ? { right: `calc(${EDGE_RIGHT} + ${clear}px)`, top: "50%", transform: "translateY(-50%)" }
            : side === "topLeft"
              ? { ...below, left: EDGE_LEFT }
              : side === "topRight"
                ? { ...below, right: EDGE_RIGHT }
                : side === "bottomLeft"
                  ? { ...above, left: EDGE_LEFT }
                  : { ...above, right: EDGE_RIGHT };
  return {
    position: "absolute",
    ...place,
    zIndex: 1002,
    maxWidth: "96vw",
    maxHeight: "52vh",
    overflowY: "auto",
    padding: "12px 14px",
    borderRadius: 14,
    background: "rgba(0,0,0,.86)",
    color: "#fff",
    transition: "opacity .2s, visibility .2s, top .25s, bottom .25s",
  };
};

const buttonStyle = (on: boolean): CSSProperties => ({
  minWidth: TOUCH_TARGET_PX,
  height: TOUCH_TARGET_PX,
  padding: "0 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: on ? "#fff" : "transparent",
  color: on ? "#111" : "#fff",
  fontSize: 17, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

const swatchStyle = (on: boolean): CSSProperties => ({
  width: TOUCH_TARGET_PX,
  height: TOUCH_TARGET_PX,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  border: on ? "2px solid #fff" : "1px solid rgba(255,255,255,.28)",
  background: on ? "rgba(255,255,255,.18)" : "transparent",
  color: "#fff",
  cursor: "pointer",
  flex: "0 0 auto",
});

const dividerStyle = (side: DockSide): CSSProperties => ({
  ...(isVerticalSide(side) ? { width: 24, height: 1 } : { width: 1, height: 24 }),
  background: "rgba(255,255,255,.25)",
  flex: "0 0 auto",
});

/** A round colour dot in the picker row — selected gets a white ring. */
const dotStyle = (on: boolean): CSSProperties => ({
  width: 34,
  height: 34,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: on ? "2px solid #fff" : "1px solid rgba(255,255,255,.28)",
  boxShadow: on ? "0 0 0 2px rgba(0,0,0,.6)" : "none",
  cursor: "pointer",
  flex: "0 0 auto",
  padding: 0,
});

/** A width preview swatch — a pill whose height shows the stroke thickness. */
const widthSwatchStyle = (on: boolean): CSSProperties => ({
  minWidth: 44,
  height: 40,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  border: on ? "2px solid #fff" : "1px solid rgba(255,255,255,.28)",
  background: on ? "rgba(255,255,255,.18)" : "transparent",
  color: "#fff",
  cursor: "pointer",
  flex: "0 0 auto",
});

/** A labelled option button inside a dropdown (pen type, tape shape). */
const optionStyle = (on: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  height: 40,
  padding: "0 12px",
  borderRadius: 10,
  border: on ? "2px solid #fff" : "1px solid rgba(255,255,255,.28)",
  background: on ? "rgba(255,255,255,.18)" : "transparent",
  color: "#fff",
  fontSize: "0.875rem",
  cursor: "pointer",
  flex: "0 0 auto",
});

const sectionStyle: CSSProperties = {
  fontSize: "0.75rem",
  fontWeight: 700,
  letterSpacing: ".08em",
  textTransform: "uppercase",
  opacity: 0.85,
  marginBottom: 4,
};

const groupLabelStyle: CSSProperties = {
  fontSize: "0.6875rem",
  opacity: 0.6,
  marginBottom: 4,
};
