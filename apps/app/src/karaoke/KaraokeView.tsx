import { MicIcon, ScanIcon, SearchIcon } from "../ui/icons.tsx";

interface KaraokeViewProps {
  /** "I have my own sheet music" → the OMR import wizard. */
  onImport: () => void;
  /** "Find a piece to play" → the Library tab. */
  onFindMusic: () => void;
}

/**
 * Karaoke — the "get a piece to play" funnel. It asks the one question that
 * forks the whole flow: do you already have the sheet music, or do you want to
 * find some? "Have my own" → scan it in (OMR); "Find a piece" → the Library.
 * Either path lands in the play-along + scoring session.
 */
export function KaraokeView({ onImport, onFindMusic }: KaraokeViewProps) {
  return (
    <div className="karaoke-fork">
      <div className="karaoke-fork-head">
        <span className="karaoke-mark" aria-hidden="true">
          <MicIcon />
        </span>
        <h1>Let's play something.</h1>
        <p className="hint">
          Do you have your own sheet music, or want to find a piece to play along to?
        </p>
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
