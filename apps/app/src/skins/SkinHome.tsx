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
 * All structure is shared across the identities; skins/skins.css shapes
 * it and each skins/<id>.css colors it. Data comes from the same stores the
 * classic home reads — nothing new is persisted.
 */
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { type LibraryScore } from "../api/client.ts";
import { community, type Post } from "../api/community.ts";
import { fetchPracticePlan, type StudentPlanOut } from "../api/student.ts";
import { canLaunchRef } from "../student/launchRef.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { dayOf, groupByPiece, type PieceGroup, type SheetMap } from "../state/history.ts";
import { usePieceBests } from "../state/usePieceBests.ts";
import { useHistory } from "../state/useHistory.ts";
import { scopedKey } from "../state/accountScope.ts";
import { useTheme, type Skin } from "../state/useTheme.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useFeedEnabled } from "../state/useFeedEnabled.ts";
import { dailyQuests, questProgress } from "../state/quests.ts";
import { stepTitle, usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { useNotifications } from "../notifications/useNotifications.ts";
import { scoreBand } from "../community/share.ts";
import { notifySuccess, tapLight } from "../ui/haptics.ts";
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  GearIcon,
  MetronomeIcon,
  OpenStringsIcon,
  PersonIcon,
  PlayIcon,
  TargetIcon,
  TunerIcon,
} from "../ui/icons.tsx";
import { skinMeta } from "./index.ts";
import {
  fmtMin,
  depthLevel,
  heroRankName,
  lightLevel,
  heroTier,
  milestoneFrac,
  milestoneValue,
  nextMilestone,
} from "./milestones.ts";
import { useHeroStats } from "./useHeroStats.ts";
import { reducedMotion } from "./deep/reducedMotion.ts";
import { inkyStage } from "./deep/inkyStages.ts";
import { InkyCustomize } from "./deep/InkyCustomize.tsx";
import { pendingAwards, useDeepAwards } from "./deep/awards.ts";
import { pendingCeremonies, useDeepState } from "./deep/deepState.ts";
import { useGlimmerBalance } from "./deep/useGlimmerBalance.ts";
import { HatcheryBar } from "./deep/HatcheryBar.tsx";
import { DailyLadder } from "./deep/DailyLadder.tsx";
import { useHatcheryLedger } from "./deep/useHatcheryLedger.ts";

/** Lazy like the den was: the reveal carries its own art and easings. */
const Hatchery = lazy(() => import("./deep/Hatchery.tsx").then((m) => ({ default: m.Hatchery })));
import { dayKey } from "../state/studioTime.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useTf } from "../i18n.ts";
import { announce } from "../ui/announcer.ts";

// The den (and through it the whole three.js stage) stays OUT of the boot path:
// SkinHome renders on every launch, the den only when the player opens the
// collection. Lazy here is half the split — the other half is vite.config.ts's
// manualChunks carving three.js out of the preloaded "vendor" chunk, without
// which this dynamic import is silently undone at bundle time (the Firebase trap).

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
  /** Nothing from first run is over the home screen any more — the boot veil
   *  has lifted and the sign-up, its setup prompts and the guided tour are all
   *  done. The Deep waits for this before handing over the egg (below): an
   *  arrival that plays under the Welcome sheet is an arrival nobody saw. */
  introDone?: boolean;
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
  tuning: <TunerIcon />,
  warmup: <OpenStringsIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};

/** The egg's arrival: it sinks in, touches down (tapLight), then the water
 *  settles around it. Held in step with the `inky-egg-arrive` keyframes. */
const EGG_SETTLE_MS = 1500;
const EGG_ARRIVE_MS = 2600;

/** Time-of-day greeting — same voice as the classic home. */
function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export function SkinHome(props: SkinHomeProps) {
  const tf = useTf();
  const skin = useTheme((s) => s.skin) as Exclude<Skin, "classic">;
  const meta = skinMeta(skin);
  const stats = useHeroStats();
  const tier = heroTier(stats);
  const runs = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  // Bests come from the uncapped archive, not the 200-run cache — see
  // state/usePieceBests. Also what stops the tempo quest re-awarding a
  // "new fastest" the player already beat before the cache rolled.
  const bests = usePieceBests();
  const unread = useNotifications((s) => s.unread);
  const signedIn = useCommunityAuth((s) => s.token != null && s.user != null);
  // What practice has earned and not yet spent — shown in the corner, spent in
  // "Your Inky". Read for every skin (hooks are unconditional); only The Deep,
  // which is where accessories live, actually renders it.
  const glimmers = useGlimmerBalance();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [hatcheryOpen, setHatcheryOpen] = useState(false);
  // the two monotone writes that keep the derived purse honest (see the hook)
  useHatcheryLedger();

  // Inky answers the PLAYING, not just the poke: a graded run recorded since
  // the last home visit earns one unprompted celebration on arrival — that is
  // the loop for a seven-year-old. The stored token keeps a run from being
  // cheered twice; the freshness bound keeps a restored or synced history from
  // making him celebrate something played last Tuesday. Computed once per
  // mount, which IS "per home visit" — the tab shell remounts this screen.
  const [cheer] = useState(() => {
    // no creature on the stage → nothing to cheer with, and the token must not
    // be spent on a celebration that cannot be seen
    if (skin !== "deep" || !signedIn) return false;
    const last = runs[0];
    if (last == null) return false;
    const key = scopedKey("tentacle.deep.cheered");
    try {
      if (localStorage.getItem(key) === last.id) return false;
      localStorage.setItem(key, last.id);
    } catch {
      // degraded storage: he may over-celebrate, which beats never celebrating
    }
    return Date.now() - new Date(last.date).getTime() < 30 * 60_000;
  });

  const recent = groupByPiece(runs, bests).slice(0, 8);
  const next = nextMilestone(stats);
  const nextFrac = next ? milestoneFrac(next, stats) : 0;
  const Hero = meta.hero;

  // Publish the size the hero actually draws him at, so the den can be exactly
  // the same rather than approximately. Measuring beats deriving: the hero is
  // elastic (it takes whatever the fold leaves), and a hat shrinks him here to
  // make headroom — a rule the den has no equivalent of. Copying the rendered
  // box inherits both for free. No dependency list: it re-reads on every
  // render, which is when any of that can have changed.
  //
  // BOTH numbers have to be real, and coming back from the background is exactly
  // where they are not. iOS reports a stale — sometimes zero — `innerHeight` for a
  // frame or two while the box below already measures the settled layout, so their
  // ratio can be anything from slightly wrong to Infinity. This writes to the ROOT
  // element, so one bad frame mis-sizes the den for as long as the home screen
  // happens not to render again — and returning to the app is precisely when it
  // renders, because the intro replay (App.tsx) drives the tree through four boot
  // phases on the way in. Refuse to measure rather than latch a wrong number.
  const sizeHero = () => {
    const sw = document.querySelector(".inky-hero .inky-swim");
    if (!sw) return;
    const h = sw.getBoundingClientRect().height;
    const vh = window.innerHeight;
    if (h > 0 && vh > 0) {
      document.documentElement.style.setProperty("--inky-home-vh", String((h / vh) * 100));
    }
  };
  const sizeHeroRef = useRef(sizeHero);
  sizeHeroRef.current = sizeHero;
  useLayoutEffect(sizeHero);

  // …and measure again once the viewport settles. Skipping a bad frame above only
  // keeps the OLD number, which is just as wrong after a rotation or a return from
  // the background; the resize that follows is what makes it right. A frame's delay
  // lets iOS finish reporting the new size before it is read.
  useEffect(() => {
    let raf = 0;
    const remeasure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => sizeHeroRef.current());
    };
    window.addEventListener("resize", remeasure);
    window.addEventListener("orientationchange", remeasure);
    document.addEventListener("visibilitychange", remeasure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", remeasure);
      window.removeEventListener("orientationchange", remeasure);
      document.removeEventListener("visibilitychange", remeasure);
    };
  }, []);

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
  // Whether there is a creature at all. Inky belongs to the PLAYER — ledger,
  // look and hoard all ride on the account — so signed out The Deep shows the
  // water with nothing in it (no Inky, no egg) and the empty stage is the
  // invitation to sign in. Every other identity's hero is an object, not a
  // pet, and is unaffected.
  const hasInky = skin !== "deep" || (signedIn && deepAdopted != null);
  const deepHatchSeen = useDeepState((s) => s.hatchSeen);
  const deepEncounterSeen = useDeepState((s) => s.encounterSeen);
  const awardsDue = useDeepAwards((s) => pendingAwards(s).length);
  const hasPracticed = stats.lifetimeMin > 0 || stats.runCount > 0;
  const denWaiting =
    hasInky &&
    skin === "deep" &&
    deepAdopted != null &&
    (pendingCeremonies(stats, deepCollected).length > 0 ||
      awardsDue > 0 ||
      (!deepHatchSeen && hasPracticed) || // the egg only "waits" once it can hatch
      (!deepEncounterSeen && hasPracticed));

  // ---- the egg's arrival -------------------------------------------------
  // A brand-new player's egg is HANDED OVER, not found already floating there:
  // the first clear look at the home screen — sign-up, its setup prompts and
  // the tour all behind them — is the moment it sinks into the water and
  // settles. Once ever, per player (the ledger rides on the account), and only
  // for someone who actually has an egg: adoption marks the beat spent for
  // anyone who has already practised.
  const eggArrived = useDeepState((s) => s.eggArrived);
  const [arriving, setArriving] = useState(false);
  const arrivalRun = useRef(false);
  useEffect(() => {
    if (!hasInky || skin !== "deep" || eggArrived || arrivalRun.current) return;
    if (!props.introDone) return;
    arrivalRun.current = true;
    // Adoption only leaves this owed when the stage is still "egg", but the
    // player can have practised in between (a first take before ever opening
    // Home) — he is hatched by then and there is no arrival to play.
    if (inkyStage(stats) !== "egg") {
      useDeepState.getState().markEggArrived();
      return;
    }
    setArriving(true);
  }, [hasInky, skin, eggArrived, props.introDone, stats]);

  // Its own effect so a re-render mid-arrival cannot restart or strand it: the
  // timers hang off the `arriving` flag alone. Leaving the screen before it
  // lands simply leaves the beat unspent — it plays on the next visit.
  useEffect(() => {
    if (!arriving) return;
    // Under still water the CSS drops the descent entirely (deep.css), so the
    // beat is just as short — there is nothing left to wait for.
    const calm = reducedMotion();
    const timers = [
      window.setTimeout(() => tapLight(), calm ? 120 : EGG_SETTLE_MS),
      window.setTimeout(
        () => {
          notifySuccess();
          useDeepState.getState().markEggArrived();
          setArriving(false);
        },
        calm ? 500 : EGG_ARRIVE_MS,
      ),
    ];
    return () => timers.forEach(window.clearTimeout);
  }, [arriving]);

  // Quests today (same computation as the classic HomeWidgets).
  const now = new Date();
  const quests = questProgress(dailyQuests(dayOf(now.toISOString())), runs, now, bests);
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

  /** The one thing the hero does now. */
  const openInky = () => {
    tapLight();
    setCustomizeOpen(true);
  };

  // The collection IS the Hatchery now: the den is gone, and what a player
  // collects is what they draw. With no account there is no Inky and nothing to
  // draw for, so the door asks you in first.
  const openCollection = () => {
    tapLight();
    if (!signedIn) return props.onSignIn();
    setHatcheryOpen(true);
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
          {/* …and only while there is an Inky to spend them on */}
          {skin === "deep" && hasInky && (
            <span className="sk-purse" aria-label={tf("{n} glimmers", { n: glimmers })}>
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
            <TunerIcon />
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

      {/* The Hatchery, given the size of the thing it is.
          It sits directly under the tools rather than behind a glyph, because
          as an icon nobody found it — and it is now the only way to an
          accessory, so burying it buries the reward the whole app pays out. */}
      {skin === "deep" && hasInky && <DailyLadder />}
      {skin === "deep" && hasInky && <HatcheryBar onOpen={() => setHatcheryOpen(true)} />}

      <section className="sk-stage">
        {/* The hero belongs to the creature: touching it plays with him and
            goes nowhere. The honorific below is the door to the collection. */}
        <div className="sk-hero">
          {hasInky ? (
            <Hero
              stats={stats}
              tier={tier}
              cheer={cheer}
              arrive={arriving}
              // Touching him — or the water around him — goes to Your Inky.
              // It used to open the den and play a gesture; the den is gone,
              // and the thing a player actually wants from the octopus on the
              // home screen is the octopus.
              onSea={skin === "deep" ? openInky : undefined}
              onTap={skin === "deep" ? openInky : undefined}
            />
          ) : (
            <EmptySea signedIn={signedIn} onSignIn={props.onSignIn} />
          )}
        </div>
        {skin === "deep" && hasInky && (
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
            !signedIn && skin === "deep"
              ? "Sign in to meet Inky"
              : denWaiting
                ? "Open your collection — something is waiting"
                : "Open your collection"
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
            {/* A percentage alone vanishes on a phone: 2% of a tablet's bar is
                a visible mark, 2% of a 344px one is three pixels. Any progress
                at all is worth at least a round nub of colour; none stays
                empty, so the bar never claims a day that wasn't practised. */}
            <span
              style={{
                width: nextFrac > 0 ? `max(12px, ${Math.round(nextFrac * 100)}%)` : 0,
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

      <SkinSpotlight
        groups={recent}
        onResume={resume}
        onOpenKaraoke={props.onOpenKaraoke}
        onOpenCommunity={props.onOpenCommunity}
      />

      {/* room for the floating session pill + nav */}
      <div className="sk-tail" aria-hidden="true" />

      {customizeOpen && <InkyCustomize onClose={() => setCustomizeOpen(false)} />}
      {hatcheryOpen && (
        <Suspense fallback={null}>
          <Hatchery onClose={() => setHatcheryOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}

/**
 * The stage before there is anyone on it. Signed out, The Deep shows its water
 * and nothing in it — no Inky, no egg — because the creature is the player's
 * and there is no player yet. The whole stage is the way in, so the biggest
 * thing on the screen is also the offer rather than a decoration above one.
 *
 * Signed in it means something else entirely: the account is real but its
 * story hasn't landed on this device yet (a first launch, or an offline one),
 * and adoption refuses to read a half-restored device. That is waiting, not an
 * invitation — telling someone already signed in to sign in would be a lie —
 * so the stage just says he's on his way and holds.
 */
const FINDING = "Finding your Inky…";
const FINDING_SUB = "One moment — his den is still coming down.";

function EmptySea({ signedIn, onSignIn }: { signedIn: boolean; onSignIn: () => void }) {
  // Spoken through the app's one permanent live region (ui/announcer.ts), not by
  // aria-live on the stage: it mounts with its text already inside, which a screen
  // reader does not reliably announce, so a signed-in player whose story had not
  // landed yet heard nothing at all from an empty stage. The two lines are the
  // stage's own text nodes, so their dictionary entries serve the announcement.
  useEffect(() => {
    if (signedIn) announce(FINDING, FINDING_SUB);
  }, [signedIn]);
  if (signedIn) {
    return (
      <div className="sk-empty-sea">
        <span className="sk-empty-sea-title">{FINDING}</span>
        <span className="sk-empty-sea-sub">{FINDING_SUB}</span>
      </div>
    );
  }
  return (
    <button
      className="sk-empty-sea"
      onClick={() => {
        tapLight();
        onSignIn();
      }}
    >
      <span className="sk-empty-sea-title">Sign in to meet Inky</span>
    </button>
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
}: {
  onOpen: () => void;
  onLaunchRef?: (ref: string, title?: string) => void;
  signedIn: boolean;
}) {
  const tf = useTf();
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
    <section className="sk-today-sec">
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
            <div className="sk-plan" aria-label={tf("Suggested focus, {n} minutes", { n: plan.total_minutes })}>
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
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
  onOpenKaraoke: () => void;
  onOpenCommunity: () => void;
}) {
  // The feed is deferred (state/useFeedEnabled): while it's off the server 503s
  // this, so don't ask — an empty list hides the strip either way. The classic
  // home's copy of this tile has always had the guard; this one had not.
  const feedOn = useFeedEnabled((s) => s.enabled);
  const tf = useTf();
  const [posts, setPosts] = useState<Post[] | null>(null);
  useEffect(() => {
    if (!feedOn) {
      setPosts([]);
      return;
    }
    let live = true;
    community
      // The viewer's own token: the server only applies the block filter when
      // it knows who is asking, so an anonymous read puts someone this child
      // blocked back on their home screen.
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
    <section className="sk-spot-sec" aria-label="Recent pieces">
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
              {/* A plural "s" spliced on as its own text node is untranslatable — a
                  template keeps the whole count as one phrase for every locale. */}
              {top.totalRuns === 1 ? "1 run" : tf("{n} runs", { n: top.totalRuns })} · best {Math.round(top.best)}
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
