import { MicIcon, ScanIcon, SearchIcon, TargetIcon, TuneIcon } from "../ui/icons.tsx";

interface KaraokeViewProps {
  /** "I have my own sheet music" → the OMR import wizard. */
  onImport: () => void;
  /** "Find a piece to play" → the Library tab. */
  onFindMusic: () => void;
  /** Open strings & bow control warm-up. */
  onWarmup: () => void;
  /** Scales & arpeggios. */
  onScales: () => void;
}

/**
 * Karaoke — the "get a piece to play" funnel. Quick warm-up shortcuts (open
 * strings / scales & arpeggios) sit up top; below, the one question that forks
 * the flow: do you already have the sheet music, or want to find some?
 */
export function KaraokeView({ onImport, onFindMusic, onWarmup, onScales }: KaraokeViewProps) {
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
