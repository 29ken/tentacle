/**
 * The tuner for someone who doesn't know how to tune yet.
 *
 * The meter says "−32¢", which is the right answer for a player who already
 * knows what to do with it and no answer at all for a beginner: they can read
 * that they're flat and still not know which peg to touch or which way it goes.
 *
 * So this says the thing instead — which string, which control, which direction
 * — over a picture of the pegbox with the one they want lit up. Layout follows
 * the shape a beginner will already have seen elsewhere (Tonestro): the strings
 * as chips along the top, the scroll beneath, the instruction above.
 *
 * The wording, and why it never says "clockwise", is in guide.ts.
 */
import type { CSSProperties } from "react";
import type { StringInstrument } from "../state/useInstrument.ts";
import { IN_TUNE_CENTS, guidance, stringLabel } from "./guide.ts";

export function GuidedTune({
  instrument,
  /** The string being tuned — auto-picked from what's heard, or tapped. */
  target,
  onPickString,
  /** Cents off `target`, or null when nothing is being heard. */
  cents,
  listening,
}: {
  instrument: StringInstrument;
  target: { name: string; midi: number };
  onPickString: (midi: number) => void;
  cents: number | null;
  listening: boolean;
}) {
  const g = cents == null ? null : guidance(cents, target.name);
  const inTune = g?.action === "in-tune";

  // Highest string on the right, as it sits on the instrument.
  const strings = [...instrument.strings].sort((a, b) => a.midi - b.midi);

  return (
    <div style={{ marginTop: 4 }}>
      {/* The instruction, before any number. It's what they came for. */}
      <p
        style={{
          textAlign: "center",
          fontSize: "1.05rem",
          fontWeight: 700,
          margin: "0 0 12px",
          minHeight: "1.4em",
          color: inTune ? "var(--md-sys-color-primary, #7ad0a8)" : undefined,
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

      <Pegbox strings={strings} targetMidi={target.midi} action={g?.action ?? null} />

      {/* How far out, under the instruction rather than instead of it. */}
      <div style={barWrap} aria-hidden="true">
        <span style={barTrack}>
          <span style={barCentre} />
          {cents != null && (
            <span
              style={{
                ...barDot,
                left: `${50 + Math.max(-50, Math.min(50, cents))}%`,
                background: inTune
                  ? "var(--md-sys-color-primary, #7ad0a8)"
                  : "var(--danger, #e5484d)",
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
    </div>
  );
}

/**
 * The scroll, seen from the front: two pegs a side, the one being tuned lit.
 *
 * Drawn rather than photographed so it works for all four instruments — a cello
 * pegbox is the same arrangement at a different scale — and so the highlight can
 * be a real element rather than a hotspot over a picture.
 *
 * Pegs alternate sides going up, which is how they actually sit: lowest string
 * bottom-left, then bottom-right, then top-left, top-right.
 */
function Pegbox({
  strings,
  targetMidi,
  action,
}: {
  strings: { name: string; midi: number }[];
  targetMidi: number;
  action: string | null;
}) {
  const rows = Math.ceil(strings.length / 2);
  return (
    <div style={{ display: "flex", justifyContent: "center", margin: "14px 0 10px" }}>
      <div style={scroll}>
        {Array.from({ length: rows }, (_, r) => {
          // Top row holds the highest strings.
          const left = strings[(rows - 1 - r) * 2];
          const right = strings[(rows - 1 - r) * 2 + 1];
          return (
            <div key={r} style={pegRow}>
              <Peg s={left} targetMidi={targetMidi} action={action} side="left" />
              <span style={neck} aria-hidden="true" />
              <Peg s={right} targetMidi={targetMidi} action={action} side="right" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Peg({
  s,
  targetMidi,
  action,
  side,
}: {
  s: { name: string; midi: number } | undefined;
  targetMidi: number;
  action: string | null;
  side: "left" | "right";
}) {
  if (!s) return <span style={{ ...pegDot, opacity: 0 }} aria-hidden="true" />;
  const on = s.midi === targetMidi;
  // ↑ tighten (raise), ↓ loosen (lower). Deliberately vertical: it means
  // pitch, not rotation, and stays true whichever side the peg is on.
  const arrow = !on || !action || action === "in-tune" ? null : action === "tighten" ? "↑" : "↓";
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
      {side === "right" && arrow && <span style={arrowStyle}>{arrow}</span>}
      <span
        style={{
          ...pegDot,
          ...(on ? pegDotOn : null),
        }}
        aria-hidden="true"
      >
        {stringLabel(s.name)}
      </span>
      {side === "left" && arrow && <span style={arrowStyle}>{arrow}</span>}
    </span>
  );
}

const chipRow: CSSProperties = {
  display: "flex",
  justifyContent: "center",
  gap: 10,
};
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
  background: "var(--md-sys-color-primary, #7ad0a8)",
  color: "var(--md-sys-color-on-primary, #08231a)",
  borderColor: "transparent",
};
const scroll: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: "12px 8px",
  borderRadius: 14,
  background: "var(--md-sys-color-surface-container-high, #1c2126)",
};
const pegRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const neck: CSSProperties = {
  width: 26,
  height: 12,
  borderRadius: 3,
  background: "var(--md-sys-color-outline-variant, #3a4048)",
};
const pegDot: CSSProperties = {
  display: "grid",
  placeItems: "center",
  width: 30,
  height: 30,
  borderRadius: "50%",
  fontSize: "0.8rem",
  fontWeight: 700,
  background: "var(--md-sys-color-surface-container, #262b31)",
  color: "var(--md-sys-color-on-surface-variant, #9aa5ad)",
};
const pegDotOn: CSSProperties = {
  background: "var(--md-sys-color-primary, #7ad0a8)",
  color: "var(--md-sys-color-on-primary, #08231a)",
};
const arrowStyle: CSSProperties = {
  fontSize: "1.3rem",
  fontWeight: 700,
  color: "var(--md-sys-color-primary, #7ad0a8)",
  lineHeight: 1,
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
