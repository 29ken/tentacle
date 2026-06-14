import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Tuner } from "./tuner/Tuner.tsx";
import { Metronome } from "./metronome/Metronome.tsx";
import { ScalePractice } from "./scales/ScalePractice.tsx";
import { ScorePractice } from "./components/ScorePractice.tsx";
import { ProCompare } from "./compare/ProCompare.tsx";
import { OmrWizard } from "./omr/OmrWizard.tsx";
import { LibrarySearch } from "./library/LibrarySearch.tsx";
import { useActiveScore, type ScoreMode } from "./library/useActiveScore.ts";
import type { LibraryScore } from "./api/client.ts";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  GearIcon,
  MedalIcon,
  MetronomeIcon,
  PeopleIcon,
  PlayIcon,
  ScanIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TuneIcon,
} from "./ui/icons.tsx";
import { HistoryView } from "./history/HistoryView.tsx";
import { CommunityView } from "./community/CommunityView.tsx";
import { HomeWidgets, QuestsView } from "./quests/QuestsView.tsx";
import { useGamificationEngine } from "./state/useGamification.ts";
import { Logo } from "./ui/Logo.tsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { useSwipeBack } from "./ui/useSwipeBack.ts";
import { prefetchScoreViewers } from "./ui/osmdView.ts";
import { SettingsView } from "./settings/SettingsView.tsx";
import { isOnboarded, SoundCheck, SoundCheckBanner } from "./onboarding/SoundCheck.tsx";
import { Tour } from "./tour/Tour.tsx";
import { isTourSeen } from "./tour/tour.ts";
import { Welcome, isWelcomeSeen } from "./onboarding/Welcome.tsx";

type Tab = "tuner" | "metronome" | "scales" | "score" | "pro" | "library" | "quests" | "history" | "community" | "omr";
type View = "home" | "settings" | "soundcheck" | Tab;

/** Sections where a bad mic setup would corrupt grading — they get the nudge. */
const PRACTICE_TABS: Tab[] = ["tuner", "scales", "score"];

interface Section {
  id: Tab;
  label: string;
  /** Supporting line on the home card + the section header descriptor. */
  blurb: string;
  /** Tonal hue of the home card (M3 Expressive multi-hue containers). */
  hue: "violet" | "blue" | "pink" | "amber" | "green" | "cyan";
  icon: ReactNode;
  /** Wider main column (notation-heavy sections). */
  wide?: boolean;
  /** Rendered as a small icon button in the home corner toolbar (next to the
   *  Settings gear) instead of as a full-width home card. */
  corner?: boolean;
  node: ReactNode;
}

/** Timing must track the CSS page-turn animations (see styles.css "Motion"). */
const BRANCH_HOLD_MS = 170; // phase A: card pops, siblings recede
const TURN_MS = 220; // phase B: old page exits

/** Boot sequence: the mark inks itself in, then the veil lifts off the home. */
const BOOT_DRAW_MS = 1600; // logo draw + wordmark fade
const BOOT_REVEAL_MS = 1000; // veil fade (matches .boot-hide's 1s transition)

/**
 * App shell — Material 3 Expressive. The home screen is a stack of vibrant
 * tonal cards that spring open into their sections; each section gets a top
 * app bar with a back control. No bottom nav.
 */
export function App() {
  // Keeps quests/XP/badges in step with practice history from every section.
  useGamificationEngine();
  const [view, setView] = useState<View>("home");
  const [dest, setDest] = useState<View | null>(null); // set while transitioning
  const [tapped, setTapped] = useState<number | null>(null);
  // The home page's entrance animation class. Held in STATE (not derived per
  // render) so mid-visit re-renders (e.g. the tap choreography's setTapped)
  // can never swap it — swapping an animation class mid-flight restarts the
  // animation and flashes the whole page. "home-in" on first mount only.
  const [homeAnim, setHomeAnim] = useState<"home-in" | "home-back" | "">("home-in");
  const busy = useRef(false);
  const setActiveScore = useActiveScore((s) => s.setScore);

  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Boot: a veil with the mark inking itself in, lifted off the mounting home
  // so the card entrance plays through the 1s reveal fade.
  const [bootPhase, setBootPhase] = useState<"draw" | "reveal" | "done">(
    reduceMotion ? "done" : "draw",
  );
  useEffect(() => {
    if (bootPhase === "done") return;
    const t = window.setTimeout(
      () => setBootPhase(bootPhase === "draw" ? "reveal" : "done"),
      bootPhase === "draw" ? BOOT_DRAW_MS : BOOT_REVEAL_MS,
    );
    return () => window.clearTimeout(t);
  }, [bootPhase]);

  // Warm the notation engine (OSMD's ~1 MB lazy chunk) while the user is still
  // on the home screen, so the first score view doesn't pay its download+parse.
  useEffect(() => {
    if (bootPhase !== "done") return;
    return prefetchScoreViewers();
  }, [bootPhase]);

  // Detach the entrance class once its animation has finished, so later taps
  // aren't fighting a completed-but-attached animation (CSS animations beat
  // transitions on the same property).
  useEffect(() => {
    if (view !== "home" || homeAnim === "") return;
    const t = window.setTimeout(() => setHomeAnim(""), homeAnim === "home-in" ? 900 : 350);
    return () => window.clearTimeout(t);
  }, [view, homeAnim]);

  const go = (to: View, tapIndex?: number) => {
    if (busy.current || to === view) return;
    busy.current = true;
    const fromHome = view === "home" && tapIndex != null;
    if (fromHome) setTapped(tapIndex);
    const hold = reduceMotion ? 0 : fromHome ? BRANCH_HOLD_MS : 0;
    const turn = reduceMotion ? 40 : TURN_MS;
    window.setTimeout(() => {
      setDest(to);
      window.setTimeout(() => {
        if (to === "home") setHomeAnim("home-back");
        setView(to);
        setDest(null);
        setTapped(null);
        busy.current = false;
        window.scrollTo(0, 0);
      }, turn);
    }, hold);
  };

  // From the Library, "Play along" / "Score your playing" stashes the chosen
  // score (+ mode) and opens the Score section, which reads it.
  const handlePractice = (score: LibraryScore, mode: ScoreMode = "upload") => {
    setActiveScore(score, mode);
    go("score");
  };

  // Settings can be opened from anywhere; its back button returns to the origin.
  const settingsFrom = useRef<View>("home");
  const openSettings = () => {
    if (view === "settings") return;
    settingsFrom.current = view;
    go("settings");
  };

  // Sound Check (first-run onboarding) — nudged on practice sections until done.
  const [showSoundNudge, setShowSoundNudge] = useState(() => !isOnboarded());
  const soundcheckFrom = useRef<View>("home");
  const openSoundCheck = () => {
    if (view === "soundcheck") return;
    soundcheckFrom.current = view;
    go("soundcheck");
  };

  // Guided tour (first-run walkthrough of the home screen). Auto-starts once
  // the boot veil has lifted AND the home entrance animation has detached
  // (homeAnim === "") so the spotlight isn't chasing flying cards; replayable
  // from Settings → Help. The overlay only renders on home, where its
  // data-tour anchors live, so a replay tapped in Settings first turns the
  // page back home and the tour appears as home settles.
  // First-run welcome (account setup) — shows once, before the guided tour.
  const [welcomeOpen, setWelcomeOpen] = useState(() => !isWelcomeSeen());
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    if (bootPhase !== "done" || view !== "home" || homeAnim !== "") return;
    if (welcomeOpen || tourOpen || isTourSeen()) return;
    setTourOpen(true);
  }, [bootPhase, view, homeAnim, tourOpen, welcomeOpen]);
  const replayTour = () => {
    setTourOpen(true);
    go("home");
  };

  // Phone back gesture: a left-edge swipe right exits the current section /
  // Settings / Sound Check — same destination as the page's back button.
  // Disabled on home (nowhere to go back to). go() already ignores calls
  // mid-transition, so a swipe during a page turn is safely dropped.
  const backTo: View | null =
    view === "home"
      ? null
      : view === "settings"
        ? settingsFrom.current
        : view === "soundcheck"
          ? soundcheckFrom.current
          : "home";
  useSwipeBack(backTo === null ? null : () => go(backTo));

  const SECTIONS: Section[] = [
    { id: "tuner", label: "Tuner", blurb: "True intonation, live", hue: "violet", icon: <TuneIcon />, corner: true, node: <Tuner /> },
    { id: "metronome", label: "Metronome", blurb: "Keep time", hue: "cyan", icon: <MetronomeIcon />, corner: true, node: <Metronome /> },
    { id: "scales", label: "Scales", blurb: "The daily ritual", hue: "pink", icon: <TargetIcon />, node: <ScalePractice /> },
    { id: "score", label: "Score", blurb: "Play your music, get graded", hue: "blue", icon: <ScoreIcon />, wide: true, node: <ScorePractice /> },
    { id: "pro", label: "Pro", blurb: "Study the masters", hue: "amber", icon: <PlayIcon />, wide: true, node: <ProCompare /> },
    { id: "library", label: "Library", blurb: "250,000 scores to explore", hue: "green", icon: <SearchIcon />, wide: true, node: <LibrarySearch onPractice={handlePractice} /> },
    { id: "quests", label: "Quests", blurb: "Daily goals, streaks, badges", hue: "amber", icon: <MedalIcon />, node: <QuestsView /> },
    { id: "history", label: "History", blurb: "Trends and streaks", hue: "violet", icon: <ClockIcon />, node: <HistoryView /> },
    { id: "community", label: "Community", blurb: "Friends, feeds, follows", hue: "amber", icon: <PeopleIcon />, node: <CommunityView /> },
    { id: "omr", label: "Import", blurb: "From paper to playable", hue: "cyan", icon: <ScanIcon />, node: <OmrWizard onGoToScore={() => go("score")} /> },
  ];

  const turning = dest !== null;
  const goingHome = dest === "home";

  // The boot veil sits above everything; home mounts when the reveal starts so
  // its card entrance plays through the lifting veil.
  const veil =
    bootPhase !== "done" ? (
      <div className={["boot", bootPhase === "reveal" ? "boot-hide" : ""].join(" ")} aria-hidden="true">
        <Logo size={120} className="boot-logo" />
        <span className="boot-word">
          Tentacle<span className="brand-dot">.</span>
        </span>
      </div>
    ) : null;

  if (bootPhase === "draw") {
    return veil;
  }

  if (view === "home") {
    return (
      <>
        {veil}
        <div className={["home-screen", turning ? "page-leave" : homeAnim].join(" ")}>
        {/* Quick-tool toolbar: the Tuner and Metronome live here as small icon
            buttons (not home cards), alongside the Settings gear. */}
        <div className="home-toolbar">
          {SECTIONS.filter((s) => s.corner).map((s) => (
            <button
              key={s.id}
              className="corner-btn"
              data-tour={s.id}
              aria-label={s.label}
              title={s.label}
              onClick={() => go(s.id)}
            >
              {s.icon}
            </button>
          ))}
          <button className="corner-btn" data-tour="settings" aria-label="Settings" onClick={openSettings}>
            <GearIcon />
          </button>
        </div>
        <header className="home-hero">
          <Logo size={44} className="hero-logo" />
          <h1 className="brand">
            Tentacle<span className="brand-dot">.</span>
          </h1>
          <p className="brand-sub">Strings karaoke · your practice companion</p>
        </header>

        {/* Layout-neutral wrapper: the tour spotlights the whole widget strip. */}
        <div data-tour="widgets">
          <HomeWidgets onOpen={() => go("quests")} />
        </div>

        <nav className="home-cards" aria-label="Sections">
          {SECTIONS.filter((s) => !s.corner).map((s, i) => (
            <button
              key={s.id}
              data-tour={`card-${s.id}`}
              className={[
                "home-card",
                `hue-${s.hue}`,
                tapped === i ? "card-lift" : "",
                tapped != null && tapped !== i ? "card-sink" : "",
              ].join(" ")}
              style={{ "--i": i, "--d": tapped != null ? Math.abs(i - tapped) : 0 } as CSSProperties}
              onClick={() => go(s.id, i)}
            >
              <span className="card-icon" aria-hidden="true">
                {s.icon}
              </span>
              <span className="card-titles">
                <span className="card-title">{s.label}</span>
                <span className="card-sub">{s.blurb}</span>
              </span>
              <span className="card-chevron" aria-hidden="true">
                <ChevronRightIcon />
              </span>
            </button>
          ))}
        </nav>
        </div>
        {welcomeOpen && <Welcome onClose={() => setWelcomeOpen(false)} />}
        {tourOpen && <Tour onClose={() => setTourOpen(false)} />}
      </>
    );
  }

  if (view === "settings") {
    return (
      <div
        key="settings"
        className={["section-page", turning ? "page-leave-back" : "page-enter"].join(" ")}
      >
        <header className="m3-top-app-bar">
          <button
            className="back-btn"
            onClick={() => go(settingsFrom.current)}
            aria-label="Back"
          >
            <ArrowLeftIcon />
          </button>
          <span className="head-icon hue-violet" aria-hidden="true">
            <GearIcon />
          </span>
          <span className="title">Settings</span>
        </header>

        <main>
          <SettingsView onRunSoundCheck={openSoundCheck} onReplayTour={replayTour} />
        </main>
      </div>
    );
  }

  if (view === "soundcheck") {
    return (
      <div
        key="soundcheck"
        className={["section-page", turning ? "page-leave-back" : "page-enter"].join(" ")}
      >
        <header className="m3-top-app-bar">
          <button
            className="back-btn"
            onClick={() => go(soundcheckFrom.current)}
            aria-label="Back"
          >
            <ArrowLeftIcon />
          </button>
          <span className="head-icon hue-violet" aria-hidden="true">
            <TuneIcon />
          </span>
          <span className="title">Sound Check</span>
        </header>

        <main>
          <SoundCheck
            onDone={() => {
              setShowSoundNudge(false);
              go(soundcheckFrom.current);
            }}
          />
        </main>
      </div>
    );
  }

  const section = SECTIONS.find((s) => s.id === view)!;
  return (
    <div
      key={section.id}
      className={[
        "section-page",
        turning ? (goingHome ? "page-leave-back" : "page-leave") : "page-enter",
      ].join(" ")}
    >
      <header className="m3-top-app-bar">
        <button className="back-btn" onClick={() => go("home")} aria-label="Back to home">
          <ArrowLeftIcon />
        </button>
        <span className={`head-icon hue-${section.hue}`} aria-hidden="true">
          {section.icon}
        </span>
        <span className="title">{section.label}</span>
        <span className="subtitle">{section.blurb}</span>
        <button className="back-btn bar-gear" aria-label="Settings" onClick={openSettings}>
          <GearIcon />
        </button>
      </header>

      <main className={section.wide ? "wide" : ""}>
        {showSoundNudge && PRACTICE_TABS.includes(section.id) && (
          <SoundCheckBanner onOpen={openSoundCheck} onDismiss={() => setShowSoundNudge(false)} />
        )}
        {/* Keyed per section: a crash inside one section shows a recoverable
            fallback (the app bar's back button stays live), and navigating
            elsewhere remounts a clean boundary. */}
        <ErrorBoundary key={section.id}>{section.node}</ErrorBoundary>
      </main>
    </div>
  );
}
