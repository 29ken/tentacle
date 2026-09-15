/**
 * Growth — "open the app after five years and see your whole development".
 *
 * READ-ONLY. Every number comes from a durable, uncapped source so the view
 * still works on an account with thousands of sessions:
 *
 *   • lifetime totals ......... GET /student/model  (stats — always complete)
 *   • month-by-month detail ... GET /student/sessions  (append-only log, paged)
 *   • skill evolution ......... GET /student/progress  (trends + milestones)
 *   • repertoire .............. community /users/{name}/repertoire
 *   • lessons / badges ........ the local account-scoped stores
 *
 * Deliberately NOT built on useHistory: that store is a 200-run display cache,
 * so a timeline drawn from it would silently end 200 takes ago — the exact
 * failure this screen exists to avoid.
 *
 * The screen is organised the way the Stats tab it opens from is: plain
 * `.panel` cards. A summary card, the skills card, then ONE CARD PER YEAR —
 * the year's twelve months as columns (tap one for its detail, as the calendar
 * does for days) and, under them, everything that year dated: pieces first
 * played, pieces saved, lessons, badges, merged into one list. The newest year
 * opens, older years fold; there is no separate list per strand, because
 * "what happened in 2024" is one question, not four.
 *
 * Two honesty rules run through the whole screen. A young account must read as
 * a beginning rather than as four years of missing data (see growth.ts
 * DEPTH_STAGES), and where the session walk is bounded (SESSION_LOG_MAX) the
 * detail says so instead of quietly under-reporting — the lifetime totals above
 * it stay complete either way.
 */
import { useEffect, useMemo, useState } from "react";

import {
  fetchProgress,
  fetchStudentModel,
  fetchStudentSessionLog,
  type StudentModelOut,
  type StudentProgressReport,
  type StudentSessionRecord,
} from "../api/student.ts";
import { community, type RepertoireItem } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useGamification } from "../state/useGamification.ts";
import { useLessons } from "../state/lessons.ts";
import { ACHIEVEMENTS } from "../state/achievements.ts";
import { formatPractisedTime } from "../state/studioTime.ts";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { appLocale } from "../i18n.ts";
import { PickColumns } from "./charts.tsx";
import {
  dayMonthLabel,
  growthYears,
  historyDepth,
  buildTimeline,
  localDay,
  monthInitial,
  monthLabel,
  playedMilestones,
  sessionCoverage,
  skillJourneys,
  yearMonths,
  type GrowthYear,
  type Milestone,
  type MilestoneKind,
  type SessionCoverage,
  type SkillJourney,
} from "./growth.ts";

/** Milestone rows a year shows before "show more" — a lesson a fortnight makes
 *  twenty-odd rows a year, and the year's shape should stay above the fold. */
const MILESTONES_SHOWN = 8;

const KIND_LABEL: Record<MilestoneKind, string> = {
  played: "New piece",
  saved: "Saved",
  lesson: "Lesson",
  badge: "Badge",
};

function skillLabel(id: string): string {
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString(appLocale())} ${n === 1 ? one : many}`;
}

/** "42m" / "17h" — a figure that fits above a column one letter wide. */
function shortTime(minutes: number): string {
  return minutes < 60 ? `${Math.round(minutes)}m` : `${Math.round(minutes / 60)}h`;
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="acct-stat">
      <strong className="mono">{typeof value === "number" ? value.toLocaleString(appLocale()) : value}</strong>
      <span>{label}</span>
    </div>
  );
}

/** A skill's before → after over the progress window. Plateaus are stated, not
 *  hidden: "no movement despite steady work" is the finding, not a blank row. */
function JourneyRow({ j }: { j: SkillJourney }) {
  const dir = j.gain > 0 ? "up" : j.gain < 0 ? "down" : "";
  return (
    <li className="acct-journey">
      <span className="acct-journey-skill">{skillLabel(j.skillId)}</span>
      <span className="acct-journey-path mono">
        {Math.round(j.from)} → {Math.round(j.to)}
      </span>
      <span className={["acct-delta mono", dir].join(" ")}>
        {j.gain > 0 ? "+" : ""}
        {Math.round(j.gain)}
      </span>
      <span className="acct-journey-note">
        {j.plateau
          ? "plateaued"
          : j.slopePerWeek != null
            ? `${j.slopePerWeek >= 0 ? "+" : ""}${j.slopePerWeek.toFixed(1)}/week`
            : plural(j.observations, "observation")}
      </span>
    </li>
  );
}

/** What a year's month strand says when there are no months to draw. */
function monthsAbsence(coverage: SessionCoverage, beyondWalk: boolean): string {
  if (coverage.state === "loading") return "Loading your months…";
  if (coverage.state === "unavailable") return "Couldn't reach your session log — this year's months aren't available right now.";
  if (beyondWalk)
    return "This year's practice time lies beyond the sessions this screen loads — see the note below. The lifetime totals above still count it.";
  return "No practice sessions on record this year.";
}

function YearCard({
  y,
  open,
  onToggle,
  peakMinutes,
  now,
  coverage,
  oldestWalkedMonth,
  selectedMonth,
  onPickMonth,
}: {
  y: GrowthYear;
  open: boolean;
  onToggle: () => void;
  /** The busiest month on record — a shared scale, so years compare. */
  peakMinutes: number;
  now: Date;
  coverage: SessionCoverage;
  /** Local "YYYY-MM" of the oldest session walked, when the walk is bounded. */
  oldestWalkedMonth: string | null;
  selectedMonth: string | null;
  onPickMonth: (month: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const months = useMemo(() => yearMonths(y.year, y.detail, now), [y.year, y.detail, now]);
  const d = y.detail;
  const busiest = months.reduce((b, m) => (m.minutes > b.minutes ? m : b), months[0]);
  const picked = selectedMonth ? (months.find((m) => m.month === selectedMonth && m.detail) ?? null) : null;
  const beyondWalk = oldestWalkedMonth != null && `${y.year}-12` < oldestWalkedMonth;
  const fromEdge = oldestWalkedMonth != null && oldestWalkedMonth.startsWith(`${y.year}-`) && oldestWalkedMonth > `${y.year}-01`;

  const counts = new Map<MilestoneKind, number>();
  for (const m of y.milestones) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
  const pieces = (counts.get("played") ?? 0) + (counts.get("saved") ?? 0);
  const strandLine = [
    pieces > 0 ? plural(pieces, "piece") : "",
    counts.get("lesson") ? plural(counts.get("lesson")!, "lesson") : "",
    counts.get("badge") ? plural(counts.get("badge")!, "badge") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const meta = d
    ? `${formatPractisedTime(d.minutes)} · ${plural(d.activeDays, "day")}${d.takes > 0 ? ` · ${plural(d.takes, "take")}` : ""}`
    : strandLine || "nothing recorded";

  const shown = showAll ? y.milestones : y.milestones.slice(0, MILESTONES_SHOWN);
  const hidden = y.milestones.length - shown.length;

  return (
    <section className={["panel", "acct-year", open ? "acct-year-open" : ""].join(" ")}>
      <button className="acct-year-head" onClick={onToggle} aria-expanded={open}>
        <span className="acct-piece-main">
          <span className="acct-year-title">{y.year}</span>
          <span className="acct-piece-meta">{meta}</span>
        </span>
        <span className="acct-piece-go" aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : "none" }}>
          <ChevronRightIcon />
        </span>
      </button>

      {open && (
        <div className="acct-year-body">
          {d ? (
            <>
              <PickColumns
                label={`Practice time in ${y.year}, by month`}
                selected={picked?.month ?? null}
                onPick={onPickMonth}
                items={months.map((m) => ({
                  key: m.month,
                  label: monthInitial(m.month),
                  name: monthLabel(m.month),
                  share: peakMinutes > 0 ? m.minutes / peakMinutes : 0,
                  // Only the busiest month carries its figure, in hours — twelve columns
                  // leave no room for minutes, let alone twelve labels.
                  value: m.minutes > 0 && m === busiest ? shortTime(m.minutes) : undefined,
                  isCurrent: m.isCurrent,
                  isFuture: m.isFuture,
                  title: m.isFuture ? undefined : `${monthLabel(m.month)} · ${formatPractisedTime(m.minutes)}`,
                }))}
              />
              <p className="hint acct-year-line">
                {picked?.detail ? (
                  <>
                    <strong>{monthLabel(picked.month)}</strong> · {formatPractisedTime(picked.detail.minutes)} ·{" "}
                    {plural(picked.detail.activeDays, "day")}
                    {picked.detail.takes > 0 && ` · ${plural(picked.detail.takes, "graded take")}`}
                    {picked.detail.bestScore != null && ` · best ${Math.round(picked.detail.bestScore)}`}
                  </>
                ) : (
                  <>
                    {formatPractisedTime(d.minutes)} over {plural(d.activeDays, "day")}
                    {d.takes > 0 && ` · ${plural(d.takes, "graded take")}`}
                    {d.bestScore != null && ` · best ${Math.round(d.bestScore)}`}
                    {fromEdge && ` · from ${monthLabel(oldestWalkedMonth!)}`}
                  </>
                )}
              </p>
            </>
          ) : (
            <p className="hint acct-year-line">{monthsAbsence(coverage, beyondWalk)}</p>
          )}

          {y.milestones.length > 0 && (
            <>
              <span className="acct-tile-label acct-year-label">
                <span>Along the way</span>
                <span className="acct-year-count">{y.milestones.length}</span>
              </span>
              <ul className="acct-milestones">
                {shown.map((m) => (
                  <MilestoneRow key={m.key} m={m} />
                ))}
              </ul>
              {hidden > 0 && (
                <button className="acct-year-more" onClick={() => setShowAll(true)}>
                  Show all
                </button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function MilestoneRow({ m }: { m: Milestone }) {
  return (
    <li className="acct-milestone">
      <span className="acct-milestone-date mono">{dayMonthLabel(m.at)}</span>
      <span className={["acct-milestone-kind", `is-${m.kind}`].join(" ")}>{KIND_LABEL[m.kind]}</span>
      <span className="acct-milestone-title">{m.title}</span>
    </li>
  );
}

export function GrowthTimelineView() {
  const user = useCommunityAuth((s) => s.user);
  const token = useCommunityAuth((s) => s.token);
  const unlocked = useGamification((s) => s.unlocked);
  const lessons = useLessons((s) => s.lessons);

  const [model, setModel] = useState<StudentModelOut | null | undefined>(undefined);
  const [progress, setProgress] = useState<StudentProgressReport | null>(null);
  // undefined = still walking, null = the walk failed. They must stay distinct:
  // the model is one small request and the log walk is up to three large paged
  // ones, so the screen always renders while the sessions are still in flight —
  // collapsing the two would show a network error to every user on every open.
  const [sessions, setSessions] = useState<StudentSessionRecord[] | null | undefined>(undefined);
  const [repertoire, setRepertoire] = useState<RepertoireItem[]>([]);
  // null = the default (only the newest year open); a tap makes it explicit.
  const [openYears, setOpenYears] = useState<Record<number, boolean> | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchStudentModel().then((m) => live && setModel(m));
    fetchProgress().then((p) => live && setProgress(p));
    fetchStudentSessionLog().then((s) => live && setSessions(s));
    return () => {
      live = false;
    };
  }, []);

  // Repertoire is a community read keyed by username, so it waits for the
  // profile. Failures are silent — a missing strand shouldn't blank the screen.
  useEffect(() => {
    const username = user?.username;
    if (!username || !token) return;
    let live = true;
    community
      .repertoire(username, token)
      .then((r) => live && setRepertoire(r.repertoire ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [user?.username, token]);

  const now = useMemo(() => new Date(), []);
  const timeline = useMemo(() => buildTimeline(sessions ?? []), [sessions]);
  const coverage = sessionCoverage(sessions, model?.stats.sessions_count ?? 0);
  const badges = useMemo(
    () => ACHIEVEMENTS.filter((a) => unlocked[a.id]).map((a) => ({ id: a.id, title: a.title, at: unlocked[a.id] })),
    [unlocked],
  );
  const years = useMemo(() => {
    const milestones: Milestone[] = [
      ...playedMilestones(timeline, coverage.state === "partial"),
      ...repertoire.map((r) => ({
        kind: "saved" as const,
        at: r.created_at,
        title: r.composer ? `${r.title} — ${r.composer}` : r.title,
        key: `saved:${r.id}`,
      })),
      ...lessons.map((l) => ({ kind: "lesson" as const, at: l.createdAt, title: l.title, key: `lesson:${l.id}` })),
      ...badges.map((b) => ({ kind: "badge" as const, at: b.at, title: b.title, key: `badge:${b.id}` })),
    ];
    return growthYears(timeline, milestones);
  }, [timeline, coverage.state, repertoire, lessons, badges]);

  if (model === undefined) return <p className="hint">Loading your timeline…</p>;
  if (model === null || token == null) {
    return (
      <p className="hint">
        Sign in (and be online) to see your growth over time. Your practice history, skills and
        repertoire are kept with your account, so they survive new phones — and are here waiting
        years from now.
      </p>
    );
  }

  const journeys = skillJourneys(progress?.trends ?? []);
  // Earliest of everything we can date. The account can predate its first
  // session (signed up, played a month later) and — because the log walk is
  // bounded — the oldest session we hold can be newer than the real first one,
  // so the account date is what keeps the span honest on a long history.
  const depth = historyDepth([user?.created_at, timeline.firstSession, ...lessons.map((l) => l.createdAt)]);

  const stats = model.stats;
  const peakMinutes = Math.max(1, ...timeline.years.flatMap((y) => y.months.map((m) => m.minutes)));
  const oldestWalkedMonth =
    coverage.state === "partial" && timeline.firstSession ? (localDay(timeline.firstSession)?.slice(0, 7) ?? null) : null;
  const isOpen = (year: number, i: number) => (openYears ? Boolean(openYears[year]) : i === 0);
  const toggleYear = (year: number, i: number) => {
    const next: Record<number, boolean> = openYears ? { ...openYears } : Object.fromEntries(years.map((y, k) => [y.year, k === 0]));
    next[year] = !isOpen(year, i);
    setOpenYears(next);
  };

  return (
    <div className="acct-growth">
      <section className="panel">
        <div className="acct-card-head">
          <strong>{depth.headline}</strong>
          <span className="hint" style={{ margin: 0 }}>
            {depth.days > 0 ? `${depth.span} on record` : "nothing recorded yet"}
          </span>
        </div>
        <div className="acct-record">
          <span className="acct-big">{formatPractisedTime(stats.total_minutes)}</span>
          <span className="hint" style={{ margin: 0 }}>
            practised, lifetime
          </span>
        </div>
        <div className="acct-stat-grid">
          <Stat value={stats.sessions_count} label="sessions" />
          <Stat value={stats.best_overall_score == null ? "—" : Math.round(stats.best_overall_score)} label="best score" />
          <Stat value={`${stats.current_streak_days}d`} label="streak" />
          <Stat value={repertoire.length} label="in repertoire" />
          <Stat value={lessons.length} label="lessons" />
          <Stat value={`${badges.length}/${ACHIEVEMENTS.length}`} label="badges" />
        </div>
        <p className="hint" style={{ margin: "12px 0 0" }}>
          {depth.stage === "new" || depth.stage === "weeks"
            ? "Everything below fills in as you play — this page is designed to be worth opening in five years, so today it is mostly blank on purpose."
            : "These totals come from your account, not this device, and are not capped — they keep counting as long as you play."}
          {/* States the open product decision rather than papering over it:
              growth.ts LESSONS_COUNT_AS_PRACTICE is false, matching
              notifications/schedule.ts practicedOn(). */}
          {lessons.length > 0 && " Lesson time isn't counted toward the streak yet — only graded takes and Studio sessions are."}
        </p>
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>How your playing changed</strong>
          <span className="hint" style={{ margin: 0 }}>
            last {progress?.window_days ?? 365} days
          </span>
        </div>
        {journeys.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            Each skill's before → after appears here once it has been measured a few times over the year.
          </p>
        ) : (
          <>
            <ul className="acct-journeys">
              {journeys.map((j) => (
                <JourneyRow key={j.skillId} j={j} />
              ))}
            </ul>
            {progress != null && progress.milestones.length > 0 && (
              <p className="hint" style={{ margin: "10px 0 0" }}>
                Crossed along the way: {progress.milestones.join(" · ")}
              </p>
            )}
          </>
        )}
      </section>

      {years.length === 0 ? (
        <section className="panel">
          <div className="acct-card-head">
            <strong>Year by year</strong>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            {coverage.state === "loading"
              ? "Loading your months…"
              : coverage.state === "unavailable"
                ? "Couldn't reach your session log — the totals above are from your last sync."
                : "No sessions on record yet. Play a graded take or run a Studio session and the first month appears here."}
          </p>
        </section>
      ) : (
        years.map((y, i) => (
          <YearCard
            key={y.year}
            y={y}
            open={isOpen(y.year, i)}
            onToggle={() => toggleYear(y.year, i)}
            peakMinutes={peakMinutes}
            now={now}
            coverage={coverage}
            oldestWalkedMonth={oldestWalkedMonth}
            selectedMonth={selectedMonth}
            onPickMonth={(m) => setSelectedMonth(selectedMonth === m ? null : m)}
          />
        ))
      )}

      {coverage.state === "partial" && years.length > 0 && (
        <p className="hint acct-growth-note">
          Showing your most recent {coverage.shown.toLocaleString(appLocale())} of {coverage.total.toLocaleString(appLocale())}{" "}
          sessions. Nothing is lost — the older ones are still on your account, and the lifetime totals above count all of
          them.
        </p>
      )}
    </div>
  );
}
