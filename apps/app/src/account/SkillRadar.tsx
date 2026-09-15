import { useState } from "react";
import { scoreBand } from "../community/share.ts";
import { useTf } from "../i18n.ts";

/** One skill plotted on the radar: level is the radius (0–100), the rest feeds
 *  the tap-to-reveal readout (exact score, observations, confidence). */
export interface RadarSkill {
  id: string;
  label: string;
  level: number; // 0–100
  confidence: number; // 0–1
  observations: number;
}

/** Polar → SVG cartesian, 0° at the top (12 o'clock), clockwise. */
function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

// Square-ish plot with a label margin around it. cx/cy sit a touch high so the
// bottom axis label still clears the viewBox.
const W = 340;
const H = 280;
const CX = 170;
const CY = 132;
const R = 86; // plot radius; labels sit at R + 15
const RINGS = [25, 50, 75, 100];

/**
 * A single-series "skill web": one polygon over N skill axes, each skill's level
 * (0–100) as the radius. Read at a glance — the shape shows where the player is
 * strong or thin, which a column of numbers never does. One accent hue carries
 * the profile; each vertex dot is tinted by its grade band (the reserved
 * green/yellow/red status colours) so per-skill quality still reads without
 * turning the polygon into a rainbow. Rings at 25/50/75/100 are hairline and
 * recessive; skill names label each axis in ink, never the series colour.
 *
 * Tapping a vertex reveals that skill's exact score (at the point) and its full
 * stat line in the caption below — so the glance-able shape and the precise
 * numbers coexist. A radar needs ≥3 axes to be a polygon rather than a line —
 * callers gate on that and fall back to a plain list for cold-start (1–2 skills).
 */
export function SkillRadar({ skills }: { skills: RadarSkill[] }) {
  const tf = useTf();
  const [sel, setSel] = useState<string | null>(null);
  const n = skills.length;
  const angleAt = (i: number) => (i * 360) / n;

  const ringPolygon = (pct: number) =>
    skills.map((_, i) => polar(CX, CY, (pct / 100) * R, angleAt(i)).join(",")).join(" ");

  const vertices = skills.map((s, i) =>
    polar(CX, CY, (Math.max(0, Math.min(100, s.level)) / 100) * R, angleAt(i)),
  );
  const dataPolygon = vertices.map((p) => p.join(",")).join(" ");

  const selected = skills.find((s) => s.id === sel) ?? null;

  return (
    <div>
      {/* overflow visible lets an axis label breathe past the viewBox edge; the
          card's own padding keeps it off the card border. */}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Your skills, as a radar chart. Tap a point for its score."
        style={{ width: "100%", maxWidth: 460, height: "auto", display: "block", margin: "0 auto", overflow: "visible" }}
      >
        {RINGS.map((pct) => (
          <polygon
            key={pct}
            points={ringPolygon(pct)}
            fill="none"
            stroke="var(--md-outline-variant)"
            strokeWidth={1}
            opacity={pct === 100 ? 0.9 : 0.45}
          />
        ))}
        {skills.map((s, i) => {
          const [x, y] = polar(CX, CY, R, angleAt(i));
          return (
            <line
              key={s.id}
              x1={CX}
              y1={CY}
              x2={x}
              y2={y}
              stroke="var(--md-outline-variant)"
              strokeWidth={1}
              opacity={0.35}
            />
          );
        })}
        <polygon
          points={dataPolygon}
          fill="var(--md-primary)"
          fillOpacity={0.18}
          stroke="var(--md-primary)"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        {skills.map((s, i) => {
          const [vx, vy] = vertices[i];
          const [lx, ly] = polar(CX, CY, R + 15, angleAt(i));
          const anchor = Math.abs(lx - CX) < 6 ? "middle" : lx > CX ? "start" : "end";
          const isSel = s.id === sel;
          // The score sits just inward of the dot (on its spoke), so a high value
          // near the rim never collides with the axis label just outside it.
          const dotR = (Math.max(0, Math.min(100, s.level)) / 100) * R;
          const [nx, ny] = polar(CX, CY, Math.max(dotR - 16, 12), angleAt(i));
          return (
            <g
              key={s.id}
              role="button"
              aria-pressed={isSel}
              aria-label={tf(
                s.observations === 1
                  ? "{skill}: {level} out of 100, 1 observation, {confidence} percent confident"
                  : "{skill}: {level} out of 100, {n} observations, {confidence} percent confident",
                { skill: s.label, level: Math.round(s.level), n: s.observations, confidence: Math.round(s.confidence * 100) },
              )}
              // A `role="button"` has to be reachable and pressable without a pointer: an SVG
              // group takes no focus of its own, so Tab skipped every spoke and the per-skill
              // detail was pointer-only. Enter and Space press it, exactly as on a real button.
              tabIndex={0}
              onClick={() => setSel((cur) => (cur === s.id ? null : s.id))}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault(); // Space would scroll the account page under it
                setSel((cur) => (cur === s.id ? null : s.id));
              }}
              style={{ cursor: "pointer" }}
            >
              {/* Roomy invisible hit target for a fingertip (~30px). */}
              <circle cx={vx} cy={vy} r={15} fill="transparent" pointerEvents="all" />
              <circle
                cx={vx}
                cy={vy}
                r={isSel ? 6 : 4}
                fill={`var(--grade-${scoreBand(s.level)})`}
                stroke={isSel ? "var(--md-primary)" : "var(--md-surface-container-high)"}
                strokeWidth={isSel ? 2.5 : 1.5}
              >
                <title>{`${s.label}: ${Math.round(s.level)} · ${s.observations} obs · ${Math.round(
                  s.confidence * 100,
                )}% sure`}</title>
              </circle>
              {isSel && (
                <text
                  x={nx}
                  y={ny}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={13}
                  fontWeight={800}
                  fill="var(--md-on-surface)"
                  stroke="var(--md-surface-container-high)"
                  strokeWidth={4}
                  strokeLinejoin="round"
                  style={{ paintOrder: "stroke" }}
                >
                  {Math.round(s.level)}
                </text>
              )}
              <text
                x={lx}
                y={ly}
                textAnchor={anchor}
                dominantBaseline="middle"
                fontSize={10.5}
                fontWeight={isSel ? 700 : 600}
                fill={isSel ? "var(--md-on-surface)" : "var(--md-on-surface-variant)"}
              >
                {s.label}
              </text>
            </g>
          );
        })}
      </svg>
      <p
        className="hint"
        aria-live="polite"
        style={{ textAlign: "center", margin: "6px 0 0", minHeight: "1.3em" }}
      >
        {selected ? (
          <>
            <strong style={{ color: "var(--md-on-surface)" }}>{selected.label}</strong> —{" "}
            {Math.round(selected.level)}/100 · {selected.observations}
            {/* Whole words, not a spliced plural "s": the translator matches each text
                node exactly, so "observations" can be translated and "s" cannot. */}
            {selected.observations === 1 ? " observation" : " observations"} ·{" "}
            {Math.round(selected.confidence * 100)}% confident
          </>
        ) : (
          "Tap a point to see its score"
        )}
      </p>
    </div>
  );
}
