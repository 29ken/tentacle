/**
 * The annotation tool bar and the violin stamp palette — one component, two very different
 * surfaces underneath it.
 *
 * WHY IT IS SHARED. `PdfReader` marks a raster scan and `ScoreView` marks engraved notation;
 * their anchors, their coordinate spaces and their storage are entirely different, and the
 * marks they produce are different objects. What is IDENTICAL is the vocabulary — the same 23
 * violin symbols, the same pen/highlighter/eraser, the same undo — and the muscle memory that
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
 *   - The bar DOCKS, and the dock can be flipped top/bottom (`DOCK_SIDES`), because a fixed
 *     bottom bar sits exactly on top of the last system of a page — which is statistically the
 *     passage being marked, since that is where a page's music runs out.
 *   - The stamp grid opens as a PANEL over the sheet and closes on pick. A permanently visible
 *     23-symbol grid would eat a third of the screen; a nested menu would cost two taps per
 *     mark. One tap to open, one to pick, and the bar remembers the pick so a run of the same
 *     fingering is one tap each.
 *
 * Per project policy this is functional chrome, not decorative: no animation, no theming beyond
 * what is needed for the marks to read against a white page and a grey reader background.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { MARK_FONT_FAMILY, PEN_COLOR, STAMP_ART, STAMP_STROKE_FRACTION, TAPE_COLOR } from "./exportPdf.ts";
import type { StampSymbol } from "./types.ts";
import { selectToolOffered, type AnnotTool } from "../layout/penRouting.ts";
import {
  AddColorIcon,
  ChevronIcon,
  EraserIcon,
  FountainIcon,
  HighlighterIcon,
  PenIcon,
  RedoIcon,
  TapeIcon,
  TextIcon,
  UndoIcon,
} from "./ToolIcons.tsx";

/** Which nib the pen button draws with — chosen in the pen's dropdown. */
export type PenStyle = "ball" | "fountain";

/**
 * The tools the bar can offer.
 *
 * A superset of `penRouting.AnnotTool` by exactly one member: `text`. Free text is only
 * placeable on a surface with a stable pixel page (a scan), because a text mark on engraved
 * notation needs a re-layout-proof anchor and a place to type that is not under the keyboard —
 * so `ScoreView` passes `allowText={false}` and the button is not rendered rather than being
 * rendered inert. Everything else routes straight through `penRouting.routePointer`.
 */
export type PaletteTool = AnnotTool | "text";

/**
 * Minimum tap target, in CSS pixels.
 *
 * Apple's HIG says 44; this is 48. The extra 4px is bought deliberately: these buttons are
 * pressed by someone whose other hand is holding a violin, often with the iPad at arm's length
 * on a stand rather than in the hand, and the cost of a mis-tap here is a stray mark on a part.
 */
export const TOUCH_TARGET_PX = 48;

/** Where the bar may sit. Ordered as the dock button cycles: round the four edges. */
export const DOCK_SIDES = ["bottom", "top", "left", "right"] as const;
export type DockSide = (typeof DOCK_SIDES)[number];

const isVertical = (side: DockSide): boolean => side === "left" || side === "right";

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
   * Has a Pencil touched this surface this session? Drives ONE thing: whether the ✋ read tool
   * is offered. Once a Pencil is in the room the finger navigates on its own (palm rejection,
   * see `penRouting.routePointer`), so a manual read mode is a dead button and is dropped —
   * matching GoodNotes/Newzik. Before that (a phone, or an iPad the Pencil has not touched) the
   * finger is the only pointer and the button is the only way to switch between drawing and
   * scrolling, so it stays. The container guarantees the armed tool is never the now-hidden
   * `select` (it switches to a writer the instant the Pencil is first seen), so this can hide
   * the button without ever leaving the bar with no live tool.
   */
  penSeen?: boolean;
  /**
   * Is the Pencil the writing tool right now? Drives whether the ✋ read tool is offered, and is
   * the state of the Pencil toggle itself. See `penPresence.penMode` for why this is separate from
   * `penSeen` — in one line: the app can detect a Pencil ARRIVING and can never detect it leaving,
   * so the user gets a switch.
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
}

/**
 * Tool buttons, in the order they appear. `select` leads because reading is the resting state
 * for a finger-only user — but it is REMOVED from the bar the moment a Pencil is seen (see
 * `penMode` / `selectToolOffered`), because then navigation is automatic and a read button is
 * dead weight that only strands the Pencil out of writing. Turning the Pencil toggle OFF brings it
 * straight back — that is the whole point of the toggle.
 */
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
  penSeen = false,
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
}: StampPaletteProps) {
  const [side, setSide] = useState<DockSide>("bottom");
  /** Which tool's dropdown is open, if any. Held rather than derived so the pen dropdown can stay
   *  open while you switch between ball and fountain inside it. Reset whenever the armed tool moves
   *  away from it, below, so it can never float over the wrong tool. */
  const [openFor, setOpenFor] = useState<PaletteTool | null>(null);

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

  const dim = (base: CSSProperties): CSSProperties =>
    hidden ? { ...base, opacity: 0, pointerEvents: "none" } : base;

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
        {hasDropdown && <ChevronIcon />}
      </span>
    </button>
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
                    { style: "fountain", label: "Fountain pen", icon: <FountainIcon size={22} /> },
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

      <div style={dim(barStyle(side, bottomInset, topInset))} onClick={(e) => e.stopPropagation()} role="toolbar">
        {selectToolOffered(penMode) &&
          toolButton("select", "Read", <span style={{ fontSize: 18 }}>✋</span>, tool === "select", false)}
        {toolButton(penTool, "Pen", penStyle === "fountain" ? <FountainIcon /> : <PenIcon />, isPen, !!onPenStyleChange)}
        {toolButton("highlighter", "Highlighter", <HighlighterIcon />, tool === "highlighter", true)}
        {tapeOffered && toolButton("tape", "Tape", <TapeIcon />, tool === "tape", true)}
        {toolButton("stamp", "Stamp", <StampGlyph symbol={stampSymbol} size={22} />, tool === "stamp", true)}
        {allowText && toolButton("text", "Text", <TextIcon />, tool === "text", false)}
        {toolButton("eraser", "Erase", <EraserIcon />, tool === "eraser", false)}

        {penSeen && onPenModeChange && (
          <button
            type="button"
            aria-label={penMode ? "Apple Pencil mode on" : "Apple Pencil mode off"}
            title={penMode ? "Pencil writes, finger navigates" : "Finger writes"}
            aria-pressed={penMode}
            style={buttonStyle(penMode)}
            onClick={() => onPenModeChange(!penMode)}
          >
            ✐
          </button>
        )}

        <span style={dividerStyle(side)} />

        <button type="button" aria-label="Undo" title="Undo" style={buttonStyle(false)} disabled={!canUndo} onClick={onUndo}>
          <UndoIcon size={22} />
        </button>
        <button type="button" aria-label="Redo" title="Redo" style={buttonStyle(false)} disabled={!canRedo} onClick={onRedo}>
          <RedoIcon size={22} />
        </button>

        <span style={dividerStyle(side)} />

        <button
          type="button"
          aria-label={`Move tools to the ${DOCK_SIDES[(DOCK_SIDES.indexOf(side) + 1) % DOCK_SIDES.length]}`}
          title="Move the tool bar off the music"
          style={buttonStyle(false)}
          onClick={() => setSide((s) => DOCK_SIDES[(DOCK_SIDES.indexOf(s) + 1) % DOCK_SIDES.length] as DockSide)}
        >
          {/* The arrow points where the bar will GO next: bottom→top→left→right→bottom. */}
          {side === "bottom" ? "↑" : side === "top" ? "←" : side === "left" ? "→" : "↓"}
        </button>

        {extra != null && (
          <>
            <span style={dividerStyle(side)} />
            {extra}
          </>
        )}
      </div>
    </>
  );
}

/**
 * One stamp drawn at UI size, from the same descriptors the page and the export use.
 *
 * `currentColor` throughout so a button can invert on selection without a second art table.
 */
export function StampGlyph({ symbol, size }: { symbol: StampSymbol; size: number }) {
  const art = STAMP_ART[symbol];
  if (!art) return null;
  return (
    <svg width={size} height={size} viewBox="-0.5 -0.5 1 1" aria-hidden style={{ display: "block" }}>
      {art.kind === "text" ? (
        <text
          x={0}
          y={0}
          fill="currentColor"
          fontFamily={MARK_FONT_FAMILY}
          // The multi-character labels ("sul G", "VII") have to fit the same unit box as "3".
          fontSize={art.text.length > 3 ? 0.32 : art.text.length > 1 ? 0.5 : 0.8}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {art.text}
        </text>
      ) : (
        <polyline
          points={art.points.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth={STAMP_STROKE_FRACTION}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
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
 */
const barPlacement = (side: DockSide, bottomInset: number, topInset: number): CSSProperties => {
  switch (side) {
    case "bottom":
      return { bottom: `calc(${EDGE} + ${bottomInset}px)`, left: "50%", transform: "translateX(-50%)" };
    case "top":
      return { top: `calc(${EDGE_TOP} + ${topInset}px)`, left: "50%", transform: "translateX(-50%)" };
    case "left":
      return { left: EDGE_LEFT, top: "50%", transform: "translateY(-50%)" };
    case "right":
      return { right: EDGE_RIGHT, top: "50%", transform: "translateY(-50%)" };
  }
};

const barStyle = (side: DockSide, bottomInset = 0, topInset = 0): CSSProperties => ({
  position: "absolute",
  ...barPlacement(side, bottomInset, topInset),
  zIndex: 1002,
  display: "flex",
  flexDirection: isVertical(side) ? "column" : "row",
  alignItems: "center",
  gap: 4,
  padding: isVertical(side) ? "8px 6px" : "6px 8px",
  borderRadius: 999,
  background: "rgba(0,0,0,.78)",
  ...(isVertical(side)
    ? { maxHeight: "92vh", overflowY: "auto" }
    : { maxWidth: "96vw", overflowX: "auto" }),
  transition: "opacity .2s, top .25s, bottom .25s",
});

/** The panel opens on the far side of the bar from its edge, so the bar is never covered. */
const panelStyle = (side: DockSide, bottomInset = 0, topInset = 0): CSSProperties => {
  const clear = TOUCH_TARGET_PX + 18;
  const place: CSSProperties =
    side === "bottom"
      ? { bottom: `calc(${EDGE} + ${clear + bottomInset}px)`, left: "50%", transform: "translateX(-50%)" }
      : side === "top"
        ? { top: `calc(${EDGE_TOP} + ${clear + topInset}px)`, left: "50%", transform: "translateX(-50%)" }
        : side === "left"
          ? { left: `calc(${EDGE_LEFT} + ${clear}px)`, top: "50%", transform: "translateY(-50%)" }
          : { right: `calc(${EDGE_RIGHT} + ${clear}px)`, top: "50%", transform: "translateY(-50%)" };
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
    transition: "opacity .2s, top .25s, bottom .25s",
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
  fontSize: 17,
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
  ...(isVertical(side) ? { width: 24, height: 1 } : { width: 1, height: 24 }),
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
  fontSize: 14,
  cursor: "pointer",
  flex: "0 0 auto",
});

const sectionStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: ".08em",
  textTransform: "uppercase",
  opacity: 0.85,
  marginBottom: 4,
};

const groupLabelStyle: CSSProperties = {
  fontSize: 11,
  opacity: 0.6,
  marginBottom: 4,
};
