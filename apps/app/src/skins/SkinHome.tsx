/**
 * SkinHome — the identities' home screen, replacing HomeView whenever a skin
 * is active (App.tsx). Same content as the classic home — every element is
 * present — reorganized in the Opal mold: one lit hero object, then quiet
 * instrumentation.
 *
 *   wordmark + greeting · tuner · metronome · bell · gear  (classic's corner)
 *   THE HERO (tap → the collection)  +  rank honorific (ceremonial serif)
 *   STREAK · THIS WEEK · TODAY'S QUESTS  (small-caps stat row → account)
 *   next-milestone card               (anticipation, rendered)
 *   sign-in invite                    (signed out only)
 *   [ Start practicing ]              (the one loud pill)
 *   Today — plan bar + practice-set checklist (ring, up-next, Open)
 *   Resume a piece                    (classic's featured card + album rail)
 *   Community peek                    (avatars + latest, → Community)
 *
 * All structure is shared across the four identities; skins/skins.css shapes
 * it and each skins/<id>.css colors it. Data comes from the same stores the
 * classic home reads — nothing new is persisted.
 */
import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { type LibraryScore } from "../api/client.ts";
import { community, type Post } from "../api/community.ts";
import { fetchPracticePlan, type StudentPlanOut } from "../api/student.ts";
import { canLaunchRef } from "../student/launchRef.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { dayOf, groupByPiece, type PieceGroup, type SheetMap } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { useTheme, type Skin } from "../state/useTheme.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { dailyQuests, questProgress } from "../state/quests.ts";
import { stepTitle, usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { useNotifications } from "../notifications/useNotifications.ts";
import { scoreBand } from "../community/share.ts";
import { tapLight } from "../ui/haptics.ts";
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  GearIcon,
  MetronomeIcon,
  PersonIcon,
  PlayIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
} from "../ui/icons.tsx";
import { skinMeta } from "./index.ts";
import {
  fmtMin,
  depthLevel,
  heroRankName,
  lightLevel,
  heroTier,
  milestoneValue,
  nextMilestone,
} from "./milestones.ts";
import { useHeroStats } from "./useHeroStats.ts";
import { SkinCollection } from "./SkinCollection.tsx";
import { Den } from "./deep/Den.tsx";
import { InkyCustomize } from "./deep/InkyCustomize.tsx";
import { pendingAwards, useDeepAwards } from "./deep/awards.ts";
import { pendingCeremonies, useDeepState } from "./deep/deepState.ts";
import { useGlimmerBalance } from "./deep/useGlimmerBalance.ts";
import { dayKey } from "../state/studioTime.ts";
import { useStudioSession } from "../state/useStudioSession.ts";

interface SkinHomeProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  onOpenScales: () => void;
  onOpenKaraoke: () => void;
  onOpenPracticeSet: () => void;
  onOpenCommunity: () => void;
  onOpenAccount: () => void;
  /** Open the Welcome (join/sign-in) screen from the signed-out invite. */
  onSignIn: () => void;
  /** Open what a plan segment recommends (its server `ref`). */
  onLaunchRef?: (ref: string, title?: string) => void;
  /** Resume a library piece in the play-along session. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Resume an own-upload piece from its client-stored MusicXML. */
  onResumePiece: (xml: string, title: string) => void;
}

/** Rebuild a LibraryScore from a history group whose runs carry a sheet URL
 *  (same shape HomeView's resume rail uses — kept local to honor the
 *  one-section-per-branch rule rather than exporting home internals). */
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

/** MusicXML kept client-side for this piece (own uploads / scales). */
function storedSheetXml(group: PieceGroup, sheets: SheetMap): string | null {
  for (const r of group.runs) {
    const key = r.detail?.sheetKey;
    const xml = key ? sheets[key]?.xml : undefined;
    if (xml) return xml;
  }
  return null;
}

/** Practice-set step glyphs — the classic home's own mapping. */
const STEP_ICON: Record<StepKind, ReactNode> = {
  tuning: <TuningForkIcon />,
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};

/** Time-of-day greeting — same voice as the classic home. */
function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/**
 * Focus arriving in a curtained section must draw the curtain open. At rest
 * the sections after the pill are transparent (skins.css §5z2, scroll-driven),
 * and when one is already inside the viewport the browser's focus scroll does
 * nothing — a keyboard or VoiceOver user would land on invisible content. A
 * ~100px nudge advances the scroll timeline to fully visible. No-op wherever
 * the curtain media doesn't apply, and at any real scroll position. Taps
 * can't trigger this at rest: the same block holds pointer-events: none.
 */
function openCurtain(landscapeOnly = false): void {
  if (window.scrollY >= 80) return;
  const landPhone = window.matchMedia("(orientation: landscape) and (max-height: 560px)").matches;
  if (landscapeOnly && !landPhone) return;
  if (!landPhone && !window.matchMedia("(min-width: 700px)").matches) return;
  const behavior: ScrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
  window.scrollTo({ top: 96, behavior });
}

export function SkinHome(props: SkinHomeProps) {
  const skin = useTheme((s) => s.skin) as Exclude<Skin, "classic">;
  const meta = skinMeta(skin);
  const stats = useHeroStats();
  const tier = heroTier(stats);
  const runs = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  const unread = useNotifications((s) => s.unread);
  const signedIn = useCommunityAuth((s) => s.token != null && s.user != null);
  // What practice has earned and not yet spent — shown in the corner, spent in
  // "Your Inky". Read for every skin (hooks are unconditional); only The Deep,
  // which is where accessories live, actually renders it.
  const glimmers = useGlimmerBalance();
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const recent = groupByPiece(runs).slice(0, 8);
  const next = nextMilestone(stats);
  const Hero = meta.hero;

  // Publish the size the hero actually draws him at, so the den can be exactly
  // the same rather than approximately. Measuring beats deriving: the hero is
  // elastic (it takes whatever the fold leaves), and a hat shrinks him here to
  // make headroom — a rule the den has no equivalent of. Copying the rendered
  // box inherits both for free. No dependency list: it re-reads on every
  // render, which is when any of that can have changed.
  useLayoutEffect(() => {
    const sw = document.querySelector(".inky-hero .inky-swim");
    if (!sw) return;
    const h = sw.getBoundingClientRect().height;
    if (h > 0) {
      document.documentElement.style.setProperty("--inky-home-vh", String((h / window.innerHeight) * 100));
    }
  });

  // The Deep adopts on first home render (idempotent): existing progress is
  // backfilled as already-collected so the den never queues a ceremony spam.
  // The honors scan runs alongside — it records clean-take awards durably
  // (the runs list is a capped cache; observations must outlive it).
  useEffect(() => {
    if (skin !== "deep") return;
    useDeepState.getState().ensureAdopted(stats);
    useDeepAwards.getState().sync(runs, useStudioSession.getState().totals, dayKey());
  });

  // A retrieval (or a one-time vignette) waiting at the den shows as a quiet
  // glow dot on the hero — presence, not popup.
  const deepCollected = useDeepState((s) => s.collected);
  const deepAdopted = useDeepState((s) => s.adopted);
  const deepHatchSeen = useDeepState((s) => s.hatchSeen);
  const deepEncounterSeen = useDeepState((s) => s.encounterSeen);
  const awardsDue = useDeepAwards((s) => pendingAwards(s).length);
  const hasPracticed = stats.lifetimeMin > 0 || stats.runCount > 0;
  const denWaiting =
    skin === "deep" &&
    deepAdopted != null &&
    (pendingCeremonies(stats, deepCollected).length > 0 ||
      awardsDue > 0 ||
      (!deepHatchSeen && hasPracticed) || // the egg only "waits" once it can hatch
      (!deepEncounterSeen && hasPracticed));

  // Quests today (same computation as the classic HomeWidgets).
  const now = new Date();
  const quests = questProgress(dailyQuests(dayOf(now.toISOString())), runs, now);
  const questsDone = quests.filter((q) => q.done).length;

  // Same resume routing as the classic home: library piece → play session,
  // scale → scales screen, stored own sheet → its play session, else karaoke.
  const resume = (g: PieceGroup) => {
    const score = libraryScoreFromGroup(g);
    if (score) return props.onPlayScore(score, "live");
    if (g.key.startsWith("scale:")) return props.onOpenScales();
    const xml = storedSheetXml(g, sheets);
    if (xml) return props.onResumePiece(xml, g.title);
    return props.onOpenKaraoke();
  };

  const openCollection = () => {
    tapLight();
    setCollectionOpen(true);
  };

  return (
    <div
      className="sk-home"
      // The two ladders, as dials the scene reads: hours take you deeper (the
      // water darkens and cools), streak lights it back up. Your record is the
      // weather on the home screen, not a shelf you have to go and visit.
      style={
        {
          "--sk-depth": depthLevel(stats),
          "--sk-lume": lightLevel(stats),
        } as CSSProperties
      }
    >
      {/* Per-skin atmosphere (gradients / rays / dust — pure CSS layers). */}
      <div className="sk-atmo" aria-hidden="true" />

      {/* The fold — everything down to the pill, sized to ONE screen on every
          device (skins.css .sk-fold). The hero is the only elastic member, so
          a shorter phone takes its millimetres out of the picture and the
          rhythm below it stays exactly as designed. */}
      <div className="sk-fold">
        {/* The banner: wordmark row + hero + honorific, as one edge-to-edge
            block. The Deep fills it with its water plate (deep.css); the other
            identities leave it transparent and it reads as plain layout. */}
        <div className="sk-banner">
        <header className="sk-top">
          <div className="sk-id">
            <span className="sk-hello">{greeting()}</span>
            <span className="sk-wordmark">Tentacle</span>
          </div>
          {/* The classic home's corner, in this world's voice: the two tools you
              reach for mid-practice sit here rather than as cards further down.
              The purse leads the row: what practice has earned is worth seeing
              without opening the shop, and it only exists where it can be spent
              (The Deep's accessories). */}
          <div className="sk-top-actions">
            {skin === "deep" && (
              <span className="sk-purse" aria-label={`${glimmers} glimmers`}>
                <i aria-hidden="true">✦</i>
                {glimmers}
              </span>
            )}
            <button
              className="sk-iconbtn"
              data-tour="tuner"
              aria-label="Tuner"
              title="Tuner"
              onClick={props.onOpenTuner}
            >
              <TuningForkIcon />
            </button>
            <button
              className="sk-iconbtn"
              data-tour="metronome"
              aria-label="Metronome"
              title="Metronome"
              onClick={props.onOpenMetronome}
            >
              <MetronomeIcon />
            </button>
            <button
              className="sk-iconbtn"
              data-tour="notifications"
              aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
              onClick={props.onOpenNotifications}
            >
              <BellIcon />
              {unread > 0 && (
                <span className="sk-badge" aria-hidden="true">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </button>
            <button
              className="sk-iconbtn"
              data-tour="settings"
              aria-label="Settings"
              onClick={props.onOpenSettings}
            >
              <GearIcon />
            </button>
          </div>
        </header>

        <section className="sk-stage">
          {/* The hero belongs to the creature: touching it plays with him and
              goes nowhere. The honorific below is the door to the collection. */}
          <div className="sk-hero">
            <Hero stats={stats} tier={tier} onSea={skin === "deep" ? openCollection : undefined} />
          </div>
          {skin === "deep" && (
            <button
              className="sk-customize"
              onClick={() => {
                tapLight();
                setCustomizeOpen(true);
              }}
              aria-label="Customize your Inky"
            >
              Your Inky
            </button>
          )}
          <button
            className="sk-rank"
            onClick={openCollection}
            aria-label={
              denWaiting ? "Open your collection — something is waiting" : "Open your collection"
            }
          >
            <span className="sk-label">{meta.axisLabel}</span>
            <span className="sk-rank-name">
              {heroRankName(skin, stats)}
              <ChevronRightIcon />
            </span>
            {denWaiting && <span className="sk-den-waiting" aria-hidden="true" />}
          </button>
        </section>
        </div>

        {/* The instruments under the stage. `display: contents` normally, so
            this box is invisible to the layout; a phone on its side turns it
            into a real column and moves it BELOW the pill (skins.css §5z) —
            ~390px of height cannot hold it between the sea and the pill. */}
        <div className="sk-fold-rest" onFocus={() => openCurtain(true)}>
          <button
            className="sk-stats"
            data-tour="widgets"
            aria-label="Practice stats — open your account"
            onClick={props.onOpenAccount}
          >
            <span className="sk-stat">
              <span className="sk-label">Streak</span>
              <strong className="sk-stat-num">
                {stats.streak}
                <em>d</em>
              </strong>
            </span>
            <span className="sk-stat">
              <span className="sk-label">This week</span>
              <strong className="sk-stat-num">{fmtMin(stats.weekMin)}</strong>
            </span>
            {/* Today's quests — the classic home's third widget, same fraction. */}
            <span className="sk-stat">
              <span className="sk-label">Today's quests</span>
              <strong className="sk-stat-num">
                {questsDone}/{quests.length}
              </strong>
            </span>
          </button>

          {/* What's being worked towards, right above the pill that starts it. */}
          {next && (
            <button className="sk-card sk-next" onClick={openCollection}>
              <div className="sk-next-text">
                <span className="sk-label">Next — {next.names[skin]}</span>
                <span className="sk-next-frac">
                  {Math.floor(milestoneValue(next, stats))}/{next.threshold}
                  {next.axis === "hours" ? "h" : " days"}
                </span>
              </div>
              <div className="sk-track" aria-hidden="true">
                <span
                  style={{
                    width: `${Math.round((milestoneValue(next, stats) / next.threshold) * 100)}%`,
                  }}
                />
              </div>
            </button>
          )}

          {/* Sign-in invite when the account isn't connected (streak/XP/quests
              live there), else nothing — the stat row is the account's door. */}
          {!signedIn && (
            <button className="sk-signin" onClick={props.onSignIn}>
              <span className="sk-signin-icon" aria-hidden="true">
                <PersonIcon filled />
              </span>
              <span className="sk-signin-text">
                <strong>Sign in</strong>
                <span>Track your streak, XP &amp; quests</span>
              </span>
              <ChevronRightIcon />
            </button>
          )}

        </div>

        <button
          className="sk-cta"
          data-tour="play"
          onClick={() => {
            tapLight();
            props.onOpenKaraoke();
          }}
        >
          Start practicing
        </button>
      </div>

      <TodayCard
        onOpen={props.onOpenPracticeSet}
        onLaunchRef={props.onLaunchRef}
        signedIn={signedIn}
        onFocus={() => openCurtain()}
      />

      <SkinSpotlight
        groups={recent}
        onResume={resume}
        onOpenKaraoke={props.onOpenKaraoke}
        onOpenCommunity={props.onOpenCommunity}
        onFocus={() => openCurtain()}
      />

      {/* room for the floating session pill + nav */}
      <div className="sk-tail" aria-hidden="true" />

      {customizeOpen && <InkyCustomize onClose={() => setCustomizeOpen(false)} />}

      {collectionOpen &&
        (skin === "deep" ? (
          <Den stats={stats} onClose={() => setCollectionOpen(false)} />
        ) : (
          <SkinCollection skin={skin} stats={stats} onClose={() => setCollectionOpen(false)} />
        ))}
    </div>
  );
}

/**
 * Today — the classic TodayPanel reorganized: the student model's plan as a
 * proportional bar (launchable segments, dashed experiment arms), then the
 * daily practice-set checklist with its ring and up-next marker.
 */
function TodayCard({
  onOpen,
  onLaunchRef,
  signedIn,
  onFocus,
}: {
  onOpen: () => void;
  onLaunchRef?: (ref: string, title?: string) => void;
  signedIn: boolean;
  /** Focus entering the section — the home opens the scroll curtain with it. */
  onFocus?: () => void;
}) {
  const steps = usePracticeSet((s) => s.steps);
  const done = useDailyProgress((s) => s.done);
  const refresh = useDailyProgress((s) => s.refresh);
  // Re-sync today's checks on mount (overnight roll-over), same as classic.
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
  const currentIdx = steps.findIndex((s) => !done.includes(s.id));
  const hasPlan = Boolean(signedIn && plan && plan.segments.length > 0);
  const reminder = allDone
    ? "All done for today — nice work!"
    : completed === 0
      ? "Take a few minutes to finish today's practice set"
      : `${completed} of ${steps.length} done — finish today's set`;

  return (
    <section className="sk-today-sec" onFocus={onFocus}>
      <div className="sk-section-head">
        <span className="sk-label">Today</span>
        <span className="sk-today-side">
          {steps.length > 0 && (
            <span className="sk-ring" style={{ "--p": pct } as CSSProperties} aria-hidden="true">
              <span className="sk-ring-label">
                {completed}/{steps.length}
              </span>
            </span>
          )}
          <button className="sk-more" onClick={onOpen}>
            Open
          </button>
        </span>
      </div>

      {/* One box holds both halves — the suggested focus and the routine it
          frames — divided by a hairline, exactly as the classic home does. */}
      <div className="sk-today-box">
        {hasPlan && plan && (
          <div className="sk-today-plan">
            <div className="sk-today-plan-head">
              <span className="sk-today-plan-label">Suggested focus</span>
              <span className="sk-today-plan-min">{plan.total_minutes} min</span>
            </div>
            <div className="sk-plan" aria-label={`Suggested focus, ${plan.total_minutes} minutes`}>
              {plan.segments.map((seg, i) => {
                const startable = Boolean(onLaunchRef && canLaunchRef(seg.ref));
                const style: CSSProperties = {
                  flex: `${seg.minutes} 1 0`,
                  borderStyle: seg.experiment ? "dashed" : "solid",
                };
                const label = (
                  <>
                    <span className="sk-plan-title">{seg.title}</span>
                    <span className="sk-plan-min">{seg.minutes}m</span>
                  </>
                );
                return startable ? (
                  <button
                    key={i}
                    className="sk-plan-seg"
                    style={style}
                    title={seg.why}
                    onClick={() => onLaunchRef?.(seg.ref!, seg.title)}
                  >
                    {label}
                  </button>
                ) : (
                  <div key={i} className="sk-plan-seg" style={style} title={seg.why}>
                    {label}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <p className={`sk-practice-reminder${allDone ? " all-done" : ""}`}>{reminder}</p>
        <button className="sk-practice-box" onClick={onOpen} aria-label="Open daily practice set">
          <ol className="sk-practice-list">
            {steps.map((step, i) => {
              const isDone = done.includes(step.id);
              const isCurrent = !isDone && i === currentIdx;
              return (
                <li key={step.id} className={isDone ? "done" : isCurrent ? "current" : ""}>
                  <span className="sk-practice-row">
                    <span className="sk-practice-row-no">{i + 1}</span>
                    <span className="sk-practice-row-icon" aria-hidden="true">
                      {STEP_ICON[step.kind]}
                    </span>
                    <span className="sk-practice-row-text">
                      <span className="sk-practice-row-title">
                        {stepTitle(step)}
                        {isCurrent && <span className="sk-upnext">Up next</span>}
                      </span>
                      {step.kind === "piece" &&
                        step.pieceTitle &&
                        stepTitle(step) !== step.pieceTitle && (
                          <span className="sk-practice-row-sub">{step.pieceTitle}</span>
                        )}
                    </span>
                    <span
                      className="sk-practice-row-check"
                      aria-label={isDone ? "Completed today" : undefined}
                    >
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
 * The foot of the home screen in the classic home's "Spotlight" layout
 * (Settings → Home layout = Spotlight): one big Continue card for the most
 * recent piece, then a 2-up grid holding your other pieces and a community
 * tile. Same shape as the classic; this skin's colors and type.
 */
function SkinSpotlight({
  groups,
  onResume,
  onOpenKaraoke,
  onOpenCommunity,
  onFocus,
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
  onOpenKaraoke: () => void;
  onOpenCommunity: () => void;
  /** Focus entering the section — the home opens the scroll curtain with it. */
  onFocus?: () => void;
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
    <section className="sk-spot-sec" aria-label="Recent pieces" onFocus={onFocus}>
      <div className="sk-section-head">
        <span className="sk-label">Keep playing</span>
        <button className="sk-more" onClick={onOpenKaraoke}>
          Find more
        </button>
      </div>

      {top ? (
        <button className="sk-spot" onClick={() => onResume(top)}>
          <span className="sk-spot-art" aria-hidden="true">
            {initial(top.title)}
            <span className="sk-spot-eq" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
          </span>
          <span className="sk-spot-body">
            <span className="sk-spot-kicker">Continue</span>
            <span className="sk-spot-title">{top.title}</span>
            <span className="sk-spot-meta">
              {top.runs.length} run{top.runs.length === 1 ? "" : "s"} · best {Math.round(top.best)}
            </span>
          </span>
          <span className="sk-spot-play" aria-hidden="true">
            <PlayIcon />
          </span>
        </button>
      ) : (
        <button className="sk-spot sk-spot-empty" onClick={onOpenKaraoke}>
          <span className="sk-spot-body">
            <span className="sk-spot-kicker">Get started</span>
            <span className="sk-spot-title">Play your first piece</span>
            <span className="sk-spot-meta">Your recent pieces will land here.</span>
          </span>
          <span className="sk-spot-play" aria-hidden="true">
            <PlayIcon />
          </span>
        </button>
      )}

      {(rest.length > 0 || hasPosts) && (
        <div className="sk-lower-grid">
          {rest.length > 0 && (
            <div className={`sk-mini-pieces${hasPosts ? "" : " span-2"}`}>
              <span className="sk-tile-label">Your pieces</span>
              {rest.map((g) => (
                <button key={g.key} className="sk-mini-piece" onClick={() => onResume(g)}>
                  <span className="sk-mini-title">{g.title}</span>
                  <span className={`sk-grade sk-grade-${scoreBand(g.best)}`}>
                    {Math.round(g.best)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {hasPosts && (
            <button
              className={`sk-community-tile${rest.length > 0 ? "" : " span-2"}`}
              onClick={onOpenCommunity}
            >
              <span className="sk-tile-label">Community</span>
              <span className="sk-avatars" aria-hidden="true">
                {posts.slice(0, 4).map((p) => (
                  <span key={p.id} className="sk-avatar">
                    {p.author.avatar ? (
                      <img src={p.author.avatar} alt="" />
                    ) : (
                      (p.author.display_name.trim()[0] ?? "?").toUpperCase()
                    )}
                  </span>
                ))}
              </span>
              <span className="sk-community-peek">
                <strong>{posts[0].author.display_name}</strong> {snippet(posts[0])}
              </span>
              <span className="sk-tile-go">
                See all <ChevronRightIcon />
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
