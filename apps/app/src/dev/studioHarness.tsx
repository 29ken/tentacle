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
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import "../skins/skins.css";
import { StudioClassic } from "../studio/StudioClassic.tsx";
import { StudioFocus } from "../studio/StudioFocus.tsx";
import { StudioDashboard } from "../studio/StudioDashboard.tsx";
import { StudioJournal } from "../studio/StudioJournal.tsx";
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

/** A week with a realistic shape: a heavy Monday, a day off, a middling today. */
function fakeTotals(): StudioTotals {
  const daily: Record<string, number> = {};
  const mins = [62, 25, 0, 48];
  for (let i = 0; i < mins.length; i++) {
    const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 3 + i);
    daily[dayKey(d)] = mins[i] * MIN;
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

function props(over: Partial<StudioLayoutProps> = {}): StudioLayoutProps {
  const totals = fakeTotals();
  const done = ["s-tune", "s-warm"];
  return {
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

const q = new URLSearchParams(location.search);
if (q.get("theme") === "dark") document.documentElement.classList.add("dark");
const only = q.get("only");
const names = (only ? [only] : Object.keys(LAYOUTS)) as (keyof typeof LAYOUTS)[];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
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
  </StrictMode>,
);
