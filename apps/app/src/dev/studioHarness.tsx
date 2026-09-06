/**
 * A bench for the studio's four layouts — dev only, never imported by the app.
 *
 * StudioView gathers the room's facts and hands them to a layout as
 * StudioLayoutProps, so a layout is a pure function of that bag. That makes it
 * mountable on its own: no session store to fake, no auth seed, no tour to
 * dismiss. Each shape gets a phone-sized frame here with the same fabricated
 * day behind it, which is the only way to compare them honestly.
 *
 * Served by vite as /studio-harness.html — see the sibling HTML entry.
 * Pick a layout with ?only=focus, and the theme with ?theme=dark.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { LayoutThumb } from "../studio/LayoutThumb.tsx";
import { STUDIO_LAYOUT_META, type StudioLayout } from "../state/useStudioLayout.ts";
import "../styles.css";
import "../skins/skins.css";
import { StudioClassic } from "../studio/StudioClassic.tsx";
import { StudioFocus } from "../studio/StudioFocus.tsx";
import { StudioDashboard } from "../studio/StudioDashboard.tsx";
import { StudioJournal } from "../studio/StudioJournal.tsx";
import { StudioCoach } from "../studio/StudioCoach.tsx";
import { StudioRepertoire } from "../studio/StudioRepertoire.tsx";
import { StudioChain } from "../studio/StudioChain.tsx";
import { StudioJourney } from "../studio/StudioJourney.tsx";
import { StudioQuiet } from "../studio/StudioQuiet.tsx";
import { chainState } from "../studio/studioChain.ts";
import { journey } from "../studio/studioJourney.ts";
import { coachActions } from "../studio/studioCoach.ts";
import type { PieceGroup } from "../state/history.ts";
import type { StudioLayoutProps } from "../studio/studioParts.tsx";
import { sessionFocus, weekBars } from "../studio/studioStats.ts";
import { TOOLS } from "../studio/studioTools.tsx";
import { buildStudioTimeline, dayKey, type StudioTotals } from "../state/studioTime.ts";
import type { StudioTimelineEvent } from "../api/student.ts";
import type { PracticeStep } from "../state/usePracticeSet.ts";

const MIN = 60_000;

/**
 * A mid-week Thursday, so the chart is drawn with days behind it AND days
 * still to come. Real "now" would put the bench at the mercy of the calendar —
 * on a Monday there is only one column to look at, and the point of the bench
 * is to see the shape the layout takes in the ordinary case.
 */
const NOW = (() => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + 3, 14, 0);
})();

/**
 * Three months of practice with the shape a real habit has: mostly-there weeks,
 * a couple of ragged ones, a holiday gap, and a heavy Monday. The Chain room is
 * a calendar, so a bench seeded with only this week would show an empty grid and
 * tell a reviewer nothing about the room they're reviewing.
 */
function fakeTotals(): StudioTotals {
  const daily: Record<string, number> = {};
  // Deterministic pseudo-random, so two runs of the bench are comparable.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let back = 76; back >= 0; back--) {
    const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - back);
    const dow = (d.getDay() + 6) % 7;
    const holiday = back > 40 && back < 48; // a week away from the instrument
    const r = rnd();
    // Sundays are often skipped; a weekday is usually played.
    const played = !holiday && (dow === 6 ? r > 0.65 : r > 0.18);
    if (played) daily[dayKey(d)] = Math.round((8 + r * 62) * MIN);
  }
  // This week, spelled out — Wednesday off, and 48 minutes banked today.
  const thisWeek = [62, 25, 0, 48];
  for (let i = 0; i < thisWeek.length; i++) {
    const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 3 + i);
    if (thisWeek[i] === 0) delete daily[dayKey(d)];
    else daily[dayKey(d)] = thisWeek[i] * MIN;
  }
  return { daily, lifetimeMs: 51 * 60 * MIN + 20 * MIN };
}

const STEPS: PracticeStep[] = [
  { id: "s-tune", kind: "tuning", label: "Tune up" },
  { id: "s-warm", kind: "warmup", label: "Warm up" },
  { id: "s-scale", kind: "scales", label: "Scales & arpeggios" },
  { id: "s-piece", kind: "piece", label: "Your piece", pieceXml: "<score/>", pieceTitle: "Gavotte in D" },
];

// A session that tuned, warmed up, took a breather, then settled into scales.
const EVENTS: StudioTimelineEvent[] = [
  { at_ms: 2 * MIN, active_ms: 2 * MIN, kind: "tool", detail: "Tuner" },
  { at_ms: 6 * MIN, active_ms: 6 * MIN, kind: "tool", detail: "Bow control" },
  { at_ms: 18 * MIN, active_ms: 18 * MIN, kind: "break_start" },
  { at_ms: 23 * MIN, active_ms: 18 * MIN, kind: "break_end" },
  { at_ms: 24 * MIN, active_ms: 19 * MIN, kind: "tool", detail: "Scales & arpeggios" },
];

const WALL_MS = 52 * MIN;
const SESSION_MS = 47 * MIN;
const BREAK_MS = 5 * MIN;

/**
 * A believable history: two pieces on the go, one of them with a bar that keeps
 * failing, one left alone for a fortnight, and enough graded takes for the
 * Journey room's then-vs-now to be allowed to draw a conclusion.
 */
function fakePieces(): PieceGroup[] {
  const day = (back: number) =>
    new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - back, 12).toISOString();
  const mk = (
    key: string,
    title: string,
    backs: number[],
    scores: number[],
    trouble: PieceGroup["trouble"],
    ladder: number[],
  ): PieceGroup => ({
    key,
    title,
    runs: backs.map((b, i) => ({
      id: `${key}-${i}`,
      key,
      title,
      date: day(b),
      kind: "live",
      overall: scores[scores.length - 1 - i],
    })) as PieceGroup["runs"],
    totalRuns: backs.length,
    best: Math.max(...scores),
    trend: scores,
    tendencyTrend: scores.map(() => null),
    trouble,
    tempoLadder: ladder,
    measureDiff: [],
  });
  return [
    mk("own:gavotte", "Gavotte in D", [1, 4, 6, 9], [61, 68, 72, 79], { measure: 12, hits: 4, reports: 5, avgScore: 44 }, [72, 84, 92]),
    mk("builtin:bach-double", "Bach Double, 1st mvt", [16, 21, 28], [55, 63, 66], null, [60, 66]),
    mk("scale:d-major", "D major, 3 octaves", [2, 3, 5], [80, 84, 88], null, [96]),
  ];
}

function props(over: Partial<StudioLayoutProps> = {}): StudioLayoutProps {
  const totals = fakeTotals();
  const done = ["s-tune", "s-warm"];
  const pieces = fakePieces();
  const allRuns = pieces.flatMap((p) => p.runs);
  return {
    pieces,
    daily: totals.daily,
    chain: chainState(totals.daily, NOW),
    journey: journey(allRuns, totals.lifetimeMs, NOW),
    coach: coachActions({
      today: dayKey(NOW),
      steps: STEPS,
      done,
      runs: allRuns,
      pieces,
      due: [{ classId: 3, className: "Tuesday Strings", title: "Bars 1–24, from memory", dueAt: dayKey(NOW) }],
      tunedThisSession: false,
      // The same 48 minutes the clock above shows. Fed a different number, the
      // bench would recommend tuning while the header said you'd been playing
      // for the best part of an hour — a screenshot that argues with itself.
      todayMin: 48,
    }),
    onResumePiece: () => {},
    onOpenClass: () => {},
    session: {
      startedAt: new Date(Date.now() - WALL_MS).toISOString(),
      visibility: "public",
      origin: "studio",
    },
    todayMs: 48 * MIN,
    weekMs: 188 * MIN,
    lifetimeMs: totals.lifetimeMs,
    weekBars: weekBars(totals, NOW),
    holding: false,
    onBreak: false,
    sessionMs: SESSION_MS,
    wallMs: WALL_MS,
    segments: buildStudioTimeline(EVENTS, WALL_MS),
    focus: sessionFocus({ activeMs: SESSION_MS, breakMs: BREAK_MS, idleMs: 0, events: EVENTS }),
    steps: STEPS,
    done,
    next: STEPS.find((s) => !done.includes(s.id)),
    streak: 12,
    bankedToday: true,
    tools: TOOLS.filter((t) => t.onOpen !== "onOpenLessons"),
    visibility: "public",
    shared: true,
    room: null,
    signedIn: true,
    onLaunch: () => {},
    onStartStep: () => {},
    onEditSet: () => {},
    onBreakStart: () => {},
    onLeave: () => {},
    ...over,
  };
}

const LAYOUTS = {
  classic: StudioClassic,
  focus: StudioFocus,
  dashboard: StudioDashboard,
  journal: StudioJournal,
  coach: StudioCoach,
  repertoire: StudioRepertoire,
  chain: StudioChain,
  journey: StudioJourney,
  quiet: StudioQuiet,
} as const;

/** A phone-shaped window, so each layout is judged in the box it ships in. */
function Frame({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ font: "600 12px system-ui", opacity: 0.6 }}>{name}</span>
      <div
        data-frame={name}
        style={{
          width: 390,
          height: 780,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          padding: 12,
          border: "1px solid #8884",
          borderRadius: 18,
          background: "var(--md-surface)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** The Settings picker, on its own — the row list is what a player actually
 *  chooses from, so it needs looking at as much as the rooms do. */
function PickerBench() {
  const [pick, setPick] = useState<StudioLayout>("coach");
  return (
    <div style={{ width: 390, padding: 12 }}>
      <div className="lay-picker" role="radiogroup" aria-label="Studio layout">
        {STUDIO_LAYOUT_META.map((l) => (
          <button
            key={l.id}
            role="radio"
            aria-checked={pick === l.id}
            className={`lay-option ${pick === l.id ? "lay-option-active" : ""}`}
            onClick={() => setPick(l.id)}
          >
            <LayoutThumb id={l.id} />
            <span className="lay-option-text">
              <span className="lay-option-name">{l.name}</span>
              <span className="lay-option-sub">{l.blurb}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
const only = q.get("only");
const names = (only && only !== "picker"
  ? [only]
  : Object.keys(LAYOUTS)) as (keyof typeof LAYOUTS)[];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {only === "picker" ? (
      <div data-frame="picker" style={{ background: "var(--md-surface)", minHeight: "100vh" }}>
        <PickerBench />
      </div>
    ) : (
    <div
      style={{
        display: "flex",
        gap: 18,
        padding: 18,
        alignItems: "flex-start",
        background: "var(--md-surface)",
        minHeight: "100vh",
      }}
    >
      {names.map((n) => {
        const L = LAYOUTS[n];
        return (
          <Frame key={n} name={n}>
            <L {...props()} />
          </Frame>
        );
      })}
    </div>
    )}
  </StrictMode>,
);
