/**
 * The tuner for someone who doesn't know how to tune yet.
 *
 * The meter says "−32¢", which is the right answer for a player who already
 * knows what to do with it and no answer at all for a beginner. This one draws
 * the TWO ENDS THEY TOUCH instead, in the player's own view (their lowest
 * string on the left): the scroll and pegbox with the pegs where they actually
 * sit at the top, the bridge, tailpiece and fine tuners at the bottom, and
 * open space where the body would be.
 *
 * The MIDDLE is what's left out — the long stretch of neck and upper body that
 * carries no control. This screen serves violin, viola, cello and double bass,
 * and that stretch is both the part that differs most between them and the
 * part nobody adjusts, so drawing it would be wrong for three players in four
 * while pushing the controls off a phone. What's kept is drawn whole: the
 * lower bout really is under the bridge and tailpiece, so it's there, cut off
 * where the picture stops rather than deleted.
 *
 * The strings are cropped through the gap too, fading out below the
 * fingerboard and back in over the belly. Running them across unbroken made
 * one implausible instrument with an impossibly short body; cropping them
 * makes two honest crops of a real one. The string being tuned stays lit at
 * both ends, which is what carries peg → string → fine tuner across the cut.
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

// The meter tuner's own status green (styles.css --grade-*), so the guided one
// agrees with it, follows the theme, and turns blue under colour-blind mode.
const PRIMARY = "var(--grade-green)";
const DANGER = "var(--grade-red)";
const ON_PRIMARY = "#08231a"; // ink on a filled green pill, dark either way
const WOOD = "#8a5a28";
const WOOD_EDGE = "#5b3618";
const CHANNEL = "#241509";
const EBONY = "#17110c";
// Ebony is within a few points of the dark theme's own surface, and with the
// body gone there is no wood behind it to read against. One mid tone does both
// grounds: it lifts the part off black, and outlines it on paper.
const EBONY_EDGE = "#4b4139";
const METAL = "#94a0a9";
// Mid steel rather than near-white: the strings have to read on the paper
// theme too, where a pale grey line all but vanished.
const STRING = "#a7b2ba";
const IDLE_PEG = "#3a3430";
const BRIDGE = "#d8c9a8";
const BRIDGE_EDGE = "#8d7a55";

export function GuidedTune({
  instrument,
  /** The string being tuned — auto-picked from what's heard, or tapped. */
  target,
  onPickString,
  /** Cents off `target`, or null when nothing is being heard. */
  cents,
  listening,
  /** Mic permission/warm-up in flight (there is no Start button — the mic
   *  opens with the view, so !listening means starting or failed). */
  starting,
  /** Whether this instrument has fine tuners (the player's own toggle). */
  fineTuners,
  onToggleFineTuners,
}: {
  instrument: StringInstrument;
  target: { name: string; midi: number };
  onPickString: (midi: number) => void;
  cents: number | null;
  listening: boolean;
  starting?: boolean;
  fineTuners: boolean;
  onToggleFineTuners: (on: boolean) => void;
}) {
  // A double bass tunes with geared machine heads — there are no separate fine
  // tuners to offer, so the toggle disappears rather than asking a question
  // that has no answer on their instrument.
  const hasFineTuners = fineTuners && instrument.id !== "bass";
  // A violin E is steel and virtually always carries a fine tuner — many won't
  // hold tune from the peg at all — so it keeps one even with the toggle off.
  // Violin-only: a bass's LOWEST string is also lettered E (see guide.ts).
  const eAlways = instrument.id === "violin";
  const g: TuneGuidance | null =
    cents == null ? null : guidance(cents, target.name, hasFineTuners, eAlways);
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
          ? starting
            ? "Starting the mic…"
            : "Mic unavailable — allow microphone access in Settings"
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
        <TuningEnds
          instrumentName={instrument.name}
          strings={strings}
          targetMidi={target.midi}
          action={g == null || g.action === "in-tune" ? null : g.action}
          tool={g?.tool ?? null}
          fineTuners={hasFineTuners}
          eAlways={eAlways}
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
                background: inTune ? PRIMARY : DANGER,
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

/* ── The two ends they actually touch, in the player's own view ─────────── */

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
/** Where the fingerboard stub fades out — the top half ends here. */
const BOARD_END = 184;
/** Where the lower bout is cut, at the C-bout corners. The corners are the
 *  violin's signature, so the cut goes ABOVE them: crop at the waist instead
 *  and what's left is a pear, not an instrument. */
const BODY_TOP = 212;
/** Where each string sits on the bridge's arched top: the arc `M 103 293
 *  Q 120 287 137 293` sampled at each BRIDGE_X. A flat line left the outer
 *  two visibly floating over the curve. */
const BRIDGE_TOP = [292.3, 290.3, 290.3, 292.3];
const TAIL_TOP = 336;
const TAIL_Y = 346;
const BODY_BOTTOM = 436;

function TuningEnds({
  instrumentName,
  strings,
  targetMidi,
  action,
  tool,
  fineTuners,
  eAlways,
}: {
  instrumentName: string;
  strings: { name: string; midi: number }[];
  targetMidi: number;
  action: "tighten" | "loosen" | null;
  tool: "peg" | "fine-tuner" | null;
  fineTuners: boolean;
  /** The violin's E keeps its fine tuner even with the toggle off. */
  eAlways: boolean;
}) {
  const hasScrew = (i: number) =>
    fineTuners || (eAlways && stringLabel(strings[i]?.name ?? "") === "E");
  return (
    <svg
      width={250}
      height={462}
      viewBox="0 0 240 444"
      role="img"
      aria-label={`Your ${instrumentName}: the pegs at the top, the fine tuners on the tailpiece below`}
    >
      <defs>
        <linearGradient id="scrollWood" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#9a6a33" />
          <stop offset="55%" stopColor={WOOD} />
          <stop offset="100%" stopColor="#6e401c" />
        </linearGradient>
        {/* Varnish: warm across the belly, deepening toward the ribs. */}
        <radialGradient id="bodyWood" cx="50%" cy="46%" r="78%">
          <stop offset="0%" stopColor="#a06c37" />
          <stop offset="62%" stopColor={WOOD} />
          <stop offset="100%" stopColor="#74461e" />
        </radialGradient>
        {/* Quartered maple, lighter along the arch, deeper into the feet. */}
        <linearGradient id="bridgeWood" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f0e6cd" />
          <stop offset="45%" stopColor={BRIDGE} />
          <stop offset="100%" stopColor="#b5a47e" />
        </linearGradient>
        {/* The fingerboard doesn't stop, it runs out of picture — so its stub
            fades rather than ending on a hard edge that would read as a cut.
            A mask, not a gradient fill, so the outline fades with the fill. */}
        <linearGradient id="boardFadeRamp" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff" />
          <stop offset="40%" stopColor="#fff" />
          <stop offset="100%" stopColor="#000" />
        </linearGradient>
        <mask id="boardFade">
          <rect
            x={94}
            y={148}
            width={52}
            height={BOARD_END - 148}
            fill="url(#boardFadeRamp)"
          />
        </mask>
        {/* The strings are cut where the instrument is: out below the
            fingerboard, back in as the belly appears. */}
        <linearGradient id="stringFadeRamp" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff" />
          <stop offset="10%" stopColor="#fff" />
          <stop offset="15%" stopColor="#000" />
          <stop offset="22%" stopColor="#000" />
          <stop offset="27%" stopColor="#fff" />
          <stop offset="100%" stopColor="#fff" />
        </linearGradient>
        <mask id="stringFade">
          <rect x={0} y={140} width={240} height={300} fill="url(#stringFadeRamp)" />
        </mask>
      </defs>

      {/* ── TOP: the scroll, the pegbox, and the four pegs. ── */}

      {/* Pegbox first, so the scroll's ears overhang it as they really do. */}
      <path d="M 100 60 L 140 60 L 136 150 L 104 150 Z" fill={WOOD} />
      <path d="M 108 64 L 132 64 L 129 148 L 111 148 Z" fill={CHANNEL} />

      {/* Scroll, copied from the reference construction: two pairs of angular
          side fins (the volute's turns seen edge-on — upper pair narrower,
          lower pair wider), a central column with a rounded top that flares
          downward IN FRONT of the fins, and a rounded foot wider than the
          pegbox. The fins sit behind the column — a shade darker, each with a
          shadowed underside so the turns read as wound wood, not flat tabs. */}
      <g fill="#7c4e21">
        <path d="M 120 14 L 146 18 Q 152 19 152 24 L 152 26 Q 152 31 146 31 L 120 31 Z" />
        <path d="M 120 14 L 94 18 Q 88 19 88 24 L 88 26 Q 88 31 94 31 L 120 31 Z" />
        <path d="M 120 33 L 149 37 Q 155 38 155 44 L 155 46 Q 155 52 149 52 L 120 52 Z" />
        <path d="M 120 33 L 91 37 Q 85 38 85 44 L 85 46 Q 85 52 91 52 L 120 52 Z" />
      </g>
      <g stroke={WOOD_EDGE} strokeWidth={2} opacity={0.5} strokeLinecap="round">
        <line x1={96} y1={29.5} x2={116} y2={29.5} />
        <line x1={124} y1={29.5} x2={144} y2={29.5} />
        <line x1={93} y1={50.5} x2={116} y2={50.5} />
        <line x1={124} y1={50.5} x2={147} y2={50.5} />
      </g>
      {/* The column: rounded top, flaring down over the fins. */}
      <path
        d="M 109 9
           Q 109 2 116 2
           L 124 2
           Q 131 2 131 9
           C 132 25 136 43 141 60
           L 99 60
           C 104 43 108 25 109 9 Z"
        fill="url(#scrollWood)"
        stroke={WOOD_EDGE}
        strokeWidth={2}
      />
      {/* Grain following the flare of the column. */}
      <g stroke={WOOD_EDGE} fill="none" strokeWidth={1.3} opacity={0.4}>
        <path d="M 115 8 C 115 25 117 42 119 58" />
        <path d="M 125 8 C 125 25 123 42 121 58" />
        <path d="M 120 5 C 120 24 120 42 120 58" />
      </g>
      {/* The foot, wider than the pegbox it sits on. */}
      <rect x={91} y={54} width={58} height={13} rx={6.5} fill={WOOD} />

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

      {/* Strings inside the pegbox: peg shaft → nut. Never cropped — this is
          the half of the picture a peg instruction points at. */}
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

      {/* Nut, and a stub of fingerboard that fades out into the gap. */}
      <rect x={102} y={148} width={36} height={6} rx={2} fill="#d8cfc0" />
      <g mask="url(#boardFade)">
        <path
          d={`M 103 154 L 137 154 L 139 ${BOARD_END} L 101 ${BOARD_END} Z`}
          fill={EBONY}
          stroke={EBONY_EDGE}
          strokeWidth={1.4}
        />
      </g>

      {/* ── BOTTOM: the lower bout, and everything standing on it. ── */}

      {/* The belly really is under the bridge and the tailpiece, so it's drawn.
          The cut is a clean edge across the C-bout corners rather than a fade:
          those corners are what say "violin" instead of "gourd", and a fade
          soft enough to hide the join swallows them. */}
      <path
        d={`M 188 ${BODY_TOP}
            C 174 224 168 234 167 248
            C 166 262 168 274 176 284
            C 186 292 202 300 208 320
            C 216 342 216 374 204 398
            C 192 422 160 ${BODY_BOTTOM} 120 ${BODY_BOTTOM}
            C 80 ${BODY_BOTTOM} 48 422 36 398
            C 24 374 24 342 32 320
            C 38 300 54 292 64 284
            C 72 274 74 262 73 248
            C 72 234 66 224 52 ${BODY_TOP} Z`}
        fill="url(#bodyWood)"
        stroke={WOOD_EDGE}
        strokeWidth={2.5}
        strokeLinejoin="round"
      />
      {/* f-holes, BRACKETING the bridge feet — on a real violin the notches are
          about as far apart as the bridge is wide, and that is what places the
          bridge for a player without a word of copy. Flung out toward the ribs
          (where they were) they read as decoration on a lute. Upper eye small,
          lower eye larger, as they are cut. */}
      <g stroke={CHANNEL} strokeWidth={4.5} strokeLinecap="round" fill="none">
        <path d="M 146 260 C 140 280 141 304 148 329" />
        <path d="M 94 260 C 100 280 99 304 92 329" />
      </g>
      <g fill={CHANNEL}>
        <circle cx={145} cy={257} r={3.8} />
        <circle cx={149} cy={332} r={5} />
        <circle cx={95} cy={257} r={3.8} />
        <circle cx={91} cy={332} r={5} />
      </g>

      {/* The bridge, cut the way a real one is: arched top, shoulder notches,
          and the tall narrow arch between its legs — 44 units against a
          192-unit lower bout, near the real 1:5. Earlier this carried the
          kidneys and the heart too; at 44px two round holes over a wide arch
          read as eyes over a mouth, so what survives is the silhouette that
          only a bridge has. Texture is the quartered-maple ramp plus the
          highlight along the chamfered top edge. */}
      <path
        d="M 103 293
           Q 120 287 137 293
           L 140 299
           L 133 305
           L 138 313
           L 142 324
           L 131 324
           C 131 316 128 309 124 306
           C 122 305 118 305 116 306
           C 112 309 109 316 109 324
           L 98 324
           L 102 313
           L 107 305
           L 100 299 Z"
        fill="url(#bridgeWood)"
        stroke={BRIDGE_EDGE}
        strokeWidth={1.1}
        strokeLinejoin="round"
      />
      <path
        d="M 105 296 Q 120 290.5 135 296"
        fill="none"
        stroke="#fff6e2"
        strokeWidth={1.2}
        opacity={0.55}
        strokeLinecap="round"
      />

      {/* Tailpiece, tail gut, end button — and the fine tuners, whenever the
          player has them. */}
      <path
        d={`M 96 ${TAIL_TOP} L 144 ${TAIL_TOP} L 134 412 Q 120 424 106 412 Z`}
        fill={EBONY}
        stroke={EBONY_EDGE}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
      <line x1={120} y1={420} x2={120} y2={433} stroke={EBONY_EDGE} strokeWidth={5} />
      <ellipse
        cx={120}
        cy={435}
        rx={5}
        ry={4}
        fill={EBONY}
        stroke={EBONY_EDGE}
        strokeWidth={1.2}
      />
      {strings.map((s, i) => {
        if (!hasScrew(i)) return null;
        const on = s.midi === targetMidi;
        const x = TAIL_X[i] ?? 120;
        return (
          <g key={s.name}>
            <circle cx={x} cy={TAIL_Y} r={5.5} fill={on ? PRIMARY : METAL} />
            <rect x={x - 1} y={TAIL_Y - 8} width={2} height={8} fill={METAL} opacity={0.8} />
          </g>
        );
      })}

      {/* ── Strings, cropped through the middle: nut → bridge → tailpiece,
             with the run between the fingerboard and the belly masked away.
             The one being tuned is lit on both sides of the cut, which is what
             ties the peg to its fine tuner. ── */}
      <g mask="url(#stringFade)">
        {strings.map((s, i) => {
          const on = s.midi === targetMidi;
          const anchorY = hasScrew(i) ? TAIL_Y - 5 : TAIL_TOP + 2;
          return (
            <polyline
              key={s.name}
              points={`${NUT_X[i] ?? 120},150 ${BRIDGE_X[i] ?? 120},${BRIDGE_TOP[i] ?? 293} ${TAIL_X[i] ?? 120},${anchorY}`}
              fill="none"
              stroke={on ? PRIMARY : STRING}
              strokeWidth={on ? 2.6 : 1.3}
            />
          );
        })}
      </g>

      {/* A fine tuner is a centimetre of screw on a whole instrument — too
          small for its rotation arrow to read at this scale. So the screw gets
          a magnifier: a zoom circle beside the tailpiece showing it large, with
          the arrow around it, tethered to the real one. Clockwise raises. */}
      {tool === "fine-tuner" &&
        action &&
        strings.map((s, i) =>
          s.midi === targetMidi && hasScrew(i) ? (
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
        fill={on ? ON_PRIMARY : "#cfd6da"}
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
  // The inset sits to the LEFT of the tailpiece, overlapping the lower bout
  // the way a real magnifier held over the instrument would, and the tether
  // line reaches whichever screw it magnifies.
  const cx = 44;
  const cy = 356;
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
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="var(--md-surface-container-highest)"
        stroke={PRIMARY}
        strokeWidth={2}
      />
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
  border: "1px solid var(--md-outline-variant)",
  background: "var(--md-surface-container-high)",
  color: "inherit",
  fontSize: "1.05rem",
  fontWeight: 700,
};
const chipOn: CSSProperties = {
  background: PRIMARY,
  color: ON_PRIMARY,
  borderColor: "transparent",
};
const barWrap: CSSProperties = { padding: "0 4px" };
const barTrack: CSSProperties = {
  position: "relative",
  display: "block",
  height: 10,
  borderRadius: 5,
  background: "var(--md-surface-container-high)",
};
const barCentre: CSSProperties = {
  position: "absolute",
  left: "50%",
  top: -3,
  width: 2,
  height: 16,
  background: "var(--md-outline-variant)",
};
const barDot: CSSProperties = {
  position: "absolute",
  top: -3,
  width: 16,
  height: 16,
  marginLeft: -8,
  borderRadius: "50%",
};
