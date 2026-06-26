import { ClockIcon, MicIcon, ScanIcon, SearchIcon, TargetIcon, TuneIcon } from "../ui/icons.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";
import { StudioView } from "../studio/StudioView.tsx";

interface KaraokeViewProps {
  /** "I have my own sheet music" → the OMR import wizard. */
  onImport: () => void;
  /** "Find a piece to play" → the Library tab. */
  onFindMusic: () => void;
  /** Open strings & bow control warm-up. */
  onWarmup: () => void;
  /** Scales & arpeggios. */
  onScales: () => void;
  /** Tuner (used inside the Studio). */
  onOpenTuner: () => void;
  /** Metronome (used inside the Studio). */
  onOpenMetronome: () => void;
  /** Daily practice set (used inside the Studio). */
  onOpenPracticeSet: () => void;
}

/**
 * Karaoke — the "get a piece to play" funnel. Quick warm-up shortcuts (open
 * strings / scales & arpeggios) sit up top; below, the one question that forks
 * the flow: do you already have the sheet music, or want to find some?
 *
 * This tab also hosts the **Studio**: while a studio session is open the whole
 * tab becomes the StudioView (its session lives in useStudioSession so it
 * survives launching a tool, which unmounts this tab — see App.tsx).
 */
export function KaraokeView({
  onImport,
  onFindMusic,
  onWarmup,
  onScales,
  onOpenTuner,
  onOpenMetronome,
  onOpenPracticeSet,
}: KaraokeViewProps) {
  const inStudio = useStudioSession((s) => s.session !== null);
  const enterStudio = useStudioSession((s) => s.enter);
  const today = useStudioSession((s) => todayMs(s.totals));
  const signedIn = useCommunityAuth((s) => s.token !== null);

  if (inStudio) {
    return (
      <StudioView
        onOpenTuner={onOpenTuner}
        onOpenMetronome={onOpenMetronome}
        onOpenScales={onScales}
        onOpenBowcheck={onWarmup}
        onOpenPracticeSet={onOpenPracticeSet}
        onFindMusic={onFindMusic}
        onImport={onImport}
      />
    );
  }

  return (
    <div className="karaoke-fork">
      <div className="karaoke-fork-head">
        <span className="karaoke-mark" aria-hidden="true">
          <MicIcon />
        </span>
        <h1>Let's play something.</h1>
        <p className="hint">
          Warm up first, or jump straight to a piece — do you have your own sheet music, or want to
          find one?
        </p>
      </div>

      {/* Studio: track your practice time and reach every tool in one place.
          Pick who can drop in before you open it. */}
      <div className="karaoke-studio-card hue-violet">
        <div className="karaoke-studio-head">
          <span className="karaoke-studio-icon" aria-hidden="true">
            <ClockIcon />
          </span>
          <span className="karaoke-studio-text">
            <span className="karaoke-studio-title">Open your Studio</span>
            <span className="karaoke-studio-sub">
              {today > 0
                ? `${formatDuration(today)} practised today — keep the streak going.`
                : "Track your practice time with every tool in one place."}
            </span>
          </span>
        </div>
        {signedIn ? (
          <>
            <span className="karaoke-studio-q">Who can drop in?</span>
            <div className="karaoke-studio-vis">
              <button className="vis-opt" onClick={() => enterStudio("public")}>
                Public
              </button>
              <button className="vis-opt" onClick={() => enterStudio("friends")}>
                Friends
              </button>
              <button className="vis-opt" onClick={() => enterStudio("private")}>
                Private
              </button>
            </div>
          </>
        ) : (
          <div className="karaoke-studio-vis">
            <button className="vis-opt vis-opt-wide" onClick={() => enterStudio("private")}>
              Start a private session
            </button>
          </div>
        )}
      </div>

      {/* Warm-up shortcuts, above the sheet-music fork. */}
      <div className="karaoke-warmups">
        <button className="karaoke-warmup hue-green" onClick={onWarmup}>
          <span className="karaoke-warmup-icon" aria-hidden="true">
            <TuneIcon />
          </span>
          <span className="karaoke-warmup-label">Open strings &amp; bow control</span>
        </button>
        <button className="karaoke-warmup hue-pink" onClick={onScales}>
          <span className="karaoke-warmup-icon" aria-hidden="true">
            <TargetIcon />
          </span>
          <span className="karaoke-warmup-label">Scales &amp; arpeggios</span>
        </button>
      </div>

      <div className="karaoke-choices">
        <button className="karaoke-choice hue-cyan" onClick={onImport}>
          <span className="karaoke-choice-icon" aria-hidden="true">
            <ScanIcon />
          </span>
          <span className="karaoke-choice-title">I have my own sheet music</span>
          <span className="karaoke-choice-sub">
            Snap a photo or pick a PDF — we'll turn it into a playable score.
          </span>
        </button>

        <button className="karaoke-choice hue-green" onClick={onFindMusic}>
          <span className="karaoke-choice-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <span className="karaoke-choice-title">Find a piece to play</span>
          <span className="karaoke-choice-sub">
            Browse 250,000+ public-domain scores and start a play-along.
          </span>
        </button>
      </div>
    </div>
  );
}
