import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { type LibraryScore } from "../api/client.ts";
import { stepTitle, usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { community, type Post } from "../api/community.ts";
import {
  fetchPracticePlan,
  fetchStudentModel,
  type StudentEvent,
  type StudentModelOut,
  type StudentPlanOut,
} from "../api/student.ts";
import { nextCommitment, nextMilestone } from "../student/eventDates.ts";
import { canLaunchRef } from "../student/launchRef.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { groupByPiece, streakDays, type PieceGroup, type SheetMap } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { useHomeLayout } from "../state/useHomeLayout.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { HomeWidgets } from "../quests/QuestsView.tsx";
import { Mascot, streakTier } from "../quests/widgets.tsx";
import { Logo } from "../ui/Logo.tsx";
import { scoreBand } from "../community/share.ts";
import { timeAgo } from "../community/timeago.ts";
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  GearIcon,
  MetronomeIcon,
  PlayIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";

interface HomeViewProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  onOpenScales: () => void;
  /** Open what a recommendation / plan segment recommends (its server `ref`). */
  onLaunchRef?: (ref: string, title?: string) => void;
  onOpenAccount: () => void;
  /** Open the Welcome (join/sign-in) screen from the signed-out widget CTA. */
  onSignIn: () => void;
  onOpenCommunity: () => void;
  onOpenKaraoke: () => void;
  /** Resume / launch a library piece in the play-along session. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Resume an own-upload piece from its client-stored MusicXML. */
  onResumePiece: (xml: string, title: string) => void;
  /** Open the full daily practice-set screen (start / edit / record). */
  onOpenPracticeSet: () => void;
  /** Open the "Your playing" student-profile screen. Optional so the card
   *  degrades gracefully while the profile view ships separately. */
  onOpenProfile?: () => void;
}

/** Rebuild the minimal LibraryScore a play session needs from a history group.
 *  Returns null for own uploads / built-ins / scales (no resumable library id). */
function libraryScoreFromGroup(group: PieceGroup): LibraryScore | null {
  const idx = group.key.indexOf(":");
  if (idx < 0) return null;
  const source = group.key.slice(0, idx);
  const ext_id = group.key.slice(idx + 1);
  if (source === "own" || source === "builtin" || source === "scale") return null;
  const withSheet = group.runs.find((r) => r.detail?.sheetUrl);
  if (!withSheet?.detail?.sheetUrl) return null;
  return {
    uid: group.key,
    source,
    ext_id,
    title: group.title,
    musicxml_url: withSheet.detail.sheetUrl,
    kind: "musicxml",
  };
}

/** MusicXML kept client-side for this piece (own uploads), so it can be reopened
 *  directly in the play session. Returns null when the sheet was never stored or
 *  has been evicted from the bounded sheet store. */
function storedSheetXml(group: PieceGroup, sheets: SheetMap): string | null {
  for (const r of group.runs) {
    const key = r.detail?.sheetKey;
    const xml = key ? sheets[key]?.xml : undefined;
    if (xml) return xml;
  }
  return null;
}

/**
 * Home — the app's landing feed (Instagram / Tonic style): a streak + quests
 * hero, a daily-scales prompt, a peek at the community, and a "resume a piece"
 * rail (or, for new players with no history, a prompt to play something).
 * Tuner / Metronome / Settings live as small buttons in the top-right corner,
 * persistent across the app.
 */
export function HomeView({
  onOpenTuner,
  onOpenMetronome,
  onOpenNotifications,
  onOpenSettings,
  onOpenScales,
  onLaunchRef,
  onOpenAccount,
  onSignIn,
  onOpenCommunity,
  onOpenKaraoke,
  onPlayScore,
  onResumePiece,
  onOpenPracticeSet,
  onOpenProfile,
}: HomeViewProps) {
  const runs = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  const recent = groupByPiece(runs).slice(0, 8);
  const layout = useHomeLayout((s) => s.layout);
  const frozenDays = useGamification((s) => s.frozenDays);
  const streakOverride = useStreakOverride((s) => s.value);
  const streak = streakOverride != null ? streakOverride : streakDays(runs, new Date(), new Set(frozenDays));
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  // Resume a history group back into its play session (shared by both layouts).
  const resume = (g: PieceGroup) => {
    const score = libraryScoreFromGroup(g);
    if (score) return onPlayScore(score, "live");
    if (g.key.startsWith("scale:")) return onOpenScales();
    const xml = storedSheetXml(g, sheets);
    if (xml) return onResumePiece(xml, g.title);
    return onOpenKaraoke();
  };

  return (
    <div className="home-feed home-bento">
      <header className="hb-top">
        <div className="hb-id">
          <Logo size={30} className="hb-logo" />
          <div className="hb-id-text">
            <p className="hb-hello">{greeting}</p>
            <h1 className="hb-brand">
              Tentacle<span className="brand-dot">.</span>
            </h1>
          </div>
        </div>
        <div className="hb-corner">
          <button
            className="corner-btn"
            data-tour="tuner"
            aria-label="Tuner"
            title="Tuner"
            onClick={onOpenTuner}
          >
            <TuningForkIcon />
          </button>
          <button
            className="corner-btn"
            data-tour="metronome"
            aria-label="Metronome"
            title="Metronome"
            onClick={onOpenMetronome}
          >
            <MetronomeIcon />
          </button>
          <button
            className="corner-btn"
            data-tour="notifications"
            aria-label="Notifications"
            title="Notifications"
            onClick={onOpenNotifications}
          >
            <BellIcon />
          </button>
          <button className="corner-btn" data-tour="settings" aria-label="Settings" onClick={onOpenSettings}>
            <GearIcon />
          </button>
        </div>
      </header>

      {/* The dark hero — a centred splash: kicker · Inky · title · play button. */}
      <button className="hb-hero" data-tour="play" onClick={onOpenKaraoke} aria-label="Play something">
        <span className="hb-hero-rings" aria-hidden="true" />
        <span className="hb-hero-kicker">Strings karaoke</span>
        <span className="hb-hero-mascot" aria-hidden="true">
          <Mascot happy={runs.length > 0} size={110} fireEyes={streakTier(streak) >= 3} />
        </span>
        <span className="hb-hero-title">Let's play something</span>
        <span className="hb-hero-go">
          Start playing <ChevronRightIcon />
        </span>
      </button>

      <div data-tour="widgets" className="hb-stats">
        <HomeWidgets onOpen={onOpenAccount} onSignIn={onSignIn} />
      </div>

      <DailyPracticeSetPreview onOpen={onOpenPracticeSet} />

      <PlanPeek onLaunchRef={onLaunchRef} />

      <SkillsPeek onOpenProfile={onOpenProfile} />

      {layout === "spotlight" ? (
        <HomeSpotlight
          groups={recent}
          onResume={resume}
          onOpenKaraoke={onOpenKaraoke}
          onOpenCommunity={onOpenCommunity}
        />
      ) : (
        <>
          <CommunityPeek onOpenCommunity={onOpenCommunity} />
          <ResumePiece groups={recent} onOpenKaraoke={onOpenKaraoke} onResume={resume} />
        </>
      )}
    </div>
  );
}

const STEP_ICON: Record<StepKind, ReactNode> = {
  tuning: <TuningForkIcon />,
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = {
  tuning: "violet",
  warmup: "green",
  scales: "pink",
  piece: "blue",
};

/**
 * Home preview of the daily routine. Mirrors the other feed sections (Community,
 * Resume a piece): an <h2> + text action sit above in a .feed-section-head, and
 * the activities live in one bordered box below that is a single tap target —
 * pressing the box (or "Open") opens the full practice-set screen. A reminder
 * line nudges the player to finish the set, and each step shows a check once
 * it's done for the day.
 */
function DailyPracticeSetPreview({ onOpen }: { onOpen: () => void }) {
  const steps = usePracticeSet((s) => s.steps);
  const done = useDailyProgress((s) => s.done);
  const refresh = useDailyProgress((s) => s.refresh);
  // Re-sync today's checks whenever the home feed mounts (catches an overnight
  // roll-over so yesterday's completions don't linger).
  useEffect(() => refresh(), [refresh]);

  const completed = steps.filter((s) => done.includes(s.id)).length;
  const allDone = steps.length > 0 && completed >= steps.length;
  const pct = steps.length ? Math.round((completed / steps.length) * 100) : 0;
  // The first not-yet-done step is "up next" — highlighted on the path.
  const currentIdx = steps.findIndex((s) => !done.includes(s.id));
  const reminder = allDone
    ? "All done for today — nice work!"
    : completed === 0
      ? "Take a few minutes to finish today's practice set"
      : `${completed} of ${steps.length} done — finish today's set`;

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Daily practice set</h2>
        <div className="hb-head-right">
          {steps.length > 0 && (
            <span className="hb-ring" style={{ "--p": pct } as CSSProperties} aria-hidden="true">
              <span className="hb-ring-label">
                {completed}/{steps.length}
              </span>
            </span>
          )}
          <button className="text-btn" onClick={onOpen}>
            Open
          </button>
        </div>
      </div>
      <p className={`practice-reminder${allDone ? " all-done" : ""}`}>{reminder}</p>
      <button className="practice-box" onClick={onOpen} aria-label="Open daily practice set">
        <ol className="practice-list">
          {steps.map((step, i) => {
            const isDone = done.includes(step.id);
            const isCurrent = !isDone && i === currentIdx;
            return (
              <li key={step.id} className={isDone ? "done" : isCurrent ? "current" : ""}>
                <span className="practice-row preview">
                  <span className="practice-row-no mono">{i + 1}</span>
                  <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                    {STEP_ICON[step.kind]}
                  </span>
                  <span className="practice-row-text">
                    <span className="practice-row-title">
                      {stepTitle(step)}
                      {isCurrent && <span className="hb-upnext">Up next</span>}
                    </span>
                    {step.kind === "piece" && step.pieceTitle && stepTitle(step) !== step.pieceTitle && (
                      <span className="practice-row-sub">{step.pieceTitle}</span>
                    )}
                  </span>
                  <span className="practice-row-check" aria-label={isDone ? "Completed today" : undefined}>
                    {isDone && <CheckIcon />}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </button>
    </section>
  );
}

/**
 * "Resume a piece" — a rail of the player's recent pieces, tapped to jump back
 * into them. New players with no history instead see a prompt to start playing,
 * which sends them to the Karaoke screen ("Let's play something").
 */
function ResumePiece({
  groups,
  onResume,
  onOpenKaraoke,
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
  onOpenKaraoke: () => void;
}) {
  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Resume a piece</h2>
        {groups.length > 0 && (
          <button className="text-btn" onClick={onOpenKaraoke}>
            Find more
          </button>
        )}
      </div>
      {groups.length === 0 ? (
        <div className="panel feed-empty">
          <p className="hint" style={{ margin: 0 }}>
            Nothing to resume yet — start by playing something.
          </p>
          <button className="primary" onClick={onOpenKaraoke}>
            Let's play something
          </button>
        </div>
      ) : (
        <>
          {/* Featured: pick up the most recently played piece. */}
          <button className="hb-continue" onClick={() => onResume(groups[0])}>
            <span className="hb-continue-art" aria-hidden="true">
              {groups[0].title.trim()[0]?.toUpperCase() ?? "♪"}
            </span>
            <span className="hb-continue-body">
              <span className="hb-continue-kicker">Pick up where you left off</span>
              <span className="hb-continue-title">{groups[0].title}</span>
              <span className="hb-continue-sub">
                {groups[0].runs.length} run{groups[0].runs.length === 1 ? "" : "s"} · best{" "}
                {Math.round(groups[0].best)}
              </span>
            </span>
            <span className="hb-continue-go" aria-hidden="true">
              <PlayIcon />
            </span>
          </button>
          {groups.length > 1 && (
            <div className="feed-rail">
              {groups.slice(1).map((g) => (
                <button key={g.key} className="continue-card hb-resume-card" onClick={() => onResume(g)}>
                  <span className="hb-resume-art" aria-hidden="true">
                    {g.title.trim()[0]?.toUpperCase() ?? "♪"}
                    <span className={`chip grade-${scoreBand(g.best)}`}>{Math.round(g.best)}</span>
                  </span>
                  <span className="continue-title">{g.title}</span>
                  <span className="continue-sub">
                    {g.runs.length} run{g.runs.length === 1 ? "" : "s"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Spotlight layout (Settings → Home layout = "Spotlight"): the area below Daily
 * practice as a bento — a big "continue" spotlight for the most-recent piece,
 * then a 2-up grid of your other pieces and a community tile.
 */
function HomeSpotlight({
  groups,
  onResume,
  onOpenKaraoke,
  onOpenCommunity,
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
  onOpenKaraoke: () => void;
  onOpenCommunity: () => void;
}) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  useEffect(() => {
    let live = true;
    community
      .recentPosts(null)
      .then((r) => live && setPosts(r.posts.slice(0, 5)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, []);

  const top = groups[0];
  const rest = groups.slice(1, 4);
  const hasPosts = posts != null && posts.length > 0;
  const initial = (t: string) => t.trim()[0]?.toUpperCase() ?? "♪";
  const snippet = (p: Post) =>
    p.caption || (p.piece_title ? `practiced ${p.piece_title}` : "shared a run");

  return (
    <section className="feed-section hb-spot-sec">
      <div className="feed-section-head">
        <h2>Keep playing</h2>
        <button className="text-btn" onClick={onOpenKaraoke}>
          Find more
        </button>
      </div>

      {top ? (
        <button className="hb-spot" onClick={() => onResume(top)}>
          <span className="hb-spot-art" aria-hidden="true">
            {initial(top.title)}
            <span className="hb-spot-eq" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
          </span>
          <span className="hb-spot-body">
            <span className="hb-spot-kicker">Continue</span>
            <span className="hb-spot-title">{top.title}</span>
            <span className="hb-spot-meta">
              {top.runs.length} run{top.runs.length === 1 ? "" : "s"} · best {Math.round(top.best)}
            </span>
          </span>
          <span className="hb-spot-play" aria-hidden="true">
            <PlayIcon />
          </span>
        </button>
      ) : (
        <button className="hb-spot hb-spot-empty" onClick={onOpenKaraoke}>
          <span className="hb-spot-body">
            <span className="hb-spot-kicker">Get started</span>
            <span className="hb-spot-title">Play your first piece</span>
            <span className="hb-spot-meta">Your recent pieces will land here.</span>
          </span>
          <span className="hb-spot-play" aria-hidden="true">
            <PlayIcon />
          </span>
        </button>
      )}

      {(rest.length > 0 || hasPosts) && (
        <div className="hb-lower-grid">
          {rest.length > 0 && (
            <div className={`hb-mini-pieces${hasPosts ? "" : " span-2"}`}>
              <span className="hb-tile-label">Your pieces</span>
              {rest.map((g) => (
                <button key={g.key} className="hb-mini-piece" onClick={() => onResume(g)}>
                  <span className="hb-mini-title">{g.title}</span>
                  <span className={`chip grade-${scoreBand(g.best)}`}>{Math.round(g.best)}</span>
                </button>
              ))}
            </div>
          )}

          {hasPosts && (
            <button
              className={`hb-community-tile${rest.length > 0 ? "" : " span-2"}`}
              onClick={onOpenCommunity}
            >
              <span className="hb-tile-label">Community</span>
              <span className="hb-avatar-stack" aria-hidden="true">
                {posts.slice(0, 4).map((p) => (
                  <span key={p.id} className="avatar">
                    {p.author.avatar ? (
                      <img src={p.author.avatar} alt="" className="avatar-img" />
                    ) : (
                      (p.author.display_name.trim()[0] ?? "?").toUpperCase()
                    )}
                  </span>
                ))}
              </span>
              <span className="hb-community-peek">
                <strong>{posts[0].author.display_name}</strong> {snippet(posts[0])}
              </span>
              <span className="hb-tile-go">
                See all <ChevronRightIcon />
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** "intonation" -> "Intonation", "double_stops" -> "Double stops". */
function skillLabel(id: string): string {
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Today's plan — the student model's practice plan for today, segment by
 * segment with each engine's rationale as the tooltip. Renders nothing when
 * signed out / offline. Fetching it has one deliberate side effect: the server
 * journals today's n-of-1 experiment arm, so opening Home is what enrolls the
 * day in the experiment — experiment segments are marked, and their `why`
 * says exactly what is being tested.
 */
function PlanPeek({ onLaunchRef }: { onLaunchRef?: (ref: string, title?: string) => void }) {
  const [plan, setPlan] = useState<StudentPlanOut | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    fetchPracticePlan(20).then((p) => live && setPlan(p));
    return () => {
      live = false;
    };
  }, []);

  if (!plan || plan.segments.length === 0) return null;
  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Today&apos;s plan</h2>
        <span className="hint">{plan.total_minutes} min</span>
      </div>
      {/* One proportional time-budget bar rather than a row per segment: each
          block's width is its share of the day's minutes, so the plan reads as
          a shape at a glance. Startable segments stay tappable; the rationale
          is the tooltip, as before. */}
      <div style={{ display: "flex", gap: 3, height: 50 }}>
        {plan.segments.map((seg, i) => {
          const startable = Boolean(onLaunchRef && canLaunchRef(seg.ref));
          // A brass ramp — earlier segments a touch warmer — keeps the bar on
          // theme without inventing hues.
          const tint = `color-mix(in srgb, var(--accent) ${Math.max(16, 46 - i * 7)}%, var(--md-surface-container-high))`;
          const block: CSSProperties = {
            flex: `${seg.minutes} 1 0`,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 1,
            padding: "0 9px",
            background: tint,
            color: "var(--md-on-surface)",
            border: seg.experiment ? "1.5px dashed var(--accent)" : "none",
            borderRadius:
              i === 0
                ? "13px 5px 5px 13px"
                : i === plan.segments.length - 1
                  ? "5px 13px 13px 5px"
                  : 5,
            overflow: "hidden",
          };
          const label = (
            <>
              <span
                style={{
                  fontSize: "0.64rem",
                  fontWeight: 700,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {seg.title}
              </span>
              <span className="mono" style={{ fontSize: "0.7rem", fontWeight: 800 }}>
                {seg.minutes}m{seg.experiment ? " · exp" : ""}
              </span>
            </>
          );
          // A real <button> when it launches something; a plain div otherwise,
          // so nothing looks tappable that isn't.
          return startable ? (
            <button
              key={i}
              type="button"
              title={seg.why}
              aria-label={`${seg.title}, ${seg.minutes} minutes`}
              onClick={() => onLaunchRef?.(seg.ref ?? "", seg.title)}
              style={{ ...block, cursor: "pointer", font: "inherit", textAlign: "left" }}
            >
              {label}
            </button>
          ) : (
            <div key={i} title={seg.why} style={block}>
              {label}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Your skills — the student model's per-skill estimates as bars (weakest
 * first), the top open recommendation, and one behavioral insight (rotating
 * daily — the teaser for the full "Your playing" screen). Renders nothing when
 * signed out / offline (the model lives server-side); shows a starter hint
 * when signed in but no graded take has been ingested yet.
 */
/**
 * The next date that matters, as one quiet line: "🎯 Conservatoire audition —
 * in 12 days". A milestone outranks the weekly lesson (it's the thing being
 * worked toward); the lesson shows only inside its run-up, so a Tuesday lesson
 * isn't a permanent fixture on Wednesday morning.
 */
function CountdownChip({ events }: { events: StudentEvent[] }) {
  const milestone = nextMilestone(events);
  const lesson = nextCommitment(events);
  const show = milestone ?? (lesson && lesson.days <= 2 ? lesson : null);
  if (!show) return null;
  const icon = milestone ? "🎯" : "🎓";
  const when =
    show.days === 0 ? "today" : show.days === 1 ? "tomorrow" : `in ${show.days} days`;
  return (
    <p className="hint" style={{ margin: "0 0 8px" }}>
      {icon} {show.event.title} — <strong>{when}</strong>
    </p>
  );
}

function SkillsPeek({ onOpenProfile }: { onOpenProfile?: () => void }) {
  // undefined = loading, null = signed out / unreachable (render nothing).
  const [model, setModel] = useState<StudentModelOut | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    fetchStudentModel().then((m) => live && setModel(m));
    return () => {
      live = false;
    };
  }, []);

  if (!model) return null;
  const skills = Object.values(model.technical.skills)
    .filter((s) => s.level != null)
    .sort((a, b) => a.level! - b.level!);
  const rec = model.recommendations.find((r) => r.status === "open");
  // One insight a day, rotating through the model's beliefs (highest
  // confidence first) — a teaser, not the full list; that's the profile's job.
  const hyps = (model.hypotheses ?? []).slice().sort((a, b) => b.confidence - a.confidence);
  const dayIndex = Math.floor(Date.now() / 86_400_000);
  const insight = hyps.length > 0 ? hyps[dayIndex % hyps.length] : null;

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Your skills</h2>
        {onOpenProfile && (
          <button className="text-btn" onClick={onOpenProfile}>
            Your playing
          </button>
        )}
      </div>
      <CountdownChip events={model.events ?? []} />
      {skills.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          Play a graded take (karaoke, a piece, or a scale) to start your skill map.
        </p>
      ) : (
        <>
          {/* A cluster of score dials instead of a bar per row: each skill is a
              radial gauge (fill = level, colour = grade band, opacity =
              confidence — a faint dial is an early guess). Weakest first. */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 14,
              justifyContent: "center",
              padding: "2px 0 4px",
            }}
          >
            {skills.map((s) => (
              <div
                key={s.skill_id}
                title={`${s.observations} observation${s.observations === 1 ? "" : "s"} · confidence ${Math.round(
                  s.confidence * 100,
                )}%`}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 5,
                  width: 74,
                  opacity: 0.45 + 0.55 * s.confidence,
                }}
              >
                <span
                  style={{
                    position: "relative",
                    width: 54,
                    height: 54,
                    borderRadius: "50%",
                    display: "grid",
                    placeItems: "center",
                    background: `conic-gradient(var(--grade-${scoreBand(
                      s.level!,
                    )}) ${Math.max(3, s.level!)}%, var(--md-outline-variant) 0)`,
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      inset: 4,
                      borderRadius: "50%",
                      background: "var(--md-surface-container-high)",
                    }}
                  />
                  <span
                    className="mono"
                    style={{ position: "relative", fontWeight: 800, fontSize: "0.92rem" }}
                  >
                    {Math.round(s.level!)}
                  </span>
                </span>
                <span
                  style={{
                    fontSize: "0.66rem",
                    fontWeight: 600,
                    textAlign: "center",
                    lineHeight: 1.15,
                  }}
                >
                  {skillLabel(s.skill_id)}
                </span>
              </div>
            ))}
          </div>
          {insight && (
            <p className="hint" style={{ margin: "8px 0 0" }}>
              Noticed: {insight.statement} ({Math.round(insight.confidence * 100)}% sure)
            </p>
          )}
          {rec && (
            <p className="hint" style={{ margin: "4px 0 0" }}>
              Try: <strong>{rec.title}</strong> — {rec.reason}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function CommunityPeek({ onOpenCommunity }: { onOpenCommunity: () => void }) {
  const [posts, setPosts] = useState<Post[] | null>(null);

  useEffect(() => {
    let live = true;
    community
      .recentPosts(null)
      .then((r) => live && setPosts(r.posts.slice(0, 3)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, []);

  if (posts && posts.length === 0) return null; // server down / nothing to show

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Community activity</h2>
        <button className="text-btn" onClick={onOpenCommunity}>
          See all
        </button>
      </div>
      {posts == null ? (
        <p className="hint" style={{ margin: 0 }}>
          Loading…
        </p>
      ) : (
        <div className="feed-rail hb-activity-rail">
          {posts.map((p) => (
            <button key={p.id} className="hb-activity-card" onClick={onOpenCommunity}>
              <span className="hb-activity-head">
                <span className="avatar" aria-hidden="true">
                  {p.author.avatar ? (
                    <img src={p.author.avatar} alt="" className="avatar-img" />
                  ) : (
                    (p.author.display_name.trim()[0] ?? "?").toUpperCase()
                  )}
                </span>
                {p.score != null && (
                  <span className={`chip grade-${scoreBand(p.score)}`}>{Math.round(p.score)}</span>
                )}
              </span>
              <span className="hb-activity-name">{p.author.display_name}</span>
              <span className="hb-activity-text">
                {p.caption || (p.piece_title ? `practiced ${p.piece_title}` : "shared a run")}
              </span>
              <span className="hb-activity-time mono">{timeAgo(p.created_at)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
