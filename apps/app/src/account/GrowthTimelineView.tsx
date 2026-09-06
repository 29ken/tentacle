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
 * Two honesty rules run through the whole screen. A young account must read as
 * a beginning rather than as four years of missing data (see growth.ts
 * DEPTH_STAGES), and where the session walk is bounded (SESSION_LOG_MAX) the
 * detail says so instead of quietly under-reporting — the lifetime totals above
 * it stay complete either way.
 */
import { useEffect, useState } from "react";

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
import {
  buildTimeline,
  groupByYear,
  historyDepth,
  monthLabel,
  sessionCoverage,
  skillJourneys,
  type SkillJourney,
  type TimelineMonth,
  type TimelineYear,
} from "./growth.ts";
import { appLocale } from "../i18n.ts";

function skillLabel(id: string): string {
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div style={{ display: "grid", gap: 2 }}>
      <strong style={{ fontSize: "1.35rem", lineHeight: 1.1 }}>{value}</strong>
      <span className="hint" style={{ margin: 0 }}>
        {label}
      </span>
    </div>
  );
}

/** A month's practice drawn as a proportional bar. The scale is the busiest
 *  month on record, so the shape of a year is readable without axis labels. */
function MonthRow({ m, peakMinutes }: { m: TimelineMonth; peakMinutes: number }) {
  const width = peakMinutes > 0 ? Math.max(2, Math.round((m.minutes / peakMinutes) * 100)) : 2;
  return (
    <div style={{ display: "grid", gap: 3 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ width: 116, flexShrink: 0, fontSize: "0.82rem" }}>{monthLabel(m.month)}</span>
        <span className="meter" style={{ flex: 1, minWidth: 60, position: "relative" }}>
          <span style={{ position: "absolute", left: 0, width: `${width}%`, height: "100%" }} />
        </span>
        <span className="hint" style={{ margin: 0, flexShrink: 0 }}>
          {formatPractisedTime(m.minutes)} · {m.activeDays}d
          {m.bestScore != null && ` · best ${Math.round(m.bestScore)}`}
        </span>
      </div>
      {m.newPieces.length > 0 && (
        <span className="hint" style={{ margin: "0 0 0 116px" }}>
          Started: {m.newPieces.join(", ")}
        </span>
      )}
    </div>
  );
}

function YearBlock({ y, peakMinutes }: { y: TimelineYear; peakMinutes: number }) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <strong style={{ fontSize: "1.05rem" }}>{y.year}</strong>
        <span className="hint" style={{ margin: 0 }}>
          {formatPractisedTime(y.minutes)} over {y.activeDays} day{y.activeDays === 1 ? "" : "s"} ·{" "}
          {y.takes} graded take{y.takes === 1 ? "" : "s"}
          {y.newPieces.length > 0 && ` · ${y.newPieces.length} new piece${y.newPieces.length === 1 ? "" : "s"}`}
        </span>
      </div>
      <div style={{ display: "grid", gap: 6 }}>
        {y.months.map((m) => (
          <MonthRow key={m.month} m={m} peakMinutes={peakMinutes} />
        ))}
      </div>
    </div>
  );
}

/** A skill's before → after over the progress window. Plateaus are stated, not
 *  hidden: "no movement despite steady work" is the finding, not a blank row. */
function JourneyRow({ j }: { j: SkillJourney }) {
  const rose = j.gain > 0;
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
      <span style={{ width: 116, flexShrink: 0, fontSize: "0.85rem" }}>{skillLabel(j.skillId)}</span>
      <span className="mono" style={{ fontSize: "0.82rem" }}>
        {Math.round(j.from)} → {Math.round(j.to)}
      </span>
      <span className="chip" style={{ flexShrink: 0 }}>
        {rose ? "+" : ""}
        {Math.round(j.gain)}
      </span>
      <span className="hint" style={{ margin: 0 }}>
        {j.plateau
          ? "plateaued — flat despite continued work"
          : j.slopePerWeek != null
            ? `${j.slopePerWeek >= 0 ? "+" : ""}${j.slopePerWeek.toFixed(1)}/week`
            : `${j.observations} observations`}
      </span>
    </div>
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
    if (!username) return;
    let live = true;
    community
      .repertoire(username)
      .then((r) => live && setRepertoire(r.repertoire ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [user?.username]);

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

  const timeline = buildTimeline(sessions ?? []);
  const journeys = skillJourneys(progress?.trends ?? []);
  // Earliest of everything we can date. The account can predate its first
  // session (signed up, played a month later) and — because the log walk is
  // bounded — the oldest session we hold can be newer than the real first one,
  // so the account date is what keeps the span honest on a long history.
  const depth = historyDepth([
    user?.created_at,
    timeline.firstSession,
    ...lessons.map((l) => l.createdAt),
  ]);

  const stats = model.stats;
  const peakMinutes = Math.max(
    1,
    ...timeline.years.flatMap((y) => y.months.map((m) => m.minutes)),
  );
  const coverage = sessionCoverage(sessions, stats.sessions_count);

  const badges = ACHIEVEMENTS.filter((a) => unlocked[a.id]).map((a) => ({
    id: a.id,
    title: a.title,
    at: unlocked[a.id],
  }));

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="feed-section">
        <div className="feed-section-head">
          <h2>{depth.headline}</h2>
          <span className="hint">
            {depth.days > 0 ? `${depth.span} on record` : "nothing recorded yet"}
          </span>
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
            gap: 12,
            marginTop: 4,
          }}
        >
          <Stat value={formatPractisedTime(stats.total_minutes)} label="practised, lifetime" />
          <Stat value={String(stats.sessions_count)} label="sessions recorded" />
          <Stat
            value={`${stats.current_streak_days}d`}
            label={`current streak${lessons.length > 0 ? " (takes only)" : ""}`}
          />
          <Stat
            value={stats.best_overall_score == null ? "—" : String(Math.round(stats.best_overall_score))}
            label="best score"
          />
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          {depth.stage === "new" || depth.stage === "weeks"
            ? "Everything below fills in as you play — this page is designed to be worth opening in five years, so today it is mostly blank on purpose."
            : "These totals come from your account, not this device, and are not capped — they keep counting as long as you play."}
        </p>
      </section>

      {journeys.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>How your playing changed</h2>
            <span className="hint">
              over the last {progress?.window_days ?? 365} days
            </span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {journeys.map((j) => (
              <JourneyRow key={j.skillId} j={j} />
            ))}
          </div>
          {progress != null && progress.milestones.length > 0 && (
            <p className="hint" style={{ marginBottom: 0 }}>
              Crossed along the way: {progress.milestones.join(" · ")}
            </p>
          )}
        </section>
      )}

      <section className="feed-section">
        <div className="feed-section-head">
          <h2>Year by year</h2>
          <span className="hint">every month you played</span>
        </div>
        {coverage.state === "loading" ? (
          <p className="hint" style={{ margin: 0 }}>
            Loading your months…
          </p>
        ) : coverage.state === "unavailable" ? (
          <p className="hint" style={{ margin: 0 }}>
            Couldn&apos;t reach your session log — the totals above are from your last sync.
          </p>
        ) : timeline.years.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            No sessions on record yet. Play a graded take or run a Studio session and the first
            month appears here.
          </p>
        ) : (
          <div style={{ display: "grid", gap: 16 }}>
            {timeline.years.map((y) => (
              <YearBlock key={y.year} y={y} peakMinutes={peakMinutes} />
            ))}
          </div>
        )}
        {coverage.state === "partial" && (
          <p className="hint" style={{ marginBottom: 0 }}>
            Showing your most recent {coverage.shown} of {coverage.total} sessions. Nothing
            is lost — the older ones are still on your account, and the lifetime totals above count
            all of them.
          </p>
        )}
      </section>

      {repertoire.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>Repertoire</h2>
            <span className="hint">
              {repertoire.length} piece{repertoire.length === 1 ? "" : "s"} saved
            </span>
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {groupByYear(repertoire, (r) => r.created_at).map((g) => (
              <div key={g.year} style={{ display: "grid", gap: 2 }}>
                <strong style={{ fontSize: "0.9rem" }}>{g.year}</strong>
                {g.items.map((r) => (
                  <span key={r.id} className="hint" style={{ margin: 0 }}>
                    {r.title}
                    {r.composer ? ` — ${r.composer}` : ""}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {lessons.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>Lessons</h2>
            <span className="hint">
              {lessons.length} recorded
            </span>
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {groupByYear(lessons, (l) => l.createdAt).map((g) => (
              <div key={g.year} style={{ display: "grid", gap: 2 }}>
                <strong style={{ fontSize: "0.9rem" }}>{g.year}</strong>
                {g.items.map((l) => (
                  <span key={l.id} className="hint" style={{ margin: 0 }}>
                    {new Date(l.createdAt).toLocaleDateString(appLocale())} — {l.title}
                  </span>
                ))}
              </div>
            ))}
          </div>
          {/* States the open product decision rather than papering over it:
              growth.ts LESSONS_COUNT_AS_PRACTICE is false, matching
              notifications/schedule.ts practicedOn(). */}
          <p className="hint" style={{ marginBottom: 0 }}>
            Lesson time isn&apos;t counted toward your practice streak yet — only graded takes and
            Studio sessions are.
          </p>
        </section>
      )}

      {badges.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>Achievements</h2>
            <span className="hint">
              {badges.length} of {ACHIEVEMENTS.length} unlocked
            </span>
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {groupByYear(badges, (b) => b.at).map((g) => (
              <div key={g.year} style={{ display: "grid", gap: 2 }}>
                <strong style={{ fontSize: "0.9rem" }}>{g.year}</strong>
                {g.items.map((b) => (
                  <span key={b.id} className="hint" style={{ margin: 0 }}>
                    {new Date(b.at).toLocaleDateString(appLocale())} — {b.title}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
