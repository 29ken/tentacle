/**
 * The tuner for someone who doesn't know how to tune yet.
 *
 * The meter says "−32¢", which is the right answer for a player who already
 * knows what to do with it and no answer at all for a beginner. This one shows
 * the WHOLE INSTRUMENT instead, drawn to its real shape in the player's own
 * view (their G on the left): the scroll with its volute ears, the pegbox with
 * the pegs where they actually sit, the fingerboard, the hourglass body with
 * its f-holes, the bridge, and the tailpiece — with the fine tuners on it
 * whenever the player says their instrument has them. One picture, both ends,
 * so a peg correction lights the top and a fine-tuner correction lights the
 * bottom of the same instrument they're holding, with the string highlighted
 * the whole way between.
 *
 * Direction is drawn, not spoken, for pegs: a curved arrow beside the head —
 * up-and-over to tighten, down to loosen, mirrored per side. A fine tuner is a
 * screw, so its arrow is circular and its words say "to the right" (guide.ts
 * has the full argument for why pegs never get a rotation named).
 *
 * Peg positions are the real ones. Sorted low→high the slots are bottom-left,
 * top-left, top-right, bottom-right — on a violin that's G bottom-left, D
 * top-left, A top-right, E bottom-right. The same rule places viola, cello and
 * bass correctly from their own strings.
 */
import type { CSSProperties } from "react";
import type { StringInstrument } from "../state/useInstrument.ts";
import { IN_TUNE_CENTS, guidance, stringLabel, type TuneGuidance } from "./guide.ts";

const PRIMARY = "var(--md-sys-color-primary, #7ad0a8)";
const WOOD = "#8a5a28";
const WOOD_EDGE = "#5b3618";
const CHANNEL = "#241509";
const EBONY = "#17110c";
const METAL = "#94a0a9";
const STRING = "#cbd5dc";
const IDLE_PEG = "#3a3430";
const BRIDGE = "#d8c9a8";

export function GuidedTune({
  instrument,
  /** The string being tuned — auto-picked from what's heard, or tapped. */
  target,
  onPickString,
  /** Cents off `target`, or null when nothing is being heard. */
  cents,
  listening,
  /** Whether this instrument has fine tuners (the player's own toggle). */
  fineTuners,
  onToggleFineTuners,
}: {
  instrument: StringInstrument;
  target: { name: string; midi: number };
  onPickString: (midi: number) => void;
  cents: number | null;
  listening: boolean;
  fineTuners: boolean;
  onToggleFineTuners: (on: boolean) => void;
}) {
  // A double bass tunes with geared machine heads — there are no separate fine
  // tuners to offer, so the toggle disappears rather than asking a question
  // that has no answer on their instrument.
  const hasFineTuners = fineTuners && instrument.id !== "bass";
  const g: TuneGuidance | null =
    cents == null ? null : guidance(cents, target.name, hasFineTuners);
  const inTune = g?.action === "in-tune";
  const strings = [...instrument.strings].sort((a, b) => a.midi - b.midi);

  return (
    <div style={{ marginTop: 4 }}>
      {/* The instruction, before any number. It's what they came for. */}
      <p
        style={{
          textAlign: "center",
          fontSize: "1.05rem",
          fontWeight: 700,
          margin: "0 0 10px",
          minHeight: "1.4em",
          color: inTune ? PRIMARY : undefined,
        }}
        role="status"
        aria-live="polite"
      >
        {!listening
          ? "Tap Start, then play one open string"
          : g
            ? g.label
            : `Play your open ${stringLabel(target.name)} string`}
      </p>

      {/* Which string. Tapping wins over the auto-pick — an instrument far
          enough out that nothing can be guessed is exactly when they need it. */}
      <div style={chipRow}>
        {strings.map((s) => {
          const on = s.midi === target.midi;
          return (
            <button
              key={s.name}
              type="button"
              onClick={() => onPickString(s.midi)}
              aria-pressed={on}
              aria-label={`Tune the ${stringLabel(s.name)} string`}
              style={{ ...chip, ...(on ? chipOn : null) }}
            >
              {stringLabel(s.name)}
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", justifyContent: "center", margin: "8px 0 4px" }}>
        <Violin
          strings={strings}
          targetMidi={target.midi}
          action={g == null || g.action === "in-tune" ? null : g.action}
          tool={g?.tool ?? null}
          fineTuners={hasFineTuners}
        />
      </div>

      {/* How far out, under the picture rather than instead of it. */}
      <div style={barWrap} aria-hidden="true">
        <span style={barTrack}>
          <span style={barCentre} />
          {cents != null && (
            <span
              style={{
                ...barDot,
                left: `${50 + Math.max(-50, Math.min(50, cents))}%`,
                background: inTune ? PRIMARY : "var(--danger, #e5484d)",
              }}
            />
          )}
        </span>
      </div>
      <p className="hint" style={{ textAlign: "center", margin: "6px 0 0" }}>
        {cents == null
          ? " "
          : Math.abs(cents) <= IN_TUNE_CENTS
            ? "In tune"
            : `${Math.abs(Math.round(cents))} cents ${cents < 0 ? "flat" : "sharp"}`}
      </p>

      {instrument.id !== "bass" && (
        <label
          className="hint"
          style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            gap: 7,
            margin: "10px 0 0",
            fontSize: "0.85rem",
          }}
        >
          <input
            type="checkbox"
            checked={fineTuners}
            onChange={(e) => onToggleFineTuners(e.target.checked)}
          />
          My instrument has fine tuners
        </label>
      )}
    </div>
  );
}

/* ── The instrument, whole, in the player's own view ──────────────────────── */

/** Peg slots for strings sorted low→high: [bottom-left, top-left, top-right,
 *  bottom-right] — the real arrangement on all four instruments. */
const PEG_SLOTS = [
  { headX: 58, y: 122, side: "left" as const },
  { headX: 62, y: 86, side: "left" as const },
  { headX: 178, y: 86, side: "right" as const },
  { headX: 182, y: 122, side: "right" as const },
];

/** String x at the nut, left→right in the player's view = low→high. */
const NUT_X = [111, 117, 123, 129];
/** String x crossing the bridge — wider, as on the instrument. */
const BRIDGE_X = [105, 115, 125, 135];
/** Where each string anchors on the tailpiece (or its fine tuner). */
const TAIL_X = [102, 114, 126, 138];
const BRIDGE_Y = 402;
const TAIL_Y = 456;

function Violin({
  strings,
  targetMidi,
  action,
  tool,
  fineTuners,
}: {
  strings: { name: string; midi: number }[];
  targetMidi: number;
  action: "tighten" | "loosen" | null;
  tool: "peg" | "fine-tuner" | null;
  fineTuners: boolean;
}) {
  return (
    <svg
      width={250}
      height={572}
      viewBox="0 0 240 552"
      role="img"
      aria-label="Your instrument, front on: the pegs at the top, the fine tuners on the tailpiece"
    >
      {/* ── Pegbox first, so the scroll's ears overhang it as they really do. ── */}
      <path d="M 100 60 L 140 60 L 136 150 L 104 150 Z" fill={WOOD} />
      <path d="M 108 64 L 132 64 L 129 148 L 111 148 Z" fill={CHANNEL} />

      {/* ── Scroll, front view. From the front you see the volute's stacked
             TURNS, not its eyes (those face sideways): a rounded tip, two
             winding tiers each wider than the last, and the broad ears at the
             bottom overhanging the pegbox cheeks. A centre ridge and a ledge
             at each step read as the spiral winding outward. ── */}
      <path
        d="M 120 4
           C 127 4 131 9 131 14
           L 131 18
           L 124 20
           C 134 21 139 26 139 33
           L 139 37
           L 130 39
           C 143 40 148 46 148 55
           L 148 58
           C 148 64 143 67 136 67
           L 104 67
           C 97 67 92 64 92 58
           L 92 55
           C 92 46 97 40 110 39
           L 101 37
           L 101 33
           C 101 26 106 21 116 20
           L 109 18
           L 109 14
           C 109 9 113 4 120 4 Z"
        fill={WOOD}
        stroke={WOOD_EDGE}
        strokeWidth={1.5}
      />
      {/* The winding, read as crisp ledges where each turn steps out, plus the
          centre ridge of the spiral's spine. */}
      <g stroke={WOOD_EDGE} strokeWidth={2} opacity={0.8} strokeLinecap="round">
        <line x1={109} y1={19} x2={131} y2={19} />
        <line x1={101} y1={38} x2={139} y2={38} />
      </g>
      <line x1={120} y1={7} x2={120} y2={64} stroke={WOOD_EDGE} strokeWidth={3} opacity={0.5} />

      {/* Pegs (under the strings, so the string passes over its peg). */}
      {strings.map((s, i) => (
        <PegHead
          key={s.name}
          name={s.name}
          slot={PEG_SLOTS[i] ?? PEG_SLOTS[0]}
          on={s.midi === targetMidi}
          action={s.midi === targetMidi && tool === "peg" ? action : null}
        />
      ))}

      {/* Strings inside the pegbox: peg shaft → nut. */}
      {strings.map((s, i) => {
        const slot = PEG_SLOTS[i] ?? PEG_SLOTS[0];
        const on = s.midi === targetMidi;
        const shaftX = slot.side === "left" ? 108 : 132;
        return (
          <line
            key={s.name}
            x1={shaftX}
            y1={slot.y}
            x2={NUT_X[i] ?? 120}
            y2={150}
            stroke={on ? PRIMARY : STRING}
            strokeWidth={on ? 2.6 : 1.3}
          />
        );
      })}

      {/* ── Body: upper bout, waist, lower bout — the hourglass that makes it
             read as a violin and not a lollipop. Drawn before the fingerboard
             so the board overlays it, as on the instrument. ── */}
      <path
        d="M 120 236
           C 152 236 178 246 190 268
           C 200 286 200 306 188 322
           C 174 334 168 344 167 358
           C 166 372 168 384 176 394
           C 186 402 202 410 208 430
           C 216 452 216 484 204 508
           C 192 532 160 546 120 546
           C 80 546 48 532 36 508
           C 24 484 24 452 32 430
           C 38 410 54 402 64 394
           C 72 384 74 372 73 358
           C 72 344 66 334 52 322
           C 40 306 40 286 50 268
           C 62 246 88 236 120 236 Z"
        fill={WOOD}
        stroke={WOOD_EDGE}
        strokeWidth={2.5}
      />

      {/* f-holes, flanking the bridge. */}
      <g stroke={CHANNEL} strokeWidth={4.5} strokeLinecap="round" fill="none">
        <path d="M 158 352 C 150 372 152 396 162 424" />
        <path d="M 82 352 C 90 372 88 396 78 424" />
      </g>
      <g fill={CHANNEL}>
        <circle cx={157} cy={349} r={4.5} />
        <circle cx={163} cy={427} r={4.5} />
        <circle cx={83} cy={349} r={4.5} />
        <circle cx={77} cy={427} r={4.5} />
      </g>

      {/* Neck + fingerboard, widening toward the body, over the top of it. */}
      <rect x={102} y={148} width={36} height={6} rx={2} fill="#d8cfc0" />
      <path d="M 103 154 L 137 154 L 144 336 Q 120 346 96 336 Z" fill={EBONY} />

      {/* Bridge, holding the strings off the belly. */}
      <path d="M 100 422 L 140 422 L 136 402 L 104 402 Z" fill={BRIDGE} />

      {/* Chin rest, tucked in beside the tailpiece on the lower right. */}
      <ellipse cx={172} cy={506} rx={33} ry={24} fill={EBONY} stroke="#2c2620" strokeWidth={1.5} />
      <ellipse cx={174} cy={504} rx={22} ry={15} fill="none" stroke="#332c25" strokeWidth={2} />

      {/* Tailpiece — and the fine tuners, whenever the player has them. */}
      <path d="M 96 446 L 144 446 L 134 522 Q 120 534 106 522 Z" fill={EBONY} />
      <line x1={120} y1={528} x2={120} y2={546} stroke={EBONY} strokeWidth={5} />
      {fineTuners &&
        strings.map((s, i) => {
          const on = s.midi === targetMidi;
          const x = TAIL_X[i] ?? 120;
          return (
            <g key={s.name}>
              <circle cx={x} cy={TAIL_Y} r={5.5} fill={on ? PRIMARY : METAL} />
              <rect x={x - 1} y={TAIL_Y - 8} width={2} height={8} fill={METAL} opacity={0.8} />
            </g>
          );
        })}

      {/* ── Strings, full length: nut → bridge → tailpiece. The one being tuned
             is lit the whole way, so peg connects to string connects to fine
             tuner on one instrument. ── */}
      {strings.map((s, i) => {
        const on = s.midi === targetMidi;
        const anchorY = fineTuners ? TAIL_Y - 5 : 448;
        return (
          <polyline
            key={s.name}
            points={`${NUT_X[i] ?? 120},150 ${BRIDGE_X[i] ?? 120},${BRIDGE_Y} ${TAIL_X[i] ?? 120},${anchorY}`}
            fill="none"
            stroke={on ? PRIMARY : STRING}
            strokeWidth={on ? 2.6 : 1.3}
          />
        );
      })}

      {/* A fine tuner is a centimetre of screw on a whole instrument — too
          small for its rotation arrow to read at this scale. So the screw gets
          a magnifier: a zoom circle beside the tailpiece showing it large, with
          the arrow around it, tethered to the real one. Clockwise raises. */}
      {fineTuners &&
        tool === "fine-tuner" &&
        action &&
        strings.map((s, i) =>
          s.midi === targetMidi ? (
            <FineTunerInset
              key={s.name}
              screwX={TAIL_X[i] ?? 120}
              screwY={TAIL_Y}
              letter={stringLabel(s.name)}
              clockwise={action === "tighten"}
            />
          ) : null,
        )}
    </svg>
  );
}

function PegHead({
  name,
  slot,
  on,
  action,
}: {
  name: string;
  slot: { headX: number; y: number; side: "left" | "right" };
  on: boolean;
  action: "tighten" | "loosen" | null;
}) {
  const { headX, y, side } = slot;
  const boxEdge = side === "left" ? 108 : 132;
  return (
    <g>
      {/* Shaft from the head through the pegbox wall. */}
      <rect
        x={Math.min(headX, boxEdge)}
        y={y - 3.5}
        width={Math.abs(boxEdge - headX)}
        height={7}
        rx={3}
        fill={on ? PRIMARY : IDLE_PEG}
      />
      {/* The head the player actually grabs — ebony, oval, as on the instrument. */}
      <ellipse
        cx={headX}
        cy={y}
        rx={15}
        ry={12}
        fill={on ? PRIMARY : IDLE_PEG}
        stroke={on ? "none" : "#4c443e"}
        strokeWidth={1.5}
      />
      <text
        x={headX}
        y={y + 4.5}
        textAnchor="middle"
        fontSize={12.5}
        fontWeight={700}
        fill={on ? "#08231a" : "#cfd6da"}
      >
        {stringLabel(name)}
      </text>
      {action && <TurnArrow headX={headX} y={y} side={side} action={action} />}
    </g>
  );
}

/**
 * Which way the peg goes, drawn beside its head: an arc sweeping up-and-over to
 * tighten (raise the pitch), down-and-under to loosen — the reference gesture
 * every beginner method uses. Mirrored for left-side pegs so the arc always
 * curls over the head it belongs to.
 */
function TurnArrow({
  headX,
  y,
  side,
  action,
}: {
  headX: number;
  y: number;
  side: "left" | "right";
  action: "tighten" | "loosen";
}) {
  const dir = side === "right" ? 1 : -1;
  const x = headX + dir * 26; // the arc sits just outside the head
  const up = action === "tighten";
  const y1 = up ? y + 22 : y - 22;
  const y2 = up ? y - 22 : y + 22;
  const path = `M ${x} ${y1} Q ${x + dir * 17} ${y} ${x} ${y2}`;
  // Arrowhead: a solid triangle continuing the arc's direction of travel.
  const tip = up ? y2 - 7 : y2 + 7;
  const back = up ? y2 + 5 : y2 - 5;
  return (
    <g aria-hidden="true">
      <path d={path} fill="none" stroke={PRIMARY} strokeWidth={5} strokeLinecap="round" />
      <polygon
        points={`${x + dir * 2},${tip} ${x - 8},${back} ${x + 8},${back}`}
        fill={PRIMARY}
      />
    </g>
  );
}

/**
 * The magnified fine tuner: a zoom circle to the side of the tailpiece with the
 * screw drawn large, its letter, and the rotation arrow around it — tethered to
 * the real screw so it reads as "this one, closer up".
 */
function FineTunerInset({
  screwX,
  screwY,
  letter,
  clockwise,
}: {
  screwX: number;
  screwY: number;
  letter: string;
  clockwise: boolean;
}) {
  // The inset sits bottom-LEFT — the chin rest owns the lower right — and the
  // tether line reaches whichever screw it magnifies.
  const cx = 44;
  const cy = 452;
  const r = 38;
  const sr = 13; // the magnified screw
  const ar = 24; // the rotation arc
  const d = clockwise
    ? `M ${cx - ar} ${cy + 10} A ${ar} ${ar} 0 1 1 ${cx + ar} ${cy + 10}`
    : `M ${cx + ar} ${cy + 10} A ${ar} ${ar} 0 1 0 ${cx - ar} ${cy + 10}`;
  const tipX = clockwise ? cx + ar : cx - ar;
  const lean = clockwise ? 9 : -9;
  return (
    <g aria-hidden="true">
      {/* Tether from the real screw to the magnifier. */}
      <line
        x1={screwX}
        y1={screwY}
        x2={cx + r - 4}
        y2={cy - 12}
        stroke={PRIMARY}
        strokeWidth={1.5}
        strokeDasharray="3 3"
      />
      {/* The zoom circle. */}
      <circle cx={cx} cy={cy} r={r} fill="#101418" stroke={PRIMARY} strokeWidth={2} />
      {/* The screw, large: barrel, prong, letter. */}
      <circle cx={cx} cy={cy} r={sr} fill={METAL} />
      <rect x={cx - 2} y={cy - sr - 7} width={4} height={9} rx={1.5} fill={METAL} />
      <text
        x={cx}
        y={cy + 4.5}
        textAnchor="middle"
        fontSize={12}
        fontWeight={700}
        fill="#101418"
      >
        {letter}
      </text>
      {/* Which way it turns. */}
      <path d={d} fill="none" stroke={PRIMARY} strokeWidth={5} strokeLinecap="round" />
      <polygon
        points={`${tipX},${cy + 20} ${tipX - lean},${cy + 6} ${tipX + lean * 0.6},${cy + 6}`}
        fill={PRIMARY}
      />
    </g>
  );
}

/* ── Shared bits ──────────────────────────────────────────────────────────── */

const chipRow: CSSProperties = { display: "flex", justifyContent: "center", gap: 10 };
const chip: CSSProperties = {
  width: 46,
  height: 46,
  borderRadius: "50%",
  border: "1px solid var(--md-sys-color-outline-variant, #3a4048)",
  background: "var(--md-sys-color-surface-container-high, #1c2126)",
  color: "inherit",
  fontSize: "1.05rem",
  fontWeight: 700,
};
const chipOn: CSSProperties = {
  background: PRIMARY,
  color: "var(--md-sys-color-on-primary, #08231a)",
  borderColor: "transparent",
};
const barWrap: CSSProperties = { padding: "0 4px" };
const barTrack: CSSProperties = {
  position: "relative",
  display: "block",
  height: 10,
  borderRadius: 5,
  background: "var(--md-sys-color-surface-container-high, #1c2126)",
};
const barCentre: CSSProperties = {
  position: "absolute",
  left: "50%",
  top: -3,
  width: 2,
  height: 16,
  background: "var(--md-sys-color-outline-variant, #3a4048)",
};
const barDot: CSSProperties = {
  position: "absolute",
  top: -3,
  width: 16,
  height: 16,
  marginLeft: -8,
  borderRadius: "50%",
};
