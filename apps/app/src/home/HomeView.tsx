import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { type LibraryScore } from "../api/client.ts";
import { stepTitle, usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { community, type Post } from "../api/community.ts";
import {
  fetchPracticePlan,
  type StudentPlanOut,
} from "../api/student.ts";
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
import { useNotifications } from "../notifications/useNotifications.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useFeedEnabled } from "../state/useFeedEnabled.ts";
import { DueHomework } from "./DueHomework.tsx";
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  GearIcon,
  MetronomeIcon,
  PlayIcon,
  TargetIcon,
  OpenStringsIcon,
  TunerIcon,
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
  /** Open one of the player's classes (Community → Classes → that class) — a
   *  "Due for class" row on the Today panel. */
  onOpenClass: (classId: number) => void;
  onOpenKaraoke: () => void;
  /** Resume / launch a library piece in the play-along session. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Resume an own-upload piece from its client-stored MusicXML. */
  onResumePiece: (xml: string, title: string) => void;
  /** Open the full daily practice-set screen (start / edit / record). */
  onOpenPracticeSet: () => void;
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
  onOpenClass,
  onOpenKaraoke,
  onPlayScore,
  onResumePiece,
  onOpenPracticeSet,
}: HomeViewProps) {
  const runs = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  // The bell's badge. The count is polled by useUnreadPoll (mounted at the app
  // root) — Home only reads it, so arriving here never costs a request.
  const unread = useNotifications((s) => s.unread);
  // Inky is the player's, not the device's — signed out he simply isn't here
  // (the same rule The Deep's home follows, where he is the whole stage).
  const signedIn = useCommunityAuth((s) => s.token != null && s.user != null);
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
            <TunerIcon />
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
            className={`corner-btn${unread > 0 ? " has-badge" : ""}`}
            data-tour="notifications"
            aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
            title="Notifications"
            onClick={onOpenNotifications}
          >
            <BellIcon />
            {unread > 0 && (
              <span className="notif-badge" aria-hidden="true">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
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
        {signedIn && (
          <span className="hb-hero-mascot" aria-hidden="true">
            <Mascot happy={runs.length > 0} size={110} fireEyes={streakTier(streak) >= 3} />
          </span>
        )}
        <span className="hb-hero-title">Let's play something</span>
        <span className="hb-hero-go">
          Start playing <ChevronRightIcon />
        </span>
      </button>

      <div data-tour="widgets" className="hb-stats">
        <HomeWidgets onOpen={onOpenAccount} onSignIn={onSignIn} />
      </div>

      <TodayPanel onOpen={onOpenPracticeSet} onLaunchRef={onLaunchRef} onOpenClass={onOpenClass} />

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
  tuning: <TunerIcon />,
  warmup: <OpenStringsIcon />,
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
 * Today — the home screen's single "what should I do now" panel. It fuses two
 * things that used to sit as separate feed sections:
 *
 *   • the student model's PLAN for today (a proportional time-budget bar of
 *     suggested focus, each block launchable and carrying its rationale), shown
 *     as advisory context up top when signed in / online; and
 *   • your editable daily PRACTICE SET — the routine you actually work through,
 *     each step checking itself off once done, with a progress ring.
 *
 * The plan frames the session ("here's roughly how to spend it"); the checklist
 * is what you tap to do it and track — so both live inside ONE box, divided by a
 * hairline, rather than a floating bar above a separate card. Signed out /
 * offline the plan simply drops and the box is your routine alone. Pressing the
 * list (or "Open") opens the full practice-set screen.
 *
 * Fetching the plan has one deliberate side effect: the server journals today's
 * n-of-1 experiment arm, so surfacing it here is what enrolls the day in the
 * experiment — experiment segments are marked, and their `why` says what's tested.
 */
function TodayPanel({
  onOpen,
  onLaunchRef,
  onOpenClass,
}: {
  onOpen: () => void;
  onLaunchRef?: (ref: string, title?: string) => void;
  onOpenClass: (classId: number) => void;
}) {
  const steps = usePracticeSet((s) => s.steps);
  const done = useDailyProgress((s) => s.done);
  const refresh = useDailyProgress((s) => s.refresh);
  // Re-sync today's checks whenever the home feed mounts (catches an overnight
  // roll-over so yesterday's completions don't linger).
  useEffect(() => refresh(), [refresh]);

  const [plan, setPlan] = useState<StudentPlanOut | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetchPracticePlan(20).then((p) => live && setPlan(p));
    return () => {
      live = false;
    };
  }, []);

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

  const hasPlan = Boolean(plan && plan.segments.length > 0);

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Today</h2>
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

      {/* One box holds both halves: the suggested focus up top and the routine it
          frames below, divided by a hairline rather than split into two cards. */}
      <div className="today-box">
        {/* Suggested focus from the student model — advisory. Only present when
            signed in / online (else the box is the routine alone). */}
        {hasPlan && plan && (
          <div className="today-plan">
            <div className="today-plan-head">
              <span className="today-plan-label">Suggested focus</span>
              <span className="hint">{plan.total_minutes} min</span>
            </div>
            <PlanBar plan={plan} onLaunchRef={onLaunchRef} />
          </div>
        )}

        {/* The teacher's ask, where the loop starts: homework falling due this
            week, each row opening its class. Nothing due (or signed out) = nothing. */}
        <DueHomework onOpenClass={onOpenClass} />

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
      </div>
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
  // The feed is deferred (state/useFeedEnabled): while it's off the server 503s
  // this, so don't ask — an empty list hides the strip either way.
  const feedOn = useFeedEnabled((s) => s.enabled);
  const [posts, setPosts] = useState<Post[] | null>(null);
  useEffect(() => {
    if (!feedOn) {
      setPosts([]);
      return;
    }
    let live = true;
    community
      // The viewer's own token, not an anonymous read: the server only applies
      // the block filter when it knows who is asking (_block_exclude returns
      // nothing for a null viewer), so asking anonymously puts someone this
      // child blocked back on their home screen.
      .recentPosts(useCommunityAuth.getState().token)
      .then((r) => live && setPosts(r.posts.slice(0, 5)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, [feedOn]);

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

/**
 * The plan as one proportional time-budget bar (used inside TodayPanel): each
 * block's width is its share of the day's minutes, so the plan reads as a shape
 * at a glance rather than a row per segment. Startable segments stay tappable and
 * launch what they recommend; every block carries its engine's rationale as the
 * tooltip, and experiment arms are drawn dashed.
 */
function PlanBar({
  plan,
  onLaunchRef,
}: {
  plan: StudentPlanOut;
  onLaunchRef?: (ref: string, title?: string) => void;
}) {
  return (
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
  );
}


function CommunityPeek({ onOpenCommunity }: { onOpenCommunity: () => void }) {
  // The feed is deferred (state/useFeedEnabled): while it's off the server 503s
  // this, so don't ask — the section hides on an empty list either way.
  const feedOn = useFeedEnabled((s) => s.enabled);
  const [posts, setPosts] = useState<Post[] | null>(null);

  useEffect(() => {
    if (!feedOn) {
      setPosts([]);
      return;
    }
    let live = true;
    community
      // As above: block filtering is per viewer, so send the token.
      .recentPosts(useCommunityAuth.getState().token)
      .then((r) => live && setPosts(r.posts.slice(0, 3)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, [feedOn]);

  if (posts && posts.length === 0) return null; // feed off / server down / nothing to show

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
