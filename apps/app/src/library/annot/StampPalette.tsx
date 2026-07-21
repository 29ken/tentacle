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
import { MARK_FONT_FAMILY, PEN_COLOR, STAMP_ART, STAMP_STROKE_FRACTION } from "./exportPdf.ts";
import type { StampSymbol } from "./types.ts";
import { selectToolOffered, type AnnotTool } from "../layout/penRouting.ts";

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

/** Where the bar may sit. Ordered as the toggle cycles. */
export const DOCK_SIDES = ["bottom", "top"] as const;
export type DockSide = (typeof DOCK_SIDES)[number];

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
   * and each swallows the other's taps.
   */
  bottomInset?: number;
  /** Turn Pencil mode on/off. When absent the toggle is not rendered (a surface that does not
   *  manage pen mode should not show a control for it). */
  onPenModeChange?: (on: boolean) => void;
}

/**
 * Tool buttons, in the order they appear. `select` leads because reading is the resting state
 * for a finger-only user — but it is REMOVED from the bar the moment a Pencil is seen (see
 * `penMode` / `selectToolOffered`), because then navigation is automatic and a read button is
 * dead weight that only strands the Pencil out of writing. Turning the Pencil toggle OFF brings it
 * straight back — that is the whole point of the toggle.
 */
const TOOLS: { tool: PaletteTool; label: string; glyph: string }[] = [
  { tool: "select", label: "Read", glyph: "✋" },
  { tool: "stamp", label: "Stamp", glyph: "✎" },
  { tool: "pen", label: "Pen", glyph: "🖊" },
  { tool: "highlighter", label: "Highlight", glyph: "▬" },
  { tool: "text", label: "Text", glyph: "T" },
  { tool: "eraser", label: "Erase", glyph: "⌫" },
];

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
}: StampPaletteProps) {
  const [panel, setPanel] = useState<"none" | "stamps" | "ink">("none");
  const [side, setSide] = useState<DockSide>("bottom");

  const inking = tool === "pen" || tool === "highlighter";
  /**
   * Which panel is on screen — DERIVED, not stored.
   *
   * The ink panel only makes sense while an ink tool is armed, and the stamp grid only while
   * the stamp tool is. Deriving that from `tool` means switching tools closes the wrong panel
   * for free; storing it would need an effect to chase every tool change, and an effect that
   * closes a panel is a frame of a colour picker floating over notation.
   */
  const openPanel: "none" | "stamps" | "ink" =
    panel === "stamps" && tool === "stamp" ? "stamps" : panel === "ink" && inking ? "ink" : "none";

  /** Tapping the armed tool again toggles its panel; tapping a different tool arms it. */
  const pick = (next: PaletteTool): void => {
    const wasArmed = tool === next;
    onToolChange(next);
    if (next === "stamp") setPanel(wasArmed && panel === "stamps" ? "none" : "stamps");
    else if (next === "pen" || next === "highlighter") {
      setPanel(wasArmed && panel === "ink" ? "none" : "ink");
    } else setPanel("none");
  };

  const dim = (base: CSSProperties): CSSProperties =>
    hidden ? { ...base, opacity: 0, pointerEvents: "none" } : base;

  return (
    <>
      {openPanel !== "none" && (
        <div
          style={dim(panelStyle(side, bottomInset))}
          onClick={(e) => e.stopPropagation()}
          role="group"
          aria-label={openPanel === "stamps" ? "Stamps" : "Ink"}
        >
          {openPanel === "stamps"
            ? STAMP_SECTIONS.map((sec) => (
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
                              setPanel("none");
                            }}
                          >
                            <StampGlyph symbol={sym} size={26} />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))
            : (
              <>
                <div style={groupLabelStyle}>Colour</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                  {INK_COLORS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      aria-label={c.label}
                      title={c.label}
                      aria-pressed={inkColor === c.value}
                      style={{ ...swatchStyle(inkColor === c.value), background: c.value }}
                      onClick={() => onInkColorChange(c.value)}
                    />
                  ))}
                </div>
                {onInkWidthScaleChange && (
                  <>
                    <div style={groupLabelStyle}>Width</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {INK_WIDTH_SCALES.map((w) => (
                        <button
                          key={w.label}
                          type="button"
                          aria-label={w.label}
                          aria-pressed={(inkWidthScale ?? 1) === w.scale}
                          style={{
                            ...swatchStyle((inkWidthScale ?? 1) === w.scale),
                            width: "auto",
                            padding: "0 14px",
                            fontSize: 14,
                          }}
                          onClick={() => onInkWidthScaleChange(w.scale)}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
        </div>
      )}

      <div style={dim(barStyle(side, bottomInset))} onClick={(e) => e.stopPropagation()} role="toolbar">
        {TOOLS.filter(
          (t) =>
            // `text` only on a raster page; `select` only while there is no Pencil to make
            // navigation automatic.
            (t.tool !== "text" || allowText) && (t.tool !== "select" || selectToolOffered(penMode)),
        ).map((t) => (
          <button
            key={t.tool}
            type="button"
            aria-label={t.label}
            title={t.label}
            aria-pressed={tool === t.tool}
            style={buttonStyle(tool === t.tool)}
            onClick={() => pick(t.tool)}
          >
            {t.tool === "stamp" ? (
              <StampGlyph symbol={stampSymbol} size={22} />
            ) : t.tool === "pen" || t.tool === "highlighter" ? (
              // The ink tools carry the chosen colour, so the bar answers "what will this
              // draw?" without opening the panel.
              <span style={{ color: tool === t.tool ? inkColor : "#fff" }}>{t.glyph}</span>
            ) : (
              t.glyph
            )}
          </button>
        ))}

        {/*
          THE PENCIL TOGGLE. Only rendered once a Pencil has actually been seen — before that
          there is no Pencil to be in a mode about, and an inert switch would just be one more
          thing to wonder at.

          It exists because the detection is one-sided. A WKWebView learns a Pencil is present the
          only way it can — a `pen` pointer arrives — and there is no event, anywhere, for the
          Pencil being put down, going flat or disconnecting. So the app auto-arms Pencil mode (the
          half it CAN know) and hands the other half to the person holding the thing: switch it off
          and the finger draws again, ✋ reappears, and the reader stops treating every touch as a
          palm. Before this, one Pencil contact demoted the finger for the whole session across
          every document, with the read tool removed — so putting the Pencil down left no way to
          annotate at all short of relaunching the app.
        */}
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

        <span style={dividerStyle} />

        <button
          type="button"
          aria-label="Undo"
          title="Undo"
          style={buttonStyle(false)}
          disabled={!canUndo}
          onClick={onUndo}
        >
          ↶
        </button>
        <button
          type="button"
          aria-label="Redo"
          title="Redo"
          style={buttonStyle(false)}
          disabled={!canRedo}
          onClick={onRedo}
        >
          ↷
        </button>

        <span style={dividerStyle} />

        <button
          type="button"
          aria-label={side === "bottom" ? "Move tools to the top" : "Move tools to the bottom"}
          title="Move the tool bar off the music"
          style={buttonStyle(false)}
          onClick={() => setSide((s) => (s === "bottom" ? "top" : "bottom"))}
        >
          {side === "bottom" ? "↑" : "↓"}
        </button>

        {extra != null && (
          <>
            <span style={dividerStyle} />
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

const barStyle = (side: DockSide, bottomInset = 0): CSSProperties => ({
  position: "absolute",
  ...(side === "bottom" ? { bottom: `calc(${EDGE} + ${bottomInset}px)` } : { top: EDGE_TOP }),
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1002,
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "6px 8px",
  borderRadius: 999,
  background: "rgba(0,0,0,.78)",
  maxWidth: "96vw",
  transition: "opacity .2s",
});

/** The panel opens on the far side of the bar from the edge, so the bar is never covered. */
const panelStyle = (side: DockSide, bottomInset = 0): CSSProperties => ({
  position: "absolute",
  ...(side === "bottom"
    ? { bottom: `calc(${EDGE} + ${TOUCH_TARGET_PX + 18 + bottomInset}px)` }
    : { top: `calc(${EDGE_TOP} + ${TOUCH_TARGET_PX + 18}px)` }),
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1002,
  maxWidth: "96vw",
  maxHeight: "52vh",
  overflowY: "auto",
  padding: "12px 14px",
  borderRadius: 14,
  background: "rgba(0,0,0,.86)",
  color: "#fff",
  transition: "opacity .2s",
});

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

const dividerStyle: CSSProperties = {
  width: 1,
  height: 24,
  background: "rgba(255,255,255,.25)",
  flex: "0 0 auto",
};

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
