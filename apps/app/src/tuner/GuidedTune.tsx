/**
 * The tuner for someone who doesn't know how to tune yet.
 *
 * The meter says "−32¢", which is the right answer for a player who already
 * knows what to do with it and no answer at all for a beginner. This one shows
 * the INSTRUMENT instead — the scroll and pegbox drawn in the player's own view
 * (their G on the left, exactly as the reference every string teacher uses),
 * the peg they need lit up, a curved arrow for which way, and the string
 * highlighted all the way down the fingerboard so peg connects to string.
 *
 * When the correction is small and the instrument has fine tuners, the drawing
 * swaps to the TAILPIECE — fine tuners live at the other end of the instrument,
 * and pointing at the pegbox while saying "fine tuner" teaches the wrong thing.
 * A screw's rotation is unambiguous, so that arrow is circular and the words
 * say "to the right". Which tool, and why a peg never gets a rotation named:
 * guide.ts.
 *
 * Peg positions are the real ones. Sorted low→high the slots are bottom-left,
 * top-left, top-right, bottom-right — on a violin that's G bottom-left, D
 * top-left, A top-right, E bottom-right, which is where they are on the
 * instrument in the player's hands. The same rule places viola, cello and bass
 * correctly from their own strings.
 */
import type { CSSProperties } from "react";
import type { StringInstrument } from "../state/useInstrument.ts";
import { IN_TUNE_CENTS, guidance, stringLabel, type TuneGuidance } from "./guide.ts";

const PRIMARY = "var(--md-sys-color-primary, #7ad0a8)";
const WOOD = "#7a4a22";
const WOOD_DARK = "#5b3618";
const CHANNEL = "#241509";
const EBONY = "#17110c";
const METAL = "#94a0a9";
const STRING = "#cbd5dc";
const IDLE_PEG = "#4a545c";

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
  const showTailpiece = g != null && g.tool === "fine-tuner" && !inTune;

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

      <div style={{ display: "flex", justifyContent: "center", margin: "10px 0 4px" }}>
        {showTailpiece ? (
          <Tailpiece strings={strings} targetMidi={target.midi} action={g!.action} />
        ) : (
          <Pegbox
            strings={strings}
            targetMidi={target.midi}
            action={g == null || g.action === "in-tune" ? null : g.action}
          />
        )}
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
          ? " "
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

/* ── The scroll and pegbox, player's view ─────────────────────────────────── */

/** Peg slots for strings sorted low→high: [bottom-left, top-left, top-right,
 *  bottom-right] — the real arrangement on all four instruments. */
const PEG_SLOTS = [
  { headX: 46, y: 138, side: "left" as const },
  { headX: 50, y: 96, side: "left" as const },
  { headX: 170, y: 96, side: "right" as const },
  { headX: 174, y: 138, side: "right" as const },
];

/** Where each string meets the nut / runs down the fingerboard, left→right in
 *  the player's view = low→high. */
const STRING_X = [99, 106.5, 113.5, 121];

function Pegbox({
  strings,
  targetMidi,
  action,
}: {
  strings: { name: string; midi: number }[];
  targetMidi: number;
  action: "tighten" | "loosen" | null;
}) {
  return (
    <svg
      width={230}
      height={330}
      viewBox="0 0 220 316"
      role="img"
      aria-label="The scroll and pegs, as you hold the instrument"
    >
      {/* Scroll: the curl, its eye, and the flare into the pegbox. */}
      <circle cx={110} cy={34} r={25} fill={WOOD} />
      <circle cx={110} cy={34} r={13} fill={WOOD_DARK} />
      <circle cx={110} cy={34} r={5} fill={CHANNEL} />
      <path d="M 84 44 Q 110 66 136 44 L 133 66 L 87 66 Z" fill={WOOD} />

      {/* Pegbox walls and the open channel the strings run through. */}
      <path d="M 87 62 L 133 62 L 137 168 L 83 168 Z" fill={WOOD} />
      <path d="M 96 66 L 124 66 L 127 166 L 93 166 Z" fill={CHANNEL} />

      {/* Pegs behind the strings, so the string reads as passing over its peg. */}
      {strings.map((s, i) => (
        <Peg
          key={s.name}
          name={s.name}
          slot={PEG_SLOTS[i] ?? PEG_SLOTS[0]}
          on={s.midi === targetMidi}
          action={s.midi === targetMidi ? action : null}
        />
      ))}

      {/* Strings: peg → nut inside the box, then straight down the fingerboard.
          The one being tuned is thicker and lit, so peg connects to string. */}
      {strings.map((s, i) => {
        const slot = PEG_SLOTS[i] ?? PEG_SLOTS[0];
        const on = s.midi === targetMidi;
        const shaftX = slot.side === "left" ? 96 : 124;
        const x = STRING_X[i] ?? 110;
        return (
          <g key={s.name} stroke={on ? PRIMARY : STRING} strokeWidth={on ? 3 : 1.4}>
            <line x1={shaftX} y1={slot.y} x2={x} y2={168} />
            <line x1={x} y1={168} x2={x} y2={316} />
          </g>
        );
      })}

      {/* Nut, then the fingerboard running off the bottom of the picture. */}
      <rect x={90} y={166} width={40} height={5} rx={2} fill="#d8cfc0" />
      <path d="M 91 171 L 129 171 L 127 316 L 93 316 Z" fill={EBONY} />
      {strings.map((s, i) => {
        const on = s.midi === targetMidi;
        const x = STRING_X[i] ?? 110;
        return (
          <line
            key={s.name}
            x1={x}
            y1={171}
            x2={x}
            y2={316}
            stroke={on ? PRIMARY : STRING}
            strokeWidth={on ? 3 : 1.4}
          />
        );
      })}
    </svg>
  );
}

function Peg({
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
  const boxEdge = side === "left" ? 96 : 124;
  return (
    <g>
      {/* Shaft from the head through the pegbox wall. */}
      <rect
        x={Math.min(headX, boxEdge)}
        y={y - 3.5}
        width={Math.abs(boxEdge - headX)}
        height={7}
        rx={3}
        fill={on ? PRIMARY : "#3c342e"}
      />
      {/* The head the player actually grabs. */}
      <ellipse cx={headX} cy={y} rx={16} ry={13} fill={on ? PRIMARY : IDLE_PEG} />
      <text
        x={headX}
        y={y + 4.5}
        textAnchor="middle"
        fontSize={13}
        fontWeight={700}
        fill={on ? "#08231a" : "#e8edf0"}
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
  const x = headX + dir * 27; // the arc sits just outside the head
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

/* ── The tailpiece, where the fine tuners actually live ───────────────────── */

function Tailpiece({
  strings,
  targetMidi,
  action,
}: {
  strings: { name: string; midi: number }[];
  targetMidi: number;
  action: "tighten" | "loosen" | "in-tune";
}) {
  // Fine tuners sit left→right in the same low→high order the strings cross
  // the bridge, so the letters line up with the chips above. Spread wide enough
  // that each screw's rotation arrow has room to read as a circle of its own.
  const xs = [64, 95, 126, 157];
  return (
    <svg
      width={230}
      height={260}
      viewBox="0 0 220 250"
      role="img"
      aria-label="The tailpiece and fine tuners, at the bottom of the instrument"
    >
      {/* The lower bout behind everything — so this reads as the BOTTOM of the
          instrument, the opposite end from the scroll. */}
      <ellipse cx={110} cy={265} rx={150} ry={120} fill={WOOD} opacity={0.5} />

      {/* Strings arriving from the bridge above. */}
      {strings.map((s, i) => {
        const on = s.midi === targetMidi;
        return (
          <line
            key={s.name}
            x1={STRING_X[i] ?? 110}
            y1={0}
            x2={xs[i] ?? 110}
            y2={72}
            stroke={on ? PRIMARY : STRING}
            strokeWidth={on ? 3 : 1.4}
          />
        );
      })}

      {/* The tailpiece itself. */}
      <path d="M 50 64 L 170 64 L 146 212 Q 110 230 74 212 Z" fill={EBONY} />

      {strings.map((s, i) => {
        const on = s.midi === targetMidi;
        const x = xs[i] ?? 110;
        return (
          <g key={s.name}>
            {/* The screw the player turns. */}
            <circle cx={x} cy={86} r={10} fill={on ? PRIMARY : METAL} />
            <rect x={x - 1.5} y={78} width={3} height={16} fill={EBONY} opacity={0.55} />
            <text
              x={x}
              y={116}
              textAnchor="middle"
              fontSize={12}
              fontWeight={700}
              fill={on ? PRIMARY : "#8f9aa3"}
            >
              {stringLabel(s.name)}
            </text>
            {on && action !== "in-tune" && (
              <ScrewArrow x={x} y={86} clockwise={action === "tighten"} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** A circular arrow around the screw: clockwise = tighten = "to the right". */
function ScrewArrow({ x, y, clockwise }: { x: number; y: number; clockwise: boolean }) {
  const r = 17;
  // Sweep over the top of the screw; the sweep flag mirrors for anticlockwise.
  const d = clockwise
    ? `M ${x - r} ${y + 8} A ${r} ${r} 0 1 1 ${x + r} ${y + 8}`
    : `M ${x + r} ${y + 8} A ${r} ${r} 0 1 0 ${x - r} ${y + 8}`;
  const tipX = clockwise ? x + r : x - r;
  const lean = clockwise ? 7 : -7;
  return (
    <g aria-hidden="true">
      <path d={d} fill="none" stroke={PRIMARY} strokeWidth={4.5} strokeLinecap="round" />
      <polygon
        points={`${tipX},${y + 18} ${tipX - lean},${y + 4} ${tipX + lean * 0.5},${y + 4}`}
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
