import { scoreBand } from "../community/share.ts";

/** One skill plotted on the radar: level is the radius (0–100), the rest feeds
 *  the per-vertex tooltip so exact numbers stay one tap away. */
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
const W = 320;
const H = 250;
const CX = 160;
const CY = 116;
const R = 66; // plot radius; labels sit at R + 13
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
 * A radar needs ≥3 axes to be a polygon rather than a line — callers gate on that
 * and fall back to a plain list for cold-start (1–2 skills).
 */
export function SkillRadar({ skills }: { skills: RadarSkill[] }) {
  const n = skills.length;
  const angleAt = (i: number) => (i * 360) / n;

  const ringPolygon = (pct: number) =>
    skills.map((_, i) => polar(CX, CY, (pct / 100) * R, angleAt(i)).join(",")).join(" ");

  const vertices = skills.map((s, i) =>
    polar(CX, CY, (Math.max(0, Math.min(100, s.level)) / 100) * R, angleAt(i)),
  );
  const dataPolygon = vertices.map((p) => p.join(",")).join(" ");

  return (
    // overflow visible lets an axis label breathe past the viewBox edge; the
    // card's own padding keeps it off the card border.
    <svg
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Your skills, as a radar chart"
      style={{ width: "100%", maxWidth: 340, height: "auto", display: "block", margin: "0 auto", overflow: "visible" }}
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
        const [lx, ly] = polar(CX, CY, R + 13, angleAt(i));
        const anchor = Math.abs(lx - CX) < 6 ? "middle" : lx > CX ? "start" : "end";
        return (
          <g key={s.id}>
            <circle
              cx={vx}
              cy={vy}
              r={3.5}
              fill={`var(--grade-${scoreBand(s.level)})`}
              stroke="var(--md-surface-container-high)"
              strokeWidth={1.5}
            >
              <title>{`${s.label}: ${Math.round(s.level)} · ${s.observations} obs · ${Math.round(
                s.confidence * 100,
              )}% sure`}</title>
            </circle>
            <text
              x={lx}
              y={ly}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={9.5}
              fontWeight={600}
              fill="var(--md-on-surface-variant)"
            >
              {s.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
