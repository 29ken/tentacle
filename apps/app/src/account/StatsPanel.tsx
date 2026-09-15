/**
 * Account → Stats: what the record says, drawn rather than listed.
 *
 * Reads the two on-device records — the Studio clock (time per day) and
 * practice history (graded takes) — and keeps them apart on screen: the
 * calendar, the weekly trend and the habits are TIME; the score line, the
 * grade mix and the pieces are TAKES. The server-backed views (the skill
 * radar, the lifelong growth timeline) sit at the bottom, where their
 * different depth doesn't have to share a scroll with the device cache.
 */
import { useMemo, useState } from "react";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useHistory } from "../state/useHistory.ts";
import { usePieceBests } from "../state/usePieceBests.ts";
import { useGamification } from "../state/useGamification.ts";
import { chainGrid, chainState } from "../studio/studioChain.ts";
import { dayOf } from "../state/history.ts";
import { levelFromXp } from "../state/quests.ts";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { appLocale, useTf } from "../i18n.ts";
import { YourSkillsCard } from "./YourSkillsCard.tsx";
import { Columns, Heatmap, ScoreLine, Sparkline } from "./charts.tsx";
import {
  agoLabel,
  calendarSummary,
  dayLabel,
  dayParts,
  gradeShift,
  greenShare,
  habitLine,
  hoursLabel,
  minutesLabel,
  monthMarks,
  mostImproved,
  movingAverage,
  pieceStats,
  scoreSeries,
  weekLabel,
  weekdayProfile,
  weeklyTotals,
} from "./insights.ts";

const CALENDAR_WEEKS = 16;
const TREND_WEEKS = 8;
const SCORE_TAKES = 30;
const TOP_PIECES = 5;

export function StatsPanel({
  token,
  onOpenGrowth,
  onOpenSkills,
  onOpenPiece,
}: {
  token: string;
  onOpenGrowth: () => void;
  onOpenSkills?: () => void;
  /** Jump to a piece's runs on the History tab. */
  onOpenPiece: (key: string) => void;
}) {
  const totals = useStudioSession((s) => s.totals);
  const runs = useHistory((s) => s.runs);
  // Per-piece bests are lifetime facts; the run list is a 200-run display cache.
  const bests = usePieceBests();
  const lifetime = useGamification((s) => s.totals);
  const bestStreak = useGamification((s) => s.bestStreak);
  const xp = useGamification((s) => s.xp);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const tf = useTf();

  const now = new Date();
  const daily = totals.daily;
  const chain = useMemo(() => chainState(daily, now), [daily]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = useMemo(() => chainGrid(daily, now, CALENDAR_WEEKS), [daily]); // eslint-disable-line react-hooks/exhaustive-deps
  const months = useMemo(() => monthMarks(cols), [cols]);
  const calendar = calendarSummary(daily, now, CALENDAR_WEEKS * 7);
  const weeks = weeklyTotals(daily, now, TREND_WEEKS);
  const weekBest = Math.max(...weeks.map((w) => w.ms), 1);
  const weekAvg = weeks.slice(0, -1).reduce((n, w) => n + w.ms, 0) / Math.max(1, weeks.length - 1);

  const series = useMemo(() => scoreSeries(runs, SCORE_TAKES), [runs]);
  const scores = series.map((p) => p.score);
  const avg = movingAverage(scores, 5);
  const shift = gradeShift(runs, 10);
  const recentGreen = greenShare(shift.recent);
  const earlierGreen = shift.earlier ? greenShare(shift.earlier) : null;
  const last10 = scores.slice(-10);
  const last10Avg = last10.length ? Math.round(last10.reduce((a, b) => a + b, 0) / last10.length) : null;

  const pieces = useMemo(() => pieceStats(runs, bests), [runs, bests]);
  const top = [...pieces].sort((a, b) => b.runs - a.runs || (a.lastAt > b.lastAt ? -1 : 1)).slice(0, TOP_PIECES);
  const improved = mostImproved(pieces);

  const parts = dayParts(runs);
  const weekdays = weekdayProfile(daily, now, TREND_WEEKS);
  const habit = habitLine(parts, weekdays);

  const selectedRuns = selectedDay ? runs.filter((r) => dayOf(r.date) === selectedDay).length : 0;
  const { level } = levelFromXp(xp);
  // The lifetime counters are folded from runs as they arrive; the display
  // cache can never hold more than the lifetime, so it floors each figure for
  // an account whose fold is still catching up.
  const takes = Math.max(lifetime.runs, runs.length);
  const pieceCount = Math.max(lifetime.pieceKeys.length, pieces.filter((p) => !p.isScale).length);
  const scaleCount = Math.max(lifetime.scaleKeys.length, pieces.filter((p) => p.isScale).length);
  const bestScore = Math.max(lifetime.bestScore, ...scores, 0);

  return (
    <>
      <section className="panel">
        <div className="acct-card-head">
          <strong>Your record</strong>
          <span className="streak-chip">Level {level}</span>
        </div>
        <div className="acct-record">
          <span className="acct-big">{hoursLabel(totals.lifetimeMs)}</span>
          <span className="hint" style={{ margin: 0 }}>
            at the instrument, all time
          </span>
        </div>
        <div className="acct-stat-grid">
          <Stat value={takes} label="takes" />
          <Stat value={pieceCount} label="pieces" />
          <Stat value={scaleCount} label="scales" />
          <Stat value={bestScore > 0 ? Math.round(bestScore) : "—"} label="best score" />
          <Stat value={bestStreak} label="best streak" />
          <Stat value={chain.best} label="longest chain" title="Most days in a row with practice time" />
        </div>
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>Practice calendar</strong>
          <span className="hint" style={{ margin: 0 }}>
            last {CALENDAR_WEEKS} weeks
          </span>
        </div>
        <Heatmap cols={cols} months={months} selected={selectedDay} onSelect={(d) => setSelectedDay(selectedDay === d ? null : d)} />
        <p className="hint" style={{ marginTop: 10 }}>
          {selectedDay ? (
            <>
              <strong>{dayLabel(selectedDay, now)}</strong> · {minutesLabel(daily[selectedDay] ?? 0)}
              {/* The count is its own text node, whole: built into " · 3 takes" it was one
                  node no dictionary key equals, and the separator carries no letters for the
                  translator to look up. */}
              {selectedRuns > 0 && <> · {selectedRuns === 1 ? "1 take" : tf("{n} takes", { n: selectedRuns })}</>}
            </>
          ) : calendar.activeDays > 0 ? (
            <>
              Practised {calendar.activeDays} of the last {calendar.days} days · about {minutesLabel(calendar.avgActiveMs)} on a practice day
              {chain.length > 1 ? ` · ${chain.length} days in a row` : ""}
            </>
          ) : (
            "Open the Studio and play — every practised day shades in here."
          )}
        </p>
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>Weekly trend</strong>
          <span className="hint" style={{ margin: 0 }}>
            last {TREND_WEEKS} weeks
          </span>
        </div>
        <Columns
          label="Practice time by week"
          sparse
          items={weeks.map((w, i) => ({
            // Eight columns on a phone: every other week gets a date, and only
            // the best and the current week carry their figure, or the labels
            // collide.
            label: i % 2 === weeks.length % 2 ? weekLabel(w.start) : "",
            share: w.ms / weekBest,
            value: w.ms > 0 && (w.isCurrent || w.ms === weekBest) ? minutesLabel(w.ms) : undefined,
            isCurrent: w.isCurrent,
            title: `Week of ${weekLabel(w.start)} · ${minutesLabel(w.ms)}`,
          }))}
        />
        <p className="hint" style={{ marginTop: 10 }}>
          {weekAvg > 0
            ? `About ${minutesLabel(weekAvg)} a week before this one${weeks[weeks.length - 1].ms > weekAvg ? " — this week is already ahead." : "."}`
            : "Your first full week will set the pace."}
        </p>
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>Scores</strong>
          <span className="hint" style={{ margin: 0 }}>
            {series.length === 0
              ? "graded takes"
              : series.length === 1
                ? "last 1 take"
                : tf("last {n} takes", { n: series.length })}
          </span>
        </div>
        {series.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            Every graded take — karaoke, a piece, or a scale — lands on this line.
          </p>
        ) : (
          <>
            <ScoreLine scores={scores} avg={avg} />
            <div className="acct-stat-grid" style={{ marginTop: 8 }}>
              <Stat value={Math.round(Math.max(...scores))} label="best" />
              <Stat value={last10Avg ?? "—"} label="avg, last 10" />
              <Stat value={recentGreen != null ? `${Math.round(recentGreen * 100)}%` : "—"} label="notes in tune" />
            </div>
            {recentGreen != null && earlierGreen != null && (
              <p className="hint" style={{ marginTop: 10 }}>
                {Math.round(recentGreen * 100)}% of notes in tune over your last 10 takes,{" "}
                {recentGreen > earlierGreen + 0.005 ? "up from" : recentGreen < earlierGreen - 0.005 ? "down from" : "level with"}{" "}
                {Math.round(earlierGreen * 100)}% in the 10 before.
              </p>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>Pieces</strong>
          <span className="hint" style={{ margin: 0 }}>
            {pieces.length > 0 ? `${pieces.length} on record` : ""}
          </span>
        </div>
        {top.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            The pieces you play most, with how each one is going.
          </p>
        ) : (
          <>
            <ul className="acct-pieces">
              {top.map((p) => (
                <li key={p.key}>
                  <button className="acct-piece" onClick={() => onOpenPiece(p.key)}>
                    <span className="acct-piece-main">
                      <span className="acct-piece-title">{p.title}</span>
                      <span className="acct-piece-meta">
                        {/* A plural "s" spliced on as its own text node is untranslatable — a
                            template keeps the whole count as one phrase for every locale. */}
                        {p.runs === 1 ? "1 take" : tf("{n} takes", { n: p.runs })} · best {Math.round(p.best)} ·{" "}
                        {agoLabel(p.lastAt, now)}
                      </span>
                    </span>
                    <Sparkline values={p.trend} />
                    <span className={["acct-delta mono", p.delta > 0 ? "up" : p.delta < 0 ? "down" : ""].join(" ")}>
                      {p.runs > 1 ? `${p.delta > 0 ? "+" : ""}${Math.round(p.delta)}` : "new"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {improved && (
              <p className="hint" style={{ marginTop: 8 }}>
                Most improved: <strong>{improved.title}</strong>, {Math.round(improved.first)} → {Math.round(improved.latest)} over {improved.runs} takes.
              </p>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <div className="acct-card-head">
          <strong>When you practise</strong>
          <span className="hint" style={{ margin: 0 }}>
            last {TREND_WEEKS} weeks
          </span>
        </div>
        <div className="acct-habits">
          <div>
            <span className="acct-tile-label">Time of day</span>
            <Columns
              label="Takes by time of day"
              items={parts.map((p) => ({
                label: p.label,
                share: p.share,
                // The title is an attribute the translator rewrites, so it too has to be a
                // whole template rather than a count spliced onto a word.
                title:
                  p.count === 1
                    ? tf("{label}: 1 take", { label: p.label })
                    : tf("{label}: {n} takes", { label: p.label, n: p.count }),
              }))}
            />
          </div>
          <div>
            <span className="acct-tile-label">Day of week</span>
            <Columns label="Practice time by weekday" items={weekdays.map((w) => ({ label: w.label, share: w.share, title: `${w.name}: ${minutesLabel(w.ms)}` }))} />
          </div>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          {habit ?? "A few more takes and this will show when your practice tends to happen."}
        </p>
      </section>

      <YourSkillsCard token={token} onOpenSkills={onOpenSkills} />

      <button className="panel account-head account-head-btn" onClick={onOpenGrowth} aria-label="Open your growth over time">
        <div className="account-id">
          <strong>Your growth over time</strong>
          <span className="hint" style={{ margin: 0 }}>
            Lifetime hours, repertoire, skills and lessons — kept with your account, not this phone.
          </span>
        </div>
        <span className="account-head-go" aria-hidden="true">
          <ChevronRightIcon />
        </span>
      </button>
    </>
  );
}

function Stat({ value, label, title }: { value: number | string; label: string; title?: string }) {
  return (
    <div className="acct-stat" title={title}>
      <strong className="mono">{typeof value === "number" ? value.toLocaleString(appLocale()) : value}</strong>
      <span>{label}</span>
    </div>
  );
}
