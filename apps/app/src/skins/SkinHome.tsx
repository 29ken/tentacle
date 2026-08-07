/**
 * SkinHome — the identities' home screen, replacing HomeView whenever a skin
 * is active (App.tsx). Same content as the classic home — every element is
 * present — reorganized in the Opal mold: one lit hero object, then quiet
 * instrumentation.
 *
 *   wordmark + greeting · streak chip · bell · gear
 *   THE HERO (tap → the collection)  +  rank honorific (ceremonial serif)
 *   STREAK · THIS WEEK · ALL TIME     (small-caps stat row → account)
 *   level hairline (signed in)  /  sign-in invite (signed out)
 *   [ Start practicing ]              (the one loud pill)
 *   Today — plan bar + practice-set checklist (ring, up-next, Open)
 *   next-milestone card               (anticipation, rendered)
 *   tool cards (Daily set · Scales · Tuner · Metronome)
 *   Pick up where you left off        (featured + recent pieces, grade chips)
 *   Community peek                    (avatars + latest, → Community)
 *
 * All structure is shared across the four identities; skins/skins.css shapes
 * it and each skins/<id>.css colors it. Data comes from the same stores the
 * classic home reads — nothing new is persisted.
 */
import { useEffect, useState, type CSSProperties } from "react";
import { type LibraryScore } from "../api/client.ts";
import { community, type Post } from "../api/community.ts";
import { fetchPracticePlan, type StudentPlanOut } from "../api/student.ts";
import { canLaunchRef } from "../student/launchRef.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { dayOf, groupByPiece, type PieceGroup, type SheetMap } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { useTheme, type Skin } from "../state/useTheme.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useGamification } from "../state/useGamification.ts";
import { dailyQuests, levelFromXp, questProgress } from "../state/quests.ts";
import { stepTitle, usePracticeSet } from "../state/usePracticeSet.ts";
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
  TuningForkIcon,
} from "../ui/icons.tsx";
import { skinMeta, type SkinId } from "./index.ts";
import {
  fmtHours,
  fmtMin,
  heroRankName,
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

const STREAK_GLYPH: Record<SkinId, string> = {
  deep: "◉",
  hall: "♩",
  atelier: "✦",
  nocturne: "☾",
};

/** Time-of-day greeting — same voice as the classic home. */
function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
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
  const xp = useGamification((s) => s.xp);
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const recent = groupByPiece(runs).slice(0, 8);
  const next = nextMilestone(stats);
  const Hero = meta.hero;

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
    <div className="sk-home">
      {/* Per-skin atmosphere (gradients / rays / dust — pure CSS layers). */}
      <div className="sk-atmo" aria-hidden="true" />

      {/* The banner: wordmark row + hero + honorific, as one edge-to-edge
          block. The Deep fills it with its water plate (deep.css); the other
          identities leave it transparent and it reads as plain layout. */}
      <div className="sk-banner">
      <header className="sk-top">
        <div className="sk-id">
          <span className="sk-hello">{greeting()}</span>
          <span className="sk-wordmark">Tentacle</span>
        </div>
        <div className="sk-top-actions">
          <button className="sk-chip" onClick={openCollection} aria-label={`${stats.streak}-day streak — open your collection`}>
            <span className="sk-chip-glyph" aria-hidden="true">
              {STREAK_GLYPH[skin]}
            </span>
            {stats.streak}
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
        <span className="sk-stat">
          <span className="sk-label">All time</span>
          <strong className="sk-stat-num">{fmtHours(stats.lifetimeMin)}</strong>
        </span>
      </button>

      {/* Level + quests hairline (the classic HomeWidgets, quieted) — or the
          sign-in invite when the account isn't connected. */}
      {signedIn ? (
        <button className="sk-level" onClick={props.onOpenAccount}>
          <span className="sk-label">
            Level {stats.level} · {questsDone}/{quests.length} quests today
          </span>
          <span className="sk-track" aria-hidden="true">
            <span style={{ width: `${Math.round(levelFrac(xp) * 100)}%` }} />
          </span>
        </button>
      ) : (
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

      <TodayCard
        onOpen={props.onOpenPracticeSet}
        onLaunchRef={props.onLaunchRef}
        signedIn={signedIn}
      />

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

      <section className="sk-tools" aria-label="Practice tools">
        <button className="sk-tool sk-tool-set" onClick={props.onOpenPracticeSet}>
          <span className="sk-tool-art" aria-hidden="true">
            <TargetIcon />
          </span>
          <span className="sk-tool-name">Daily set</span>
        </button>
        <button className="sk-tool sk-tool-scales" onClick={props.onOpenScales}>
          <span className="sk-tool-art" aria-hidden="true">
            <TargetIcon />
          </span>
          <span className="sk-tool-name">Scales</span>
        </button>
        <button className="sk-tool sk-tool-tuner" data-tour="tuner" onClick={props.onOpenTuner}>
          <span className="sk-tool-art" aria-hidden="true">
            <TuningForkIcon />
          </span>
          <span className="sk-tool-name">Tuner</span>
        </button>
        <button
          className="sk-tool sk-tool-metronome"
          data-tour="metronome"
          onClick={props.onOpenMetronome}
        >
          <span className="sk-tool-art" aria-hidden="true">
            <MetronomeIcon />
          </span>
          <span className="sk-tool-name">Metronome</span>
        </button>
      </section>

      <section className="sk-recent" aria-label="Recent pieces">
        <div className="sk-section-head">
          <span className="sk-label">Pick up where you left off</span>
          {recent.length > 0 && (
            <button className="sk-more" onClick={props.onOpenKaraoke}>
              Find more
            </button>
          )}
        </div>
        {recent.length === 0 ? (
          <button className="sk-card sk-recent-empty" onClick={props.onOpenKaraoke}>
            <span className="sk-row-title">Nothing to resume yet</span>
            <span className="sk-recent-empty-sub">Start by playing something.</span>
          </button>
        ) : (
          <>
            <button className="sk-featured" onClick={() => resume(recent[0])}>
              <span className="sk-featured-art" aria-hidden="true">
                {recent[0].title.trim()[0]?.toUpperCase() ?? "♪"}
              </span>
              <span className="sk-featured-body">
                <span className="sk-featured-title">{recent[0].title}</span>
                <span className="sk-featured-sub">
                  {recent[0].runs.length} run{recent[0].runs.length === 1 ? "" : "s"} · best{" "}
                  {Math.round(recent[0].best)}
                </span>
              </span>
              <span className="sk-featured-go" aria-hidden="true">
                <PlayIcon />
              </span>
            </button>
            {recent.slice(1).map((g) => (
              <button key={g.key} className="sk-row" onClick={() => resume(g)}>
                <span className="sk-row-title">{g.title}</span>
                <span className="sk-row-side">
                  <span className={`sk-grade sk-grade-${scoreBand(g.best)}`}>
                    {Math.round(g.best)}
                  </span>
                  <ChevronRightIcon />
                </span>
              </button>
            ))}
          </>
        )}
      </section>

      <CommunityPeek onOpenCommunity={props.onOpenCommunity} />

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

/** XP progress into the current level, 0..1 (same NaN guard as BottomNav). */
function levelFrac(xp: number): number {
  const { into, toNext } = levelFromXp(xp);
  const ratio = into / toNext;
  return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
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
}: {
  onOpen: () => void;
  onLaunchRef?: (ref: string, title?: string) => void;
  signedIn: boolean;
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
  const currentIdx = steps.findIndex((s) => !done.includes(s.id));
  const hasPlan = Boolean(signedIn && plan && plan.segments.length > 0);

  return (
    <section className="sk-card sk-today">
      <div className="sk-section-head">
        <span className="sk-label">Today</span>
        <span className="sk-today-side">
          {steps.length > 0 && (
            <span className="sk-today-count">
              {completed}/{steps.length}
            </span>
          )}
          <button className="sk-more" onClick={onOpen}>
            Open
          </button>
        </span>
      </div>

      {hasPlan && plan && (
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
      )}

      {steps.length > 0 && (
        <button className="sk-steps" onClick={onOpen} aria-label="Open daily practice set">
          {steps.map((step, i) => {
            const isDone = done.includes(step.id);
            const isCurrent = !isDone && i === currentIdx;
            return (
              <span
                key={step.id}
                className={["sk-step", isDone ? "is-done" : "", isCurrent ? "is-current" : ""].join(" ")}
              >
                <span className="sk-step-check" aria-hidden="true">
                  {isDone && <CheckIcon />}
                </span>
                <span className="sk-step-title">{stepTitle(step)}</span>
                {isCurrent && <span className="sk-step-next">Up next</span>}
              </span>
            );
          })}
        </button>
      )}
      {steps.length > 0 && (
        <div className="sk-track" aria-hidden="true">
          <span style={{ width: `${steps.length ? Math.round((completed / steps.length) * 100) : 0}%` }} />
        </div>
      )}
    </section>
  );
}

/** Community peek — avatars + the latest post, opening the Community tab. */
function CommunityPeek({ onOpenCommunity }: { onOpenCommunity: () => void }) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  useEffect(() => {
    let live = true;
    community
      .recentPosts(null)
      .then((r) => live && setPosts(r.posts.slice(0, 4)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, []);

  if (posts == null || posts.length === 0) return null;
  const first = posts[0];
  const snippet =
    first.caption || (first.piece_title ? `practiced ${first.piece_title}` : "shared a run");
  return (
    <button className="sk-card sk-community" onClick={onOpenCommunity}>
      <div className="sk-section-head">
        <span className="sk-label">Community</span>
        <span className="sk-more">
          See all <ChevronRightIcon />
        </span>
      </div>
      <span className="sk-avatars" aria-hidden="true">
        {posts.map((p) => (
          <span key={p.id} className="sk-avatar">
            {p.author.avatar ? (
              <img src={p.author.avatar} alt="" />
            ) : (
              (p.author.display_name.trim()[0] ?? "?").toUpperCase()
            )}
          </span>
        ))}
      </span>
      <span className="sk-community-line">
        <strong>{first.author.display_name}</strong> {snippet}
      </span>
    </button>
  );
}
