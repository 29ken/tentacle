import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ChevronRightIcon, PeopleIcon, PersonIcon, ShareIcon } from "../ui/icons.tsx";
import { Mascot, StreakFlame, streakTier } from "../quests/widgets.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useTheme } from "../state/useTheme.ts";
import type { PracticeStep } from "../state/usePracticeSet.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import {
  formatDuration,
  formatPractisedTime,
  todayMs,
  weekMs,
  type StudioVisibility,
} from "../state/studioTime.ts";
import { streakDays, type PieceGroup } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { StudioView } from "../studio/StudioView.tsx";
import { DoorInky } from "../skins/deep/DoorInky.tsx";

interface KaraokeViewProps {
  /** Leave the full-screen studio flow (back arrow → previous tab). */
  onExit: () => void;
  /** "Play a piece" → the Library, opened studio-style (no bottom nav). */
  onFindMusic: () => void;
  /** Open strings & bow control warm-up (used inside the Studio). */
  onWarmup: () => void;
  /** Scales & arpeggios (used inside the Studio). */
  onScales: () => void;
  /** Tuner (used inside the Studio). */
  onOpenTuner: () => void;
  /** Metronome (used inside the Studio). */
  onOpenMetronome: () => void;
  /** Daily practice set (used inside the Studio). */
  onOpenPracticeSet: () => void;
  /** Lessons — record → transcribe → summarize (used inside the Studio). */
  onOpenLessons: () => void;
  /** Run one step of today's set straight from the studio (a `piece` step needs
   *  the router to load its MusicXML; the rest are just their tool). */
  onStartStep?: (step: PracticeStep) => void;
  /** Reopen a piece from the play history — the Repertoire studio layout's
   *  cards, and any Coach action that names a piece. */
  onResumePiece?: (group: PieceGroup) => void;
  /** Open one of the player's classes (a Coach action with a deadline). */
  onOpenClass?: (classId: number) => void;
}

/**
 * Public/friends studios are deferred on a backend budget (see the matching flag
 * in community/CommunityView.tsx, which hides the "Live now" browse list). With
 * nowhere to be discovered from, going live would only burn the 12s presence
 * heartbeat, so the door offers the private room alone. Flip to `true` to bring
 * the Friends/Everyone rooms back — presence and the room UI are untouched.
 */
const SOCIAL_STUDIOS_ENABLED = false;

/** How long the door's exit animation runs before the room opens. Must match
 *  `deep-descent-out` in skins/deep.css — the class below is what plays it. */
const DESCENT_MS = 380;

function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** One motivational line a day, rotating with the local calendar (stable for
 *  the whole day, fresh the next) — the door greets you, not a config screen. */
const MOTTOS = [
  "Make today count",
  "Small steps, big sound",
  "Every note counts",
  "Show up and play",
  "Your future self is listening",
  "Practice makes progress",
];

function dailyMotto(d: Date = new Date()): string {
  // Mixed-radix day stamp: distinct for consecutive days, constant within one.
  const stamp = d.getFullYear() * 372 + d.getMonth() * 31 + (d.getDate() - 1);
  return MOTTOS[stamp % MOTTOS.length];
}

/**
 * Karaoke — the Studio door. A "get ready to practice" screen that sits on a
 * root tab like Home or Community, so the bottom nav stays put underneath it
 * (App.tsx). One integrated ink page (no hero-card-plus-tile split): the
 * motivation lives up top — Inky, a rotating motto, streak/practice-time
 * chips — and "Start Studio" is pinned at the foot of the screen. Tapping it
 * opens the studio, forking the whole tab into StudioView (tools + the
 * sheet-music funnel) — and *that* is when the nav goes away, so the room is
 * full-screen and "Leave studio" is the way out. The session lives in
 * useStudioSession so it survives launching a tool, which unmounts this tab.
 */
export function KaraokeView({
  onExit,
  onFindMusic,
  onWarmup,
  onScales,
  onOpenTuner,
  onOpenMetronome,
  onOpenPracticeSet,
  onOpenLessons,
  onStartStep,
  onResumePiece,
  onOpenClass,
}: KaraokeViewProps) {
  const inStudio = useStudioSession((s) => s.session !== null);
  const enterStudio = useStudioSession((s) => s.enter);
  const today = useStudioSession((s) => todayMs(s.totals));
  const week = useStudioSession((s) => weekMs(s.totals));
  const signedIn = useCommunityAuth((s) => s.token !== null);
  const runs = useHistory((s) => s.runs);
  const frozenDays = useGamification((s) => s.frozenDays);
  const streakOverride = useStreakOverride((s) => s.value);
  const streak =
    streakOverride != null ? streakOverride : streakDays(runs, new Date(), new Set(frozenDays));
  const skin = useTheme((s) => s.skin);
  // only a dependency of the status-bar effect below — a theme change has to
  // re-decide whether the door under it is bright
  const mode = useTheme((s) => s.mode);
  const [descending, setDescending] = useState(false);
  const descentTimer = useRef<number | null>(null);
  useEffect(() => () => clearTimeout(descentTimer.current ?? undefined), []);

  /** Open the studio — after the door has played its exit, where it has one.
   *  Only The Deep does: its door is a column of water and leaving it is a
   *  descent (deep.css), so the light lifts away before the room arrives.
   *  Every other skin would only be waiting, which reads as lag, so they go
   *  straight in. */
  const startStudio = (visibility: StudioVisibility) => {
    if (skin !== "deep" || reducedMotion()) {
      enterStudio(visibility);
      return;
    }
    if (descending) return; // the second tap of a double-tap
    setDescending(true);
    descentTimer.current = window.setTimeout(() => {
      // The descent is one trip down, so the flag comes off at the bottom. This
      // tab is not unmounted by the studio — it forks into the room — so a flag
      // left on is still on when the session ends, and the door you walk back
      // out to is the last frame of its own fade: `both` holds the light,
      // Inky, the motto and Start at opacity 0, and the double-tap guard above
      // eats the tap that would start another session. Nothing but water.
      // Order matters: the room opens first, so the reset never renders the
      // door back at full brightness for a frame on the way in.
      enterStudio(visibility);
      setDescending(false);
    }, DESCENT_MS);
  };

  // The door runs edge to edge, all the way under the iOS status bar, so the
  // status text has to suit the door rather than the app — set it while this
  // shows and put it back on the way out (same mount/unmount pattern as the PDF
  // reader's hideStatusBar). No-op on web.
  //
  // Every door is dark except one: The Deep by day is bright water (deep.css),
  // and light-on-light would erase the clock. `html.dark` is what the theme
  // actually applied, so it answers "system" too.
  useEffect(() => {
    if (inStudio) return; // the room (StudioView) keeps the normal status bar
    const brightDoor =
      skin === "deep" &&
      typeof document !== "undefined" &&
      !document.documentElement.classList.contains("dark");
    let alive = true;
    (async () => {
      try {
        const { StatusBar, Style } = await import("@capacitor/status-bar");
        if (alive) await StatusBar.setStyle({ style: brightDoor ? Style.Light : Style.Dark });
      } catch {
        /* StatusBar plugin not available (e.g. web) — ignore. */
      }
    })();
    return () => {
      alive = false;
      (async () => {
        try {
          const { StatusBar, Style } = await import("@capacitor/status-bar");
          await StatusBar.setStyle({ style: Style.Default });
        } catch {
          /* ignore */
        }
      })();
    };
  }, [inStudio, skin, mode]);

  if (inStudio) {
    return (
      <StudioView
        onOpenTuner={onOpenTuner}
        onOpenMetronome={onOpenMetronome}
        onOpenScales={onScales}
        onOpenBowcheck={onWarmup}
        onOpenPracticeSet={onOpenPracticeSet}
        onFindMusic={onFindMusic}
        onOpenLessons={onOpenLessons}
        onStartStep={onStartStep}
        onResumePiece={onResumePiece}
        onOpenClass={onOpenClass}
      />
    );
  }

  return (
    <div className="studio-door">
      {/* One ink surface for the whole page — rings behind, back arrow on top,
          the motivation block centred, and the start CTA at the foot. */}
      <div className={descending ? "studio-door-hero is-descending" : "studio-door-hero"}>
        <span className="studio-door-rings" aria-hidden="true" />

        <div className="studio-door-top">
          <button className="studio-door-back" onClick={onExit} aria-label="Back">
            <ArrowLeftIcon />
          </button>
        </div>

        <div className="studio-door-main">
          <span className="studio-door-kicker">Studio</span>
          <span className="studio-door-mascot">
            {/* In The Deep he is the player's own photographed Inky — colourway,
                face and growth stage and all — so the character does not change
                between tabs. Every other skin keeps the classic mascot. */}
            {skin === "deep" ? (
              <DoorInky />
            ) : (
              <Mascot
                happy={today > 0 || runs.length > 0}
                size={140}
                interactive
                fireEyes={streakTier(streak) >= 3}
              />
            )}
          </span>
          <span className="studio-door-title">{dailyMotto()}</span>
          {/* No blurb explaining what the Studio is — the quote carries the page.
              The only line that earns its place is today's real practice time. */}
          {today > 0 && (
            <span className="studio-door-sub">
              {`${formatDuration(today)} practised today — back for more?`}
            </span>
          )}

          {(streak > 0 || today > 0 || week > today) && (
            <div className="studio-door-stats">
              {streak > 0 && (
                <span className="studio-door-stat">
                  <StreakFlame streak={streak} size={20} />
                  <b>{streak}</b>
                  <em>day streak</em>
                </span>
              )}
              {today > 0 && (
                <span className="studio-door-stat">
                  <b>{formatDuration(today)}</b>
                  <em>today</em>
                </span>
              )}
              {week > today && (
                <span className="studio-door-stat">
                  <b>{formatPractisedTime(Math.floor(week / 60000))}</b>
                  <em>this week</em>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="studio-door-start">
          {SOCIAL_STUDIOS_ENABLED ? (
            <>
              <span className="studio-door-label">Choose your room</span>
              <div className="studio-door-rooms">
                <button
                  className="studio-room-tile"
                  disabled={descending}
                  onClick={() => startStudio("private")}
                >
                  <span className="studio-room-ico" aria-hidden="true">
                    <PersonIcon />
                  </span>
                  <span className="studio-room-name">Just me</span>
                  <span className="studio-room-desc">A private room — no one watching.</span>
                </button>

                <button
                  className="studio-room-tile"
                  disabled={!signedIn || descending}
                  onClick={() => startStudio("friends")}
                >
                  <span className="studio-room-ico" aria-hidden="true">
                    <PeopleIcon />
                  </span>
                  <span className="studio-room-name">Friends</span>
                  <span className="studio-room-desc">Let friends drop in and cheer you on.</span>
                </button>

                <button
                  className="studio-room-tile wide"
                  disabled={!signedIn || descending}
                  onClick={() => startStudio("public")}
                >
                  <span className="studio-room-ico" aria-hidden="true">
                    <ShareIcon />
                  </span>
                  <span className="studio-room-text">
                    <span className="studio-room-name">Everyone</span>
                    <span className="studio-room-desc">
                      Go live — anyone in the community can watch you play.
                    </span>
                  </span>
                  <ChevronRightIcon />
                </button>
              </div>
              {!signedIn && (
                <p className="studio-door-hint">
                  Sign in (Account tab) to practise with friends or go live.
                </p>
              )}
            </>
          ) : (
            <button
              className="studio-door-start-btn"
              disabled={descending}
              onClick={() => startStudio("private")}
            >
              Start Studio
              <ChevronRightIcon />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
