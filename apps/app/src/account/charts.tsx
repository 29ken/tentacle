/**
 * The Account tab's small charts — pure presentation, no stores.
 *
 * Every chart here scales against its OWN data (the week's best day, the
 * best of the last eight weeks, the busiest weekday), never against a target:
 * the app has no daily goal to judge anyone by, and a chart that reports is
 * more honest than one that grades. Scores are the one exception — they are
 * already out of 100, so the score line keeps a fixed 0–100 axis.
 */
import type { DayBar } from "../studio/studioStats.ts";
import type { ChainCell } from "../studio/studioChain.ts";
import { scoreBand } from "../community/share.ts";
import { dayLabel, minutesLabel } from "./insights.ts";
import { useTf } from "../i18n.ts";

/** A piece's score trend in one glance: a line, the last take a dot. */
export function Sparkline({ values, width = 64, height = 22 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <span className="acct-spark" aria-hidden="true" />;
  const lo = Math.min(...values, 0);
  const hi = Math.max(...values, 100);
  const pad = 2;
  const x = (i: number) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v: number) => height - pad - ((v - lo) / (hi - lo || 1)) * (height - pad * 2);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values[values.length - 1];
  return (
    <svg className="acct-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" opacity="0.7" />
      <circle cx={x(values.length - 1)} cy={y(last)} r="2.4" fill={`var(--grade-${scoreBand(last)})`} />
    </svg>
  );
}

/** This week, Monday → Sunday, against its own best day (studioStats.weekBars). */
export function WeekBars({ bars }: { bars: DayBar[] }) {
  return (
    <div className="acct-bars acct-bars-week" role="img" aria-label="Practice time this week, by day">
      {bars.map((b) => (
        <span
          key={b.day}
          className={["acct-bar", b.isToday ? "is-today" : "", b.isFuture ? "is-future" : "", b.ms > 0 ? "has-time" : ""].join(" ")}
          title={b.isFuture ? undefined : `${dayLabel(b.day)} · ${minutesLabel(b.ms)}`}
        >
          <i style={{ height: `${Math.round(b.height * 100)}%` }} />
          <em>{b.label}</em>
        </span>
      ))}
    </div>
  );
}

export interface Column {
  label: string;
  /** 0–1 against the tallest column. */
  share: number;
  /** Printed above the bar when set; keep it short. */
  value?: string;
  title?: string;
  isCurrent?: boolean;
}

/** A generic column chart: weekly totals, weekday load, time-of-day. `sparse`
 *  = only some columns carry a label, so a label may spill over its neighbours. */
export function Columns({ items, label, sparse }: { items: Column[]; label: string; sparse?: boolean }) {
  return (
    <div className={["acct-bars", sparse ? "acct-bars-sparse" : ""].join(" ")} role="img" aria-label={label}>
      {items.map((c, i) => (
        <span key={i} className={["acct-bar", c.isCurrent ? "is-today" : "", c.share > 0 ? "has-time" : ""].join(" ")} title={c.title}>
          {c.value && <b>{c.value}</b>}
          <i style={{ height: `${Math.round(c.share * 100)}%` }} />
          <em>{c.label}</em>
        </span>
      ))}
    </div>
  );
}

export interface PickColumn extends Column {
  /** What `onPick` gets; also the selection key. */
  key: string;
  /** Drawn as an empty dotted track — a month that hasn't happened yet. */
  isFuture?: boolean;
  /** Read out for the column (its label alone is a single letter). */
  name: string;
}

/** `Columns`, but each column is a button the reader can pick to see its
 *  detail — the year's twelve months, as the calendar heatmap does for days. */
export function PickColumns({
  items,
  label,
  selected,
  onPick,
}: {
  items: PickColumn[];
  label: string;
  selected: string | null;
  onPick: (key: string) => void;
}) {
  return (
    <div className="acct-bars" role="group" aria-label={label}>
      {items.map((c) => (
        <button
          key={c.key}
          type="button"
          className={[
            "acct-bar",
            "acct-bar-btn",
            c.isCurrent ? "is-today" : "",
            c.isFuture ? "is-future" : "",
            c.share > 0 ? "has-time" : "",
            selected === c.key ? "is-selected" : "",
          ].join(" ")}
          disabled={c.isFuture}
          aria-pressed={selected === c.key}
          aria-label={c.title ?? c.name}
          onClick={() => onPick(c.key)}
        >
          {c.value && <b>{c.value}</b>}
          {/* A percentage height can't resolve inside a button (its anonymous inner
              box has no definite height), so the bar takes its share as a variable
              and the stylesheet turns it into pixels. */}
          <i style={{ "--share": c.share } as React.CSSProperties} />
          <em aria-hidden="true">{c.label}</em>
        </button>
      ))}
    </div>
  );
}

const LINE_W = 320;
const LINE_H = 120;
const LINE_PAD = { top: 8, right: 8, bottom: 6, left: 26 };

/**
 * The last takes as dots on a fixed 0–100 axis, a trailing mean drawn under
 * them. Dots take their grade colour so the line reads at a glance.
 */
export function ScoreLine({ scores, avg }: { scores: number[]; avg: number[] }) {
  const tf = useTf();
  const n = scores.length;
  const innerW = LINE_W - LINE_PAD.left - LINE_PAD.right;
  const innerH = LINE_H - LINE_PAD.top - LINE_PAD.bottom;
  const x = (i: number) => LINE_PAD.left + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
  const y = (v: number) => LINE_PAD.top + (1 - Math.min(100, Math.max(0, v)) / 100) * innerH;
  const path = avg.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  return (
    <svg className="acct-line" viewBox={`0 0 ${LINE_W} ${LINE_H}`} role="img" aria-label={tf("Scores of your last {n} takes", { n })}>
      {[25, 50, 75, 100].map((g) => (
        <g key={g}>
          <line x1={LINE_PAD.left} x2={LINE_W - LINE_PAD.right} y1={y(g)} y2={y(g)} className="acct-line-grid" />
          <text x={LINE_PAD.left - 5} y={y(g) + 3} className="acct-line-tick" textAnchor="end">
            {g}
          </text>
        </g>
      ))}
      {n > 1 && <path d={path} className="acct-line-avg" />}
      {scores.map((s, i) => (
        <circle key={i} cx={x(i)} cy={y(s)} r={n > 20 ? 2.6 : 3.4} fill={`var(--grade-${scoreBand(s)})`} />
      ))}
    </svg>
  );
}

/**
 * A wall calendar of practice time: one column per week, Monday at the top,
 * shade = how long. Tapping a day reports it (the caller shows the detail).
 */
export function Heatmap({
  cols,
  months,
  selected,
  onSelect,
}: {
  cols: ChainCell[][];
  months: (string | null)[];
  selected: string | null;
  onSelect: (day: string) => void;
}) {
  const weeks = cols.length;
  return (
    <div className="acct-heat" style={{ "--acct-heat-weeks": weeks } as React.CSSProperties}>
      <div className="acct-heat-months" aria-hidden="true">
        {months.map((m, i) => (
          <span key={i}>{m ?? ""}</span>
        ))}
      </div>
      <div className="acct-heat-days" aria-hidden="true">
        {["M", "", "W", "", "F", "", "S"].map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      <div className="acct-heat-grid" role="grid" aria-label="Practice calendar">
        {cols.map((col, ci) =>
          col.map((c) => (
            <button
              key={c.day}
              type="button"
              className={[
                "acct-heat-cell",
                `lv${c.level}`,
                c.isToday ? "is-today" : "",
                c.isFuture ? "is-future" : "",
                selected === c.day ? "is-selected" : "",
              ].join(" ")}
              style={{ gridColumn: ci + 1 }}
              disabled={c.isFuture}
              aria-label={c.isFuture ? undefined : `${dayLabel(c.day)}, ${minutesLabel(c.ms)}`}
              aria-pressed={selected === c.day}
              onClick={() => onSelect(c.day)}
            />
          )),
        )}
      </div>
    </div>
  );
}
