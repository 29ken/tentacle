import { track } from "./analytics/track.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Tuner } from "./tuner/Tuner.tsx";
import { StudentProfileView } from "./student/StudentProfileView.tsx";
import { LessonsView } from "./lessons/LessonsView.tsx";
import { Metronome } from "./metronome/Metronome.tsx";
import { ScalePractice, type ScalePreset } from "./scales/ScalePractice.tsx";
import { foundationPreset } from "./practice/foundation.ts";
import { useFoundation } from "./practice/useFoundation.ts";
import { instrumentSpec, useInstrument } from "./state/useInstrument.ts";
import { BowCheck } from "./practice/BowCheck.tsx";
import { PracticeSetView } from "./practice/PracticeSetView.tsx";
import type { Homework } from "./practice/homework.ts";
import { ScorePractice } from "./components/ScorePractice.tsx";
import { LibraryHome } from "./library/LibraryHome.tsx";
import { useActiveScore, type ScoreMode } from "./library/useActiveScore.ts";
import { useGeneratedSheets } from "./library/generatedSheets.ts";
import { useHistory } from "./state/useHistory.ts";
import type { PieceGroup } from "./state/history.ts";
import { resolveResume } from "./studio/resumeGroup.ts";
import { usePendingPiece } from "./state/usePendingPiece.ts";
import { usePendingPassage } from "./state/usePendingPassage.ts";
import { piecePassage } from "./api/community.ts";
import { usePracticeSet, type PracticeStep, type StepKind } from "./state/usePracticeSet.ts";
import { api, type LibraryScore } from "./api/client.ts";
import { parseRef } from "./student/launchRef.ts";
import {
  ArrowLeftIcon,
  BellIcon,
  GearIcon,
  MetronomeIcon,
  MicIcon,
  OpenStringsIcon,
  PersonIcon,
  TargetIcon,
  TrophyIcon,
  TuneIcon,
  TunerIcon,
} from "./ui/icons.tsx";
import { CommunityView } from "./community/CommunityView.tsx";
import { AgeGatePrompt } from "./community/AgeGatePrompt.tsx";
import { ClaimAnonPrompt } from "./account/ClaimAnonPrompt.tsx";
import { HomeView } from "./home/HomeView.tsx";
import { SkinHome } from "./skins/SkinHome.tsx";
import { useTheme } from "./state/useTheme.ts";
import { KaraokeView } from "./karaoke/KaraokeView.tsx";
import { AccountView } from "./account/AccountView.tsx";
import { GrowthTimelineView } from "./account/GrowthTimelineView.tsx";
import { BadgeCabinetView } from "./account/BadgeCabinetView.tsx";
import { BottomNav, type RootTab } from "./ui/BottomNav.tsx";
import { PreviewPanel } from "./ui/PreviewPanel.tsx";
import { useDailyProgress } from "./state/useDailyProgress.ts";
import { useImports } from "./state/useImports.ts";
import { useReaderSession } from "./state/useReaderSession.ts";
import { useGamificationEngine } from "./state/useGamification.ts";
import { useCommunityAuth } from "./state/useCommunityAuth.ts";
import { useFeedEnabled } from "./state/useFeedEnabled.ts";
import { useLessonsEnabled } from "./state/useLessonsEnabled.ts";
import { useNotificationScheduler } from "./notifications/useNotificationScheduler.ts";
import { useUnreadPoll } from "./notifications/useUnreadPoll.ts";
import { setPushOpenHandler } from "./notifications/push.ts";
import { parseNotificationRef, type NotificationTarget } from "./notifications/render.ts";
import { useStatsSync } from "./state/useStatsSync.ts";
import { useAnalytics } from "./analytics/useAnalytics.ts";
import { usePracticeSync } from "./state/usePracticeSync.ts";
import { useShelfSync } from "./library/shelf/shelfSync.ts";
import { useStudioTicker } from "./state/useStudioTicker.ts";
import { useSharedImport } from "./state/useSharedImport.ts";
import { usePendingShare } from "./state/usePendingShare.ts";
import { OfflineBar } from "./ui/OfflineBar.tsx";
import { SheetPrefsPrompt } from "./onboarding/SheetPrefsPrompt.tsx";
import { useStudioStatsSync } from "./state/useStudioStatsSync.ts";
import { useStudioPresence } from "./state/useStudioPresence.ts";
import { usePrefetchRepertoire } from "./state/usePrefetchRepertoire.ts";
import { useConnectivityWatchdog } from "./state/useConnectivityWatchdog.ts";
import { Logo } from "./ui/Logo.tsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { useSwipeBack } from "./ui/useSwipeBack.ts";
import {
  leaveApp,
  overlayOnScreen,
  shellBack,
  useBackButton,
  type ShellBack,
} from "./ui/hardwareBack.ts";
import { prefetchScoreViewers } from "./ui/osmdView.ts";
import { playStartupSound, cancelStartupSound } from "./boot/startupSound.ts";
import { SettingsView } from "./settings/SettingsView.tsx";
import { NotificationsView } from "./notifications/NotificationsView.tsx";
import { isOnboarded, SoundCheck, SoundCheckBanner } from "./onboarding/SoundCheck.tsx";
import { IntentPrompt } from "./onboarding/IntentPrompt.tsx";
import { Tour } from "./tour/Tour.tsx";
import { isTourSeen, markTourSeen } from "./tour/tour.ts";
import { Welcome, isWelcomeSeen, markWelcomeSeen } from "./onboarding/Welcome.tsx";
import { WelcomeBack } from "./onboarding/WelcomeBack.tsx";
import { StudioMiniBar } from "./studio/StudioMiniBar.tsx";
import { BreakScreen } from "./studio/BreakScreen.tsx";
import { StudioAwayBar } from "./studio/StudioAwayBar.tsx";
import { StudioBrowseBar } from "./studio/StudioBrowseBar.tsx";
import { StudioTimePill } from "./studio/StudioTimePill.tsx";
import { useFullscreenReader } from "./state/useFullscreenReader.ts";
import { useHomeShowing } from "./state/useHomeShowing.ts";
import { useStudioPlayingMonitor } from "./studio/useStudioPlayingMonitor.ts";
import { useStudioShield } from "./studio/useStudioShield.ts";
import { studioScreenKind, studioShouldListen } from "./studio/studioScreens.ts";
import { useStudioActivityWatch } from "./studio/activitySignal.ts";
import { StudioSummary } from "./studio/StudioSummary.tsx";
import { useStudioSession } from "./state/useStudioSession.ts";
import { useSessionLock, useStudioLock } from "./state/useSessionLock.ts";
import { LockPrompt } from "./ui/LockPrompt.tsx";

/** Full-screen views pushed over the tab shell (own app bar + back; no nav bar). */
type Push =
  | "tuner"
  | "metronome"
  | "notifications"
  | "scales"
  | "play"
  | "settings"
  | "soundcheck"
  | "bowcheck"
  | "practiceset"
  | "skills"
  | "growth"
  | "badges"
  | "profile"
  | "lessons";

/** Pushed views where a bad mic setup would corrupt grading — they get the nudge. */
const NUDGE_PUSHES: Push[] = ["tuner", "scales", "play"];

interface PushMeta {
  title: string;
  icon: ReactNode;
  hue: string;
  /** Wider main column (notation-heavy). */
  wide?: boolean;
}

const PUSH_META: Record<Push, PushMeta> = {
  tuner: { title: "Tuner", icon: <TunerIcon />, hue: "violet" },
  metronome: { title: "Metronome", icon: <MetronomeIcon />, hue: "cyan" },
  notifications: { title: "Notifications", icon: <BellIcon />, hue: "violet" },
  scales: { title: "Scales & arpeggios", icon: <TargetIcon />, hue: "pink" },
  bowcheck: { title: "Bow control", icon: <OpenStringsIcon />, hue: "green" },
  practiceset: { title: "Daily practice set", icon: <TargetIcon />, hue: "pink" },
  play: { title: "Karaoke", icon: <MicIcon />, hue: "blue", wide: true },
  settings: { title: "Settings", icon: <GearIcon />, hue: "violet" },
  soundcheck: { title: "Sound Check", icon: <TuneIcon />, hue: "violet" },
  skills: { title: "Your playing", icon: <TargetIcon />, hue: "violet" },
  growth: { title: "Your growth", icon: <TargetIcon />, hue: "green" },
  badges: { title: "Achievements", icon: <TrophyIcon />, hue: "green" },
  profile: { title: "Your profile", icon: <PersonIcon />, hue: "blue" },
  lessons: { title: "Lessons", icon: <MicIcon />, hue: "violet" },
};

/** Timing tracks the CSS page-turn animation (see styles.css "Motion"). */
const TURN_MS = 220;

/**
 * How deep the pushed-screen stack may get. Real chains are two or three deep
 * (practice set → tuner, Settings → Sound Check); the cap only exists so a
 * screen that can reach itself round a loop can't grow the stack forever.
 */
const MAX_PUSH_DEPTH = 6;

/**
 * Boot sequence: a blank hold, then the mark inks itself in (with the chime),
 * then the veil lifts off. These MUST track the matching custom properties in
 * styles.css ".boot" / ".boot-quick" — the phases advance on these timers while
 * the animations run on those, so a change to one without the other shows a
 * half-drawn logo or a dead pause.
 *
 * `full` is the ~6s ceremony with the chime, and it belongs to a LAUNCH: the app
 * starting up, whether that's the first time ever or after the user swiped it out
 * of the switcher. `quick` is the same choreography in ~1.3s and silent, and it
 * belongs to a REPLAY — the app was never closed, it just sat in the background a
 * while, so this is a "welcome back" rather than an opening.
 *
 * The two cases separate themselves: a swipe-out kills the process, so reopening
 * mounts this component afresh (launch), while a return from the background does
 * not (replay, armed from the foreground listener below).
 */
const BOOT_TIMING = {
  full: { blank: 800, draw: 3400, reveal: 1800 },
  quick: { blank: 100, draw: 800, reveal: 380 },
} as const;

/** Re-play the intro (animation only — see above) when the app returns after this
 *  long in the background, so coming back feels like arriving, not resuming. */
const REPLAY_AFTER_MS = 180_000; // 3 minutes

/**
 * App shell — Material 3 Expressive. A persistent bottom tab bar (Home ·
 * Community · Karaoke · Library · Account) is the primary navigation; tools and
 * practice sessions open as full-screen pushed views with a back control. The
 * Tuner and Metronome live in the home screen's top-right corner.
 */
export function App() {
  // Keeps quests/XP/badges in step with practice history from every section.
  useGamificationEngine();
  // Arm on-device practice + streak reminders from history/prefs (no-op off iOS).
  useNotificationScheduler();
  // Keep the bell's unread badge current, and register this device for push
  // (both no-ops signed out; push is additionally a no-op without the plugin).
  useUnreadPoll();
  // Mirror XP + unlocked badges up to the community profile while signed in.
  useStatsSync();
  // Record coarse, opt-out-able product-usage events and flush them to our
  // own backend (no third-party SDK). app_open fires from here.
  useAnalytics();
  // Back up + restore practice history/streaks/badges to the account, so signing
  // in (after a reinstall or on a new device) brings everything back.
  usePracticeSync();
  // …and the same for the library's shelf: which pieces are on it, the folders they
  // are filed in, the order every view was dragged into, and the names they were
  // given. Mounted here rather than in the Library tab so a shelf reorganised on
  // another device is already waiting when that tab is first opened.
  useShelfSync();
  // Read the bearer token out of secure storage once at boot (Keychain/Keystore
  // on device). Idempotent; web hydrates synchronously so this is a no-op there.
  useEffect(() => {
    void useCommunityAuth.getState().hydrate();
  }, []);
  // Drive the Studio practice clock (accrual + break-on-silence) from the app
  // root, so it keeps counting while a tool is open over the karaoke tab.
  useStudioTicker();
  // Mirror Studio practice minutes up to the account (leaderboard + profile stat).
  useStudioStatsSync();
  // Publish live presence while a public/friends studio session is open, so
  // others can find, join and watch it (no-op for private / signed-out).
  useStudioPresence();
  // Warm the offline caches (note timelines + MusicXML) for the player's saved
  // repertoire while online, so those pieces can be live-graded with no connection.
  usePrefetchRepertoire();
  // Recover from a stale "offline": actively re-probe the server so the app flips back
  // online on its own instead of staying stuck when it wrongly thinks it's offline.
  useConnectivityWatchdog();
  // A studio session is live (so the "in the studio" mini-bar can follow the
  // player onto other tabs). Only flips on enter/leave, not every clock tick.
  const studioActive = useStudioSession((s) => s.session !== null);
  // "Lock into practice" (Settings): while a session is live, drive the device
  // lock (Assessment Mode / Guided Access) plus a screen wake lock. Ambient
  // sessions (auto-started by a graded run — see ensureAmbient) don't engage
  // it: locking the device is the deliberate studio's contract, not a side
  // effect of tapping a scale. Walking into the room adopts the session and
  // arms the lock from then on.
  const studioAdopted = useStudioSession(
    (s) => s.session !== null && s.session.origin !== "ambient",
  );
  const lockDuringPractice = useSessionLock((s) => s.lockDuringPractice);
  useStudioLock(studioAdopted && lockDuringPractice);
  // The other half of the same setting, and the half that works on a phone with
  // no entitlement: notice a trip into another app, call the player back, and
  // account for it on their return. Guards the same sessions the lock does —
  // an ambient session started by tapping a scale never asked to be defended.
  const shield = useSessionLock((s) => s.shield);
  useStudioShield(shield, studioAdopted);
  // Which UI identity is active (Settings → Appearance). Classic renders the
  // shipped HomeView; any skin swaps in the hero home (skins/SkinHome).
  const skin = useTheme((s) => s.skin);
  const [tab, setTab] = useState<RootTab>("home");
  // The Library tab was opened from inside the studio ("Play a piece") rather than
  // from the nav — it then belongs to the studio flow and hides the tab bar.
  const [libraryFromStudio, setLibraryFromStudio] = useState(false);
  // One-time sheet-music setup (size + page direction) — shown once per device (new
  // account, or the same account on a new device: screen sizes differ so it's per-device).
  const [showSheetPrompt, setShowSheetPrompt] = useState(() => {
    try {
      return !localStorage.getItem("tentacle.sheetPrefsSeen");
    } catch {
      return false;
    }
  });
  // …but it QUEUES BEHIND the guided tour. Both are first-run home-screen
  // overlays and they used to open in the same commit — the tour's auto-start
  // checks `welcomeOpen`, never this — so a brand-new player got the tour card
  // and the sheet card stacked on top of each other. The tour goes first: it is
  // what explains the app, and "how should pages turn?" only means something
  // once you know there are scores to turn.
  //
  // Latched at mount rather than read live, because the tour's seen flag is
  // only written when it CLOSES: reading `isTourSeen()` during render would say
  // "not seen" in every frame before the tour actually mounts, which is exactly
  // the window the prompt was slipping through. False here also covers the
  // cases where the tour will never run (already seen, or storage denied —
  // `isTourSeen()` returns true when it cannot persist), so the prompt never
  // waits on an overlay that isn't coming.
  const [tourPending, setTourPending] = useState(() => !isTourSeen());
  const dismissSheetPrompt = () => {
    try {
      localStorage.setItem("tentacle.sheetPrefsSeen", "1");
    } catch {
      /* ignore */
    }
    setShowSheetPrompt(false);
  };
  // Opening tab for Community — Classes, unless a tapped notification is about a
  // player (Friends) or a post (Feed).
  const [communityTab, setCommunityTab] = useState<"classes" | "friends" | "feed">("classes");
  // What Community should drill straight into, when it was opened by tapping a
  // notification. Cleared by Community once it has consumed it, so backing out
  // of the profile/class doesn't re-open it.
  const [communityTarget, setCommunityTarget] = useState<NotificationTarget>(null);
  // The stack of pushed screens, deepest last. A STACK rather than one slot
  // because pushed screens open other pushed screens — the practice set starts
  // the tuner, Settings runs the Sound Check, a plan segment launches a tool —
  // and with a single slot the second push overwrote the first, so its Back went
  // straight to the tab root instead of one screen up. Capped so a long chain
  // can never grow without bound (the oldest entry falls off the bottom).
  const [stack, setStack] = useState<Push[]>([]);
  const pushed: Push | null = stack.length ? stack[stack.length - 1] : null;
  // "" idle, "enter" while a pushed view springs in, "leave" while it exits.
  const [pushAnim, setPushAnim] = useState<"" | "enter" | "leave">("");
  const busy = useRef(false);
  // The practice-set step (if any) whose activity is currently open. When the
  // player returns from it, we auto-check it off in today's set (see effect).
  const runningStepId = useRef<string | null>(null);
  const setActiveScore = useActiveScore((s) => s.setScore);
  const setPendingPiece = usePendingPiece((s) => s.set);

  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Boot: a blank veil for a beat, then the mark inks itself in, then it lifts.
  const [bootPhase, setBootPhase] = useState<"blank" | "draw" | "reveal" | "done">(
    reduceMotion ? "done" : "blank",
  );
  // This run of the intro is a replay (the app came back from the background),
  // not a launch. State rather than a ref because both the phase timers and the
  // veil's class read it — and it is only ever set while the intro is idle, so it
  // can't flip mid-sequence and land the timers on one set and the CSS on another.
  const [replaying, setReplaying] = useState(false);
  useEffect(() => {
    if (bootPhase === "done") return;
    const timing = replaying ? BOOT_TIMING.quick : BOOT_TIMING.full;
    const next = bootPhase === "blank" ? "draw" : bootPhase === "draw" ? "reveal" : "done";
    const ms =
      bootPhase === "blank" ? timing.blank : bootPhase === "draw" ? timing.draw : timing.reveal;
    const t = window.setTimeout(() => setBootPhase(next), ms);
    return () => window.clearTimeout(t);
  }, [bootPhase, replaying]);

  // The signature chime sounds the moment the mark starts inking in — the two are
  // one event, so a resume that only hands the audio back after the mark has
  // finished drawing is dropped rather than sounded over a bare screen. A replay
  // is silent: the animation is a quick "welcome back", not an opening, and a
  // chime out of a pocketed phone is startling rather than warm.
  useEffect(() => {
    if (bootPhase !== "draw" || replaying) return;
    playStartupSound();
    return () => cancelStartupSound();
  }, [bootPhase, replaying]);

  // Replay the intro when the app comes back to the foreground after a good while
  // away, so returning feels like arriving — briefly, and without the chime.
  const hiddenAt = useRef<number | null>(null);
  // The listener is registered once, so it reads the phase through a ref rather
  // than closing over a value that goes stale after the first render.
  const phase = useRef(bootPhase);
  useEffect(() => {
    phase.current = bootPhase;
  }, [bootPhase]);
  useEffect(() => {
    if (reduceMotion) return;
    const left = () => {
      hiddenAt.current ??= Date.now();
    };
    const arrived = () => {
      const at = hiddenAt.current;
      if (at == null) return;
      hiddenAt.current = null;
      if (Date.now() - at < REPLAY_AFTER_MS) return;
      // Only when not already mid-boot: restarting a running intro would jump it,
      // and re-marking it as a replay would swap its timings under the animation.
      if (phase.current !== "done") return;
      setReplaying(true);
      setBootPhase("blank");
    };
    // On iOS the webview turns "visible" as the app enters the foreground — which can be
    // while the unlock UI is still covering it, and before didBecomeActive, where the
    // audio session is reclaimed (ios/App/App/AppDelegate.swift). An intro armed there
    // draws behind the lock screen and chimes late. Capacitor's appStateChange IS
    // didBecomeActive, so on device the intro starts only once the app is really on
    // screen with its audio back; the browser keeps visibilitychange.
    if (Capacitor.isNativePlatform()) {
      const handle = CapApp.addListener("appStateChange", ({ isActive }) =>
        isActive ? arrived() : left(),
      );
      return () => void handle.then((l) => l.remove()).catch(() => {});
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left();
      else if (document.visibilityState === "visible") arrived();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [reduceMotion]);

  // Warm the notation engine (OSMD's ~1 MB lazy chunk) while the user is still
  // on the home screen, so the first score view doesn't pay its download+parse.
  useEffect(() => {
    if (bootPhase !== "done") return;
    return prefetchScoreViewers();
  }, [bootPhase]);

  const selectTab = (t: RootTab) => {
    if (busy.current) return;
    if (t !== tab) track("feature_opened", { feature: t });
    setStack([]);
    setPushAnim("");
    // Community always lands on Classes unless a notification aimed it elsewhere.
    if (t === "community") setCommunityTab("classes");
    // Any ordinary tab switch leaves the studio's sheet-music detour behind.
    setLibraryFromStudio(false);
    setTab(t);
    window.scrollTo(0, 0);
  };

  // Studio → "Play a piece": the Library opens as part of the studio flow, so it
  // keeps the studio's distraction-free chrome (no bottom nav — the "in the
  // studio" mini-bar is the way back). Set after selectTab, which clears it.
  const openLibraryFromStudio = () => {
    if (busy.current) return;
    selectTab("library");
    setLibraryFromStudio(true);
  };

  // A tapped notification — from the inbox, or from an OS banner — lands in
  // Community, drilled into whatever the row was about. Everything a
  // notification can point at (a profile, a class, a post) lives in that tab, so
  // this is one hop: select the tab and hand it the target to open on mount.
  const openNotificationTarget = (target: NotificationTarget) => {
    if (!target || busy.current) return;
    setStack([]);
    setPushAnim("");
    setLibraryFromStudio(false);
    // A post has no screen of its own — the feed is where it lives; a player is
    // found under Friends; a class opens off the Classes board.
    setCommunityTab(
      target.kind === "user" ? "friends" : target.kind === "post" ? "feed" : "classes",
    );
    setCommunityTarget(target);
    setTab("community");
    window.scrollTo(0, 0);
  };

  // Tapping an OS push banner routes through the same door; the payload carries
  // the same `ref` grammar the inbox rows use.
  useEffect(() => {
    setPushOpenHandler((ref) => openNotificationTarget(parseNotificationRef(ref)));
    return () => setPushOpenHandler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const push = (p: Push) => {
    if (busy.current || pushed === p) return;
    if (p === "tuner" || p === "metronome") track("feature_opened", { feature: p });
    setStack((s) => [...s, p].slice(-MAX_PUSH_DEPTH));
    setPushAnim(reduceMotion ? "" : "enter");
    window.scrollTo(0, 0);
  };

  // Account header → your public profile (the followers/badges view). It is the
  // Community *profile*, but it is yours, so it opens as a pushed screen over the
  // Account tab — like "Your playing" and "Your growth" beside it. It used to
  // switch tabs, which left your own profile sitting inside Community, one tab
  // away from where it was tapped, with the Community nav item lit.
  const openOwnProfile = () => push("profile");

  // A file shared into the app ("Copy to Tentacle" on iOS, SEND on Android) is routed by
  // kind. Media lands in usePendingShare → open the Lessons tool, which consumes + clears
  // it. A shared score (a PDF from Safari / Chrome / Files / Drive) is already captured
  // into the Library by the time we hear about it, and a PDF has opened in the reader —
  // so all that is left is to show the Library, or the import would land invisibly.
  useSharedImport({ onScore: () => selectTab("library") });
  const sharedFile = usePendingShare((s) => s.file);
  // Lessons is deferred pre-revenue: the server decides per account whether this
  // app may see it. Re-ask on every auth change; default hidden until it answers.
  // The feed is deferred the same way, per viewer (see state/useFeedEnabled.ts).
  const authToken = useCommunityAuth((s) => s.token);
  const lessonsOn = useLessonsEnabled((s) => s.enabled);
  useEffect(() => {
    void useLessonsEnabled.getState().refresh();
    void useFeedEnabled.getState().refresh();
  }, [authToken]);
  useEffect(() => {
    // Only auto-open Lessons for a shared media file when the feature is on for
    // this account — otherwise a share has nowhere to go, so we leave it be.
    if (sharedFile && lessonsOn) push("lessons");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- push is stable per render
  }, [sharedFile, lessonsOn]);

  // --- Where the studio clock stands on whatever screen is showing ---------
  // Computed here, above the pushed-view early return further down, so the hooks
  // that consume it run on every render rather than only on the tab shell.
  //
  // The studio's trip to the Library ("Play a piece") — part of that flow, so it
  // keeps the studio's chrome and hides the tab bar. Guarded on a live session:
  // if the studio ends while you're browsing, the nav comes back rather than
  // leaving you with no chrome at all.
  const studioLibrary =
    pushed === null && tab === "library" && libraryFromStudio && studioActive;
  // A Library reader is on top of everything (see useFullscreenReader) — it is
  // opened from component state three levels down, so the shell can only learn
  // about it by being told. Read before the browse decision below, which turns
  // on it.
  const readerOpen = useFullscreenReader((s) => s.count > 0);
  // What the screen on show is FOR — practice, browsing for music, or none of the
  // app's business (see studio/studioScreens, which holds the table and the
  // reasoning for every row). Anything but "practice" pauses the clock at once —
  // not 60s in — and shows the slim browse bar instead of the break takeover.
  //
  // Opening a sheet ENDS the browse — that is how the search finishes, and what
  // is on the screen from then on is the music you are playing from. It has to
  // be said explicitly because a reader is not a route change: both readers are
  // portals mounted from component state, so `tab` and the push stack still read
  // "Library", and the shell went on believing you were hunting for a piece for
  // as long as the sheet was open — with the clock stopped and the browse bar
  // that would have explained it hidden underneath the reader. The one thing
  // that used to clear it was the score reader's "Play along", because THAT
  // pushes a screen and this line recomputed; which made the pause look like a
  // MusicXML-versus-PDF difference when it was the same stop for both.
  const studioScreen = { studioActive, readerOpen, tab, pushed };
  const screenKind = studioScreenKind(studioScreen);
  const studioBrowsing = screenKind !== "practice";
  // Where the clock has to speak for itself, because no other studio chrome
  // reaches the screen:
  //   • a pushed tool — the tuner, the metronome, a play session — renders no
  //     mini-bar at all (that lives on the tab shell), so being timed there was
  //     invisible. Except on a browse push, where the browse bar already says it;
  //   • under a full-screen reader, which covers the tab shell and every bar on
  //     it, browse bar included — so the sheet music you opened to practise FROM
  //     was the screen with the least to go on. That one overrides browsing: a
  //     bar you cannot see is not an answer.
  // The studio itself is not on the list — the room has a clock on the wall.
  const studioPill =
    studioActive && (readerOpen || (pushed !== null && !studioBrowsing));
  // Keep listening wherever practice could happen with nothing else on the mic:
  // the studio's own lobby, the browse screens, the metronome — and sheet music
  // open in a full-screen reader, whatever tab it was opened from. That last one
  // is the screen people practise from most and it held no mic at all, so the
  // idle detector stopped the clock a minute in however hard they were playing,
  // and the pill's "play to resume" had nothing listening to make it true. The
  // hook stands itself down when a tool (the reader's own tuner, its recorder)
  // holds the mic, so this no longer has to name every screen that owns one.
  useStudioPlayingMonitor(studioShouldListen(studioScreen));
  // The other half of "is the player still here": a hand on the app, or a take
  // playing back. Neither reaches a microphone, and between them they are most of
  // what happens on the screen at the end of a run — see studio/activitySignal.
  useStudioActivityWatch(studioActive);
  useEffect(() => {
    useStudioSession.getState().setScreen(screenKind);
  }, [screenKind]);
  const returnToStudio = () => selectTab("karaoke");

  const pop = () => {
    if (busy.current || pushed === null) return;
    busy.current = true;
    setPushAnim("leave");
    window.setTimeout(
      () => {
        setStack((s) => s.slice(0, -1));
        setPushAnim("");
        busy.current = false;
        window.scrollTo(0, 0);
      },
      reduceMotion ? 40 : TURN_MS,
    );
  };

  // From the Library / Karaoke / Home feed, choosing a piece stashes it (+ mode)
  // and opens the play session (ScorePractice reads the active score).
  const playScore = (score: LibraryScore, mode: ScoreMode = "live") => {
    // A generated fundamentals sheet is performed where fundamentals are performed.
    // Not a preference: it has no server piece, so ScorePractice has nothing to fetch
    // a timeline from — the scales screen builds one from the spec, and already owns
    // the count-in, the live scorer and the grader.
    if (score.source === "generated") {
      const saved = useGeneratedSheets.getState().list.find((g) => g.id === score.ext_id);
      if (saved) {
        setSheetPreset({ sheet: saved.sheet, bpm: saved.sheet.bpm });
        push("scales");
        return;
      }
    }
    setActiveScore(score, mode);
    push("play");
  };

  // The practice set's `piece` step, when the player has attached no music of
  // their own, offers whatever their teacher set. An AssignmentPiece already
  // carries everything a LibraryScore needs to be played and graded, so it opens
  // through the same path as picking the piece out of the Library by hand — which
  // is what makes the run count as practice on that assignment.
  const playHomework = (hw: Homework) => {
    // The assigned passage, when the teacher set one — the sheet opens already
    // bracketed to it, same as launching from the assignment card.
    const slice = piecePassage(hw.piece);
    if (slice) usePendingPassage.getState().set(slice);
    playScore(
      {
        uid: `${hw.piece.source}:${hw.piece.ext_id}`,
        source: hw.piece.source,
        ext_id: hw.piece.ext_id,
        title: hw.piece.title,
        composer: hw.piece.composer,
        instrument: hw.piece.instrument,
        musicxml_url: hw.piece.musicxml_url,
        kind: (hw.piece.kind as LibraryScore["kind"]) ?? "musicxml",
      },
      "live",
    );
  };

  // Resume an own-upload from history: hand its client-stored MusicXML to the
  // play session as a pending piece (ScorePractice loads it on mount), the same
  // baton a practice-set "piece" step uses.
  /**
   * Reopen a piece the studio's Repertoire shelf was showing. Resolving a
   * history group back to something playable is its own problem with real
   * failure cases (an evicted sheet, a scale run that owns no material) — so
   * the decision lives in studio/resumeGroup.ts and this only navigates.
   * Read through getState(): it runs from a tap, and subscribing the whole app
   * shell to the sheet store would re-render it on every take.
   */
  const resumeGroup = (group: PieceGroup) => {
    const r = resolveResume(group, useHistory.getState().sheets);
    if (r.kind === "score") return playScore(r.score, "live");
    if (r.kind === "scales") return push("scales");
    if (r.kind === "xml") return resumePiece(r.xml, r.title);
    return openLibraryFromStudio();
  };

  const resumePiece = (xml: string, title: string) => {
    setPendingPiece(xml, title);
    push("play");
  };

  // Open what a recommendation actually recommends.
  //
  // The student model has always put a `ref` on every recommendation and plan
  // segment, and the client has never read it: we told someone to practise the
  // octave hand-frame drill and gave them one button meaning "I did it". This is
  // the missing half — the same shape as startStep below, but keyed off the
  // server's ref instead of a local step kind. See student/launchRef.ts for what
  // each ref resolves to (and why an exercise opens the nearest real activity —
  // there is no exercise engine yet).
  const launchRef = async (ref: string, title?: string) => {
    const parsed = parseRef(ref);
    if (!parsed) return; // not launchable — the UI won't have offered it
    if (parsed.kind === "tool" || parsed.kind === "exercise") {
      track("feature_opened", { feature: parsed.target, from: "recommendation" });
      push(parsed.target);
      return;
    }
    // builtin:<id> — fetch the piece's MusicXML and hand it to the player through
    // the same door an own-upload uses.
    try {
      const xml = await api.getScoreMusicXml(parsed.scoreId);
      resumePiece(xml, title || parsed.scoreId);
    } catch {
      // Offline or the piece is gone. Say nothing loudly — the recommendation is
      // still there to tap again; failing silently beats a scary modal on a
      // suggestion the user only glanced at.
    }
  };

  // Start a step of the home practice set: tuning → Tuner, warm-up → bow control,
  // scales → Scales, piece → open the player's own MusicXML in the graded play
  // view. We remember which step launched the activity so it can be checked off
  // once the activity is actually *started* — see markRunningStepDone, which the
  // activity calls when it genuinely begins (not just on open/close).
  const startStep = (step: PracticeStep) => {
    if (step.kind === "tuning") {
      runningStepId.current = step.id;
      return push("tuner");
    }
    if (step.kind === "warmup") {
      runningStepId.current = step.id;
      return push("bowcheck");
    }
    if (step.kind === "scales") {
      runningStepId.current = step.id;
      return push("scales");
    }
    if (step.kind !== "piece") return;
    // Music uploaded straight into the step — the original path, and the only
    // one that carries its own bytes.
    if (step.pieceXml) {
      runningStepId.current = step.id;
      setPendingPiece(step.pieceXml, step.pieceTitle ?? "Your piece");
      return push("play");
    }
    const ref = step.piece;
    if (!ref) return;
    if (ref.kind === "score" && ref.score) {
      // A library piece opens through the same door as picking it out of the
      // Library by hand — including a generated fundamentals sheet, which
      // playScore sends to the scales screen because it has no server timeline.
      runningStepId.current = step.id;
      return playScore(ref.score, "live");
    }
    if (ref.kind === "pdf" && ref.scanId) {
      const scan = useImports.getState().list.find((i) => i.id === ref.scanId);
      // The file lives on the device that imported it. Nothing to open here, so
      // land in the Library where the piece can be fetched onto this one.
      if (!scan) return selectTab("library");
      // A scan is READ, not graded: there is no mic session, no take and no
      // timeline, so no "the activity genuinely began" event exists for the
      // reader to report. Opening the piece is the whole activity, so that is
      // what checks the step off — the one place the practice set departs from
      // "opening a step and backing out doesn't count", because for a scan
      // there would otherwise be no way to finish the step at all.
      runningStepId.current = step.id;
      useReaderSession.getState().openReader(scan);
      selectTab("library");
      markRunningStepDone();
    }
  };

  // A step is checked off only when its activity is actually STARTED — the
  // activity reports that via onStarted (mic listening, live play begun, a
  // reference tone, a scored recording…). Opening the screen and backing out no
  // longer counts, and there's no manual check in the list, so the only way to
  // complete a step is to genuinely do it.
  //
  // Two routes reach here:
  //   • launched from the practice set — runningStepId names the exact step;
  //   • reached directly (Home tuner button, a scale goal chip, playing any
  //     score…) — nothing launched it, so check off the first not-yet-done step
  //     of the matching KIND. That way doing the activity by ANY route ticks
  //     today's set, not only the trip through the practice-set screen.
  // The rung a first-week player is on, as a ready-made exercise for the scales
  // screen. Null for everyone else, so that screen is untouched for them.
  const ladderActive = useFoundation((s) => s.active);
  const ladderCleared = useFoundation((s) => s.cleared);
  const instrumentId = useInstrument((s) => s.id);
  // A saved sheet opened from the library reader's Play along. Takes precedence over
  // the foundation rung below: the player asked for THIS document by name.
  const [sheetPreset, setSheetPreset] = useState<ScalePreset | null>(null);
  const foundationScalePreset: ScalePreset | null = (() => {
    if (!ladderActive) return null;
    const rung = useFoundation.getState().current();
    void ladderCleared; // recompute as rungs are cleared
    return rung ? foundationPreset(rung, instrumentSpec(instrumentId).strings) : null;
  })();

  const markRunningStepDone = (kind?: StepKind) => {
    const progress = useDailyProgress.getState();
    // Playing a foundation rung advances the ladder. On STARTING it, not on
    // scoring well: these are players in their first weeks, and gating the next
    // rung behind a grade they can't yet hit is how you strand the exact people
    // the ladder exists for. It's the same rule the practice set already uses to
    // tick a step off.
    if (kind === "scales") {
      const rung = useFoundation.getState().current();
      if (rung) useFoundation.getState().clearRung(rung.id);
    }
    if (runningStepId.current) return progress.markDone(runningStepId.current);
    if (!kind) return;
    const match = usePracticeSet.getState().steps.find((s) => s.kind === kind && !progress.done.includes(s.id));
    if (match) progress.markDone(match.id);
  };

  // When the launched activity closes (back, or switching tabs), forget which
  // step launched it. We do NOT mark it done here: leaving a step you only
  // opened must leave it unchecked.
  useEffect(() => {
    // "The activity closed" now means the stack popped back OUT of it — either to
    // the tab shell or to the practice set that launched it, which is a screen of
    // its own again rather than the thing being practised.
    if (pushed === null || pushed === "practiceset") {
      runningStepId.current = null;
      // …and the sheet that was being played, so the next trip to the scales screen is
      // the player's own set-up rather than the last document they opened.
      setSheetPreset(null);
    }
  }, [pushed]);

  // Sound Check (first-run onboarding) — nudged on practice pushes until done.
  const [showSoundNudge, setShowSoundNudge] = useState(() => !isOnboarded());

  // First-run welcome (account setup) — shows once, before the guided tour.
  const [welcomeOpen, setWelcomeOpen] = useState(() => !isWelcomeSeen());
  // Display name to greet after a successful sign-in; the WelcomeBack overlay
  // shows briefly then clears it. Null = no greeting in flight.
  const [greetName, setGreetName] = useState<string | null>(null);
  // Guided tour — auto-starts once the boot veil has lifted, on the home tab
  // (its data-tour anchors live there + on the bottom nav); replayable from
  // Settings → Help.
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    if (bootPhase !== "done" || tab !== "home" || pushed !== null) return;
    if (welcomeOpen || tourOpen || isTourSeen()) return;
    setTourOpen(true);
  }, [bootPhase, tab, pushed, tourOpen, welcomeOpen]);
  // Publish "the player is standing on the home screen" for the surfaces mounted
  // beside App (main.tsx). The streak-restore prompt hangs off this: a broken
  // streak is asked about on the way IN, not in the middle of a scale.
  const setHomeShowing = useHomeShowing((s) => s.setShowing);
  useEffect(() => {
    setHomeShowing(
      bootPhase === "done" && tab === "home" && pushed === null && !welcomeOpen && !tourOpen,
    );
  }, [bootPhase, tab, pushed, welcomeOpen, tourOpen, setHomeShowing]);
  const replayTour = () => {
    setStack([]);
    setPushAnim("");
    setTab("home");
    setTourOpen(true);
  };
  // Done and Skip both land here — the tour writes its own seen flag on the way
  // out — and both release the sheet-music prompt queued behind it.
  const closeTour = () => {
    setTourOpen(false);
    setTourPending(false);
  };
  // Android's Back is the tour's third exit and the only one from outside the
  // card, so it writes the flag the card's own two exits write. Without it the
  // auto-start effect above re-opens the tour on the next render, having already
  // let the prompt behind it through.
  const dismissTour = () => {
    markTourSeen();
    closeTour();
  };

  // After signing out (from Settings): close the pushed view, land back on Home
  // and re-open the Welcome screen — the same join/sign-in surface as first run —
  // so signing out returns you to the front door, not a half-empty profile.
  const signOutToWelcome = () => {
    setStack([]);
    setPushAnim("");
    setTab("home");
    setWelcomeOpen(true);
  };

  // Every "Sign in" affordance (Account tab, Home widget) opens the Welcome
  // screen — the full join/login surface — rather than the bare Community
  // sign-in panel, so signing in always looks the same as first run.
  const openWelcome = () => setWelcomeOpen(true);
  // Welcome closed. On a real sign-in — not a brand-new account finishing setup
  // (context "setup"), and not a skip while signed out — play a brief greeting
  // before the home screen takes over.
  const closeWelcome = (context?: "setup") => {
    setWelcomeOpen(false);
    if (context === "setup") return;
    const { token, user } = useCommunityAuth.getState();
    if (token && user) setGreetName(user.display_name || user.username);
  };
  // The same for the Welcome: its own Skip / Done mark it seen and then close,
  // and `welcomeOpen` starts from that flag at mount — so a Back that only closed
  // would put the join screen back up on every launch after it.
  const dismissWelcome = () => {
    markWelcomeSeen();
    closeWelcome();
  };

  // Phone back gesture: a left-edge swipe right pops the current pushed view.
  // No-op on a bare root tab. pop() ignores calls mid-transition.
  useSwipeBack(pushed === null ? null : () => pop());

  // …and Android's hardware/gesture Back, which until now was swallowed by the
  // WebView on every screen in the app. It closes things in the order they are
  // stacked — the first-run overlays, then the pushed screen, then the tab you
  // switched away from — and at the tab root it leaves the app rather than doing
  // nothing at all. Which of those a press means is `shellBack`, so the order can
  // be read in one place; this half is only the doing.
  //
  // Back is an exit those overlays never had, so it has to do everything their
  // OWN exits do — writing the seen flag included. Skipping that on the tour is
  // not a lost flag but a lock-in: the auto-start effect above re-tests
  // `isTourSeen()` whenever `tourOpen` changes, so an unmarked close re-opens it
  // in the same tick, for ever, having already released the prompt queued behind
  // it — two first-run cards on the screen at once and no way past either.
  const runBack = (what: Exclude<ShellBack, "exit">) => {
    switch (what) {
      case "tour":
        return dismissTour();
      case "welcome":
        return dismissWelcome();
      case "sheet-prefs":
        return dismissSheetPrompt();
      case "pop":
        return pop();
      case "home":
        return selectTab("home");
      case "held":
        // Something outside the frame owns the screen (see hardwareBack). It has
        // no claim of its own yet, so the press does what it always did: nothing.
        return;
    }
  };
  useBackButton(() => {
    const what = shellBack({
      // Each of these mirrors the condition the overlay is RENDERED under, or
      // Back would settle a first-run prompt that is still queued behind another.
      tourOpen,
      welcomeOpen,
      sheetPrompt: showSheetPrompt && !welcomeOpen && !tourPending,
      // Asked at press time, not at render: the readers and the other sections'
      // prompts are portalled from component state levels down and go up without
      // the frame re-rendering. The greeting is the frame's own, and this is the
      // one full-screen thing it puts up that is not a dialog.
      covered: greetName !== null || overlayOnScreen(),
      pushed: pushed !== null,
      homeTab: tab === "home",
    });
    if (what === "exit") leaveApp();
    else runBack(what);
  });

  // The boot veil sits above everything. It opens blank (no mark, no sound) for
  // a beat, then the mark/wordmark mount and ink in; rendering them only from
  // the "draw" phase means their CSS animations fire fresh when they appear.
  const veil =
    bootPhase !== "done" ? (
      <div
        className={[
          "boot",
          replaying ? "boot-quick" : "",
          bootPhase === "reveal" ? "boot-hide" : "",
        ].join(" ")}
        aria-hidden="true"
      >
        {bootPhase !== "blank" && (
          <>
            <Logo size={120} className="boot-logo" />
            <span className="boot-word">
              Tentacle<span className="brand-dot">.</span>
            </span>
          </>
        )}
      </div>
    ) : null;

  // The veil is an opaque overlay (z-index 9999), so the app mounts/stays
  // mounted underneath it. That keeps an intro *replay* (after a long absence)
  // from tearing down the current screen — the veil just washes over it.

  // Everything that belongs at EVERY altitude, declared once and rendered by
  // both branches below. A pushed screen returns early, so anything living only
  // in the tab shell is unmounted the moment you open Settings, the tuner or a
  // session — and these are exactly the overlays a pushed screen provokes:
  // AgeGatePrompt answers a consent block the API client raises from any screen
  // (and its cleanup clears the handler, so without this the caller sees a bare
  // 403), LockPrompt only ever fires mid-session, and Settings' own "Sign out"
  // and every "Sign in" affordance set welcomeOpen from a pushed view.
  // Tour is the one that stays root-only: it points at the home screen.
  const overlays = (
    <>
      {/* DEV builds only, and off there unless switched on in Settings: dials
          the stats the skins draw from, so every state can be seen without
          practising for it. A release build must not be able to mint the
          economy the whole practice loop pays into. */}
      {import.meta.env.DEV && <PreviewPanel />}
      <LockPrompt />
      {/* Says what the trip into the other app cost, on the way back in. Lives
          here with LockPrompt for the same reason: the excursion can start from
          any screen the session was open on, tab or pushed. */}
      <StudioAwayBar />
      {/* Asks the one question a pre-gate account was never asked. The block it
          answers can come from any screen — the API client raises it, and
          replays the blocked request once it's answered. */}
      <AgeGatePrompt />
      {/* Outside the shell, not in it: the Library's readers are portalled over
          the whole tab shell, and this has to be readable on top of one. */}
      <StudioTimePill show={studioPill} onReturn={returnToStudio} />
      {/* Full-screen while the practice clock is paused — it covers the studio
          lobby and any tool the session opened into. */}
      <BreakScreen />
      {/* And once the session ends — same reasoning: you can walk out from the
          lobby, the break screen, or the studio's trip to the Library. */}
      <StudioSummary />
      {welcomeOpen && <Welcome onClose={closeWelcome} />}
      {greetName && <WelcomeBack name={greetName} onDone={() => setGreetName(null)} />}
      {/* Asks whether the practice done signed out on this device belongs to the
          account that just signed in — held back until the join/greeting flow that
          provoked it has cleared, so it doesn't stack on top of it. */}
      {!welcomeOpen && !greetName && <ClaimAnonPrompt />}
    </>
  );

  // --- Pushed full-screen view (tool / practice session / settings) ---
  if (pushed !== null) {
    const meta = PUSH_META[pushed];
    const node = pushedNode(pushed, {
      onGoToPlay: () => push("play"),
      onRunSoundCheck: () => push("soundcheck"),
      onReplayTour: replayTour,
      onSoundCheckDone: () => {
        setShowSoundNudge(false);
        pop();
      },
      onStartStep: startStep,
      onStartHomework: playHomework,
      scalePreset: sheetPreset ?? foundationScalePreset,
      onLaunchRef: (ref, title) => void launchRef(ref, title),
      onActivityStarted: markRunningStepDone,
      onSignedOut: signOutToWelcome,
      onSignIn: openWelcome,
      onPlayScore: playScore,
      onOpenNotificationTarget: openNotificationTarget,
      onPop: pop,
    });
    return (
      <>
        {veil}
        <div
          key={pushed}
          className={[
            "section-page",
            studioBrowsing ? "with-studio-bar" : "",
            // Give the pill a strip of its own under the app bar. It floats, so
            // without this it lands ON the first control of the screen (the
            // tuner's Tune/Tone/Drone sat right under it) — and a clock that
            // covers the thing you came to press is exactly the kind of
            // "informative" nobody asked for.
            studioPill ? "with-studio-pill" : "",
            pushAnim === "leave" ? "page-leave-back" : pushAnim === "enter" ? "page-enter" : "",
          ].join(" ")}
        >
          {/* Pinned above this screen's own app bar while the studio is paused
              for browsing — the clock stopping used to be invisible here. */}
          <StudioBrowseBar onReturn={returnToStudio} />
          {/* The play session has NO bar of its own. Titling it "Karaoke" with a bare
              arrow described the tab it belongs to, not the screen you came from, and a
              bar above the card made the way back look like app chrome rather than part
              of the piece you are working on. Its "← Back" sits in the card instead (see
              ScorePractice), like the "← Library" on the page it is opened from. */}
          {pushed !== "play" && (
            <header className="m3-top-app-bar">
              <button className="back-btn" onClick={pop} aria-label="Back">
                <ArrowLeftIcon />
              </button>
              <span className={`head-icon hue-${meta.hue}`} aria-hidden="true">
                {meta.icon}
              </span>
              <span className="title">{meta.title}</span>
            </header>
          )}
          <main
            className={meta.wide ? "wide" : ""}
            // No app bar means nothing else is clearing the notch for this screen.
            style={
              pushed === "play"
                ? {
                    // Same strip as `.with-studio-pill` buys the others — spelled
                    // out here because this screen sets its own top padding.
                    paddingTop: `calc(${studioPill ? 50 : 14}px + env(safe-area-inset-top, 0px))`,
                  }
                : undefined
            }
          >
            {showSoundNudge && NUDGE_PUSHES.includes(pushed) && (
              <SoundCheckBanner onOpen={() => push("soundcheck")} onDismiss={() => setShowSoundNudge(false)} />
            )}
            {/* The skill-check nudge is now a top notification mounted at the app root
                (main.tsx: DiagnosticBanner) so it shows on every launch, not just here.
                Asked here, not in onboarding: it needs a graded run behind it to mean
                anything, and it yields the slot to the skill check. */}
            {NUDGE_PUSHES.includes(pushed) && <IntentPrompt />}
            <ErrorBoundary key={pushed}>{node}</ErrorBoundary>
          </main>
        </div>
        {overlays}
      </>
    );
  }

  // --- Root tab shell (bottom nav visible) ---
  const tabNode = ((): ReactNode => {
    switch (tab) {
      case "home":
        if (skin !== "classic")
          return (
            <SkinHome
              onOpenTuner={() => push("tuner")}
              onOpenMetronome={() => push("metronome")}
              onOpenNotifications={() => push("notifications")}
              onOpenSettings={() => push("settings")}
              onOpenScales={() => push("scales")}
              onOpenKaraoke={() => selectTab("karaoke")}
              onOpenPracticeSet={() => push("practiceset")}
              onOpenCommunity={() => selectTab("community")}
              onOpenAccount={() => selectTab("account")}
              onSignIn={openWelcome}
              // First run is finished only when nothing of it is still over the
              // home screen: the boot veil, the join/setup sheet, the one-time
              // sheet-music prompt, the greeting, the guided tour. The Deep
              // hands a new player their egg on the other side of all of it.
              introDone={
                bootPhase === "done" &&
                !welcomeOpen &&
                !showSheetPrompt &&
                !tourOpen &&
                greetName === null
              }
              onLaunchRef={(ref, title) => void launchRef(ref, title)}
              onPlayScore={playScore}
              onResumePiece={resumePiece}
            />
          );
        return (
          <HomeView
            onOpenTuner={() => push("tuner")}
            onOpenMetronome={() => push("metronome")}
            onOpenNotifications={() => push("notifications")}
            onOpenSettings={() => push("settings")}
            onOpenScales={() => push("scales")}
            onLaunchRef={(ref, title) => void launchRef(ref, title)}
            onOpenAccount={() => selectTab("account")}
            onSignIn={openWelcome}
            onOpenCommunity={() => selectTab("community")}
            // A due-homework row lands in the class the same way a notification does.
            onOpenClass={(classId) => openNotificationTarget({ kind: "class", classId })}
            onOpenKaraoke={() => selectTab("karaoke")}
            onPlayScore={playScore}
            onResumePiece={resumePiece}
            onOpenPracticeSet={() => push("practiceset")}
          />
        );
      case "community":
        return (
          <CommunityView
            initialTab={communityTab}
            openTarget={communityTarget}
            onTargetOpened={() => setCommunityTarget(null)}
            onSignIn={openWelcome}
            onPlayScore={playScore}
            onOpenScales={() => push("scales")}
          />
        );
      case "karaoke":
        return (
          <KaraokeView
            onExit={() => selectTab("home")}
            onFindMusic={openLibraryFromStudio}
            onWarmup={() => push("bowcheck")}
            onScales={() => push("scales")}
            onOpenTuner={() => push("tuner")}
            onOpenMetronome={() => push("metronome")}
            onOpenPracticeSet={() => push("practiceset")}
            onOpenLessons={() => push("lessons")}
            onStartStep={startStep}
            onResumePiece={resumeGroup}
            onOpenClass={(classId) => openNotificationTarget({ kind: "class", classId })}
          />
        );
      case "library":
        return <LibraryHome onPractice={playScore} />;
      case "account":
        return (
          <AccountView
            onSignIn={openWelcome}
            onOpenProfile={openOwnProfile}
            onOpenGrowth={() => push("growth")}
            onOpenSkills={() => push("skills")}
            onOpenBadges={() => push("badges")}
          />
        );
    }
  })();

  const wideTab = tab === "library";
  // The Karaoke tab is full-screen end to end: the door is an edge-to-edge ink
  // page with its own back arrow, and once a studio is open it becomes the room
  // (StudioView) with its own "Leave studio" control — so the nav stays out of
  // the way for the whole tab.
  const hideNav = tab === "karaoke" || studioLibrary;
  return (
    <>
      {veil}
      {/* The shell carries the tab too, not just <main>: the page tone is painted
          on the shell so it fills the viewport even when the tab's content is
          shorter than the screen (see .app-shell.shell-* in styles.css). */}
      <div
        className={[
          "app-shell",
          `shell-${tab}`,
          studioLibrary ? "no-nav" : "",
          studioLibrary ? "with-studio-bar" : "",
        ].join(" ")}
      >
        <OfflineBar />
        {/* Only on the studio's own trip to the Library, which hides the nav and
            with it the mini-bar's usual home. Every other root tab already has
            the mini-bar above the nav saying the same thing, and two bars saying
            "paused" on one screen is one bar too many. */}
        {studioLibrary && <StudioBrowseBar onReturn={returnToStudio} />}
        {showSheetPrompt && !welcomeOpen && !tourPending && (
          <SheetPrefsPrompt onDone={dismissSheetPrompt} />
        )}
        <main
          key={tab}
          className={["tab-main", `tab-${tab}`, tab === "home" ? "home-tab" : "", wideTab ? "wide" : ""].join(" ")}
        >
          <ErrorBoundary key={tab}>{tabNode}</ErrorBoundary>
        </main>
        {studioActive && tab !== "karaoke" && (
          <StudioMiniBar onReturn={() => selectTab("karaoke")} />
        )}
        {/* The nav shows on every root tab except Karaoke (a full-screen flow,
            door included) and on the studio's own trip to the Library, where
            the mini-bar pins to the bottom in its place. */}
        {!hideNav && <BottomNav active={tab} onSelect={selectTab} />}
      </div>
      {overlays}
      {/* Done and Skip both land here (both mark the tour seen), and both
          release the sheet-music prompt queued behind it. */}
      {tourOpen && tab === "home" && <Tour onClose={closeTour} />}
    </>
  );
}

/** Body of a pushed view. Kept out of the render so the shell reads cleanly. */
function pushedNode(
  p: Push,
  cb: {
    onGoToPlay: () => void;
    onRunSoundCheck: () => void;
    onReplayTour: () => void;
    onSoundCheckDone: () => void;
    onStartStep: (step: PracticeStep) => void;
    // Open the piece the player's teacher set (the practice set's empty
    // `piece` step falls back to it).
    onStartHomework: (hw: Homework) => void;
    // A ready-made exercise for the scales screen (the foundation rung a
    // beginner is on), or null to let them choose as usual.
    scalePreset: ScalePreset | null;
    // Open what a recommendation recommends (its server-minted `ref`).
    onLaunchRef: (ref: string, title?: string) => void;
    // Fired by an activity when it genuinely starts; checks off the practice
    // step that launched it, or — when reached directly — the first not-yet-done
    // step of the given kind, so any route to the activity ticks today's set.
    onActivityStarted: (kind?: StepKind) => void;
    onSignedOut: () => void;
    /** Open the Welcome (join / sign-in) screen. */
    onSignIn: () => void;
    /** Open a library score in the play view — a repertoire piece tapped through
     *  from a profile into its sheet music. */
    onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
    /** Open what a tapped notification points at (a profile, a class, the feed). */
    onOpenNotificationTarget: (target: NotificationTarget) => void;
    /** Pop this pushed view — for a screen whose own full-screen surface owns the way out. */
    onPop: () => void;
  },
): ReactNode {
  switch (p) {
    case "tuner":
      return <Tuner onStarted={() => cb.onActivityStarted("tuning")} />;
    case "metronome":
      return <Metronome />;
    case "notifications":
      return <NotificationsView onOpen={cb.onOpenNotificationTarget} />;
    case "scales":
      // A foundation rung arrives fully specified, so the set-up disclosure stays
      // shut and a beginner plays without touching a single control.
      return (
        <ScalePractice
          onStarted={() => cb.onActivityStarted("scales")}
          preset={cb.scalePreset ?? undefined}
        />
      );
    case "bowcheck":
      return <BowCheck onStarted={() => cb.onActivityStarted("warmup")} />;
    case "practiceset":
      return <PracticeSetView onStartStep={cb.onStartStep} onStartHomework={cb.onStartHomework} />;
    case "play":
      // Playing live opens straight onto the full-screen sheet, whose ✕ is the only way out of
      // it — so it needs this screen's back, not just the header's.
      return <ScorePractice onStarted={() => cb.onActivityStarted("piece")} onExit={cb.onPop} />;
    case "settings":
      return (
        <SettingsView
          onRunSoundCheck={cb.onRunSoundCheck}
          onReplayTour={cb.onReplayTour}
          onSignedOut={cb.onSignedOut}
        />
      );
    case "soundcheck":
      return <SoundCheck onDone={cb.onSoundCheckDone} />;
    case "skills":
      return <StudentProfileView onLaunchRef={cb.onLaunchRef} />;
    case "growth":
      return <GrowthTimelineView />;
    case "badges":
      return <BadgeCabinetView />;
    case "profile":
      // Your own public profile, opened from the Account header. It is rendered by
      // Community — that is where a profile lives, along with its drill-ins
      // (followers, another player's profile, a repertoire piece) — but on the
      // "profile" tab, which shows no tab bar, so this screen is only the profile.
      return (
        <CommunityView initialTab="profile" onSignIn={cb.onSignIn} onPlayScore={cb.onPlayScore} />
      );
    case "lessons":
      return <LessonsView />;
  }
}
