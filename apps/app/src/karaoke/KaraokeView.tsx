import { ArrowLeftIcon, ChevronRightIcon, PeopleIcon, PersonIcon, ShareIcon } from "../ui/icons.tsx";
import { Mascot } from "../quests/widgets.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { formatDuration, todayMs } from "../state/studioTime.ts";
import { StudioView } from "../studio/StudioView.tsx";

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
}

/**
 * Public/friends studios are deferred on a backend budget (see the matching flag
 * in community/CommunityView.tsx, which hides the "Live now" browse list). With
 * nowhere to be discovered from, going live would only burn the 12s presence
 * heartbeat, so the door offers the private room alone. Flip to `true` to bring
 * the Friends/Everyone rooms back — presence and the room UI are untouched.
 */
const SOCIAL_STUDIOS_ENABLED = false;

/**
 * Karaoke — the Studio door. A "get ready to practice" screen that sits on a
 * root tab like Home or Community, so the bottom nav stays put underneath it
 * (App.tsx). It's built in the home screen's language: a dark hero with Inky,
 * then a warm bento of "rooms". Tapping a room opens the studio in that
 * visibility, forking the whole tab into StudioView (tools + the sheet-music
 * funnel) — and *that* is when the nav goes away, so the room is full-screen and
 * "Leave studio" is the way out. The session lives in useStudioSession so it
 * survives launching a tool, which unmounts this tab.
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
        onOpenLessons={onOpenLessons}
      />
    );
  }

  return (
    <div className="studio-door">
      <div className="studio-door-top">
        <button className="studio-door-back" onClick={onExit} aria-label="Back">
          <ArrowLeftIcon />
        </button>
      </div>

      {/* Dark ink hero — the home screen's focal motif: kicker, big title, Inky
          lounging over the concentric "sound rings". */}
      <div className="studio-door-hero">
        <span className="studio-door-rings" aria-hidden="true" />
        <span className="studio-door-hero-body">
          <span className="studio-door-kicker">Studio</span>
          <span className="studio-door-title">Let&apos;s practice</span>
          <span className="studio-door-sub">
            {today > 0
              ? `${formatDuration(today)} practised today — back for more?`
              : "Your room for the tuner, metronome, scales and pieces — all in one place."}
          </span>
        </span>
        <span className="studio-door-mascot" aria-hidden="true">
          <Mascot happy size={104} />
        </span>
      </div>

      {SOCIAL_STUDIOS_ENABLED && <span className="studio-door-label">Choose your room</span>}

      <div className="studio-door-rooms">
        {SOCIAL_STUDIOS_ENABLED ? (
          <>
            <button className="studio-room-tile" onClick={() => enterStudio("private")}>
              <span className="studio-room-ico" aria-hidden="true">
                <PersonIcon />
              </span>
              <span className="studio-room-name">Just me</span>
              <span className="studio-room-desc">A private room — no one watching.</span>
            </button>

            <button
              className="studio-room-tile"
              disabled={!signedIn}
              onClick={() => enterStudio("friends")}
            >
              <span className="studio-room-ico" aria-hidden="true">
                <PeopleIcon />
              </span>
              <span className="studio-room-name">Friends</span>
              <span className="studio-room-desc">Let friends drop in and cheer you on.</span>
            </button>

            <button
              className="studio-room-tile wide"
              disabled={!signedIn}
              onClick={() => enterStudio("public")}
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
          </>
        ) : (
          /* Sole room while social studios are deferred — `wide` so it fills the
             row the two-up bento would otherwise leave half-empty. */
          <button className="studio-room-tile wide" onClick={() => enterStudio("private")}>
            <span className="studio-room-ico" aria-hidden="true">
              <PersonIcon />
            </span>
            <span className="studio-room-text">
              <span className="studio-room-name">Just me</span>
              <span className="studio-room-desc">A private room — no one watching.</span>
            </span>
            <ChevronRightIcon />
          </button>
        )}
      </div>

      {SOCIAL_STUDIOS_ENABLED && !signedIn && (
        <p className="studio-door-hint">
          Sign in (Account tab) to practise with friends or go live.
        </p>
      )}
    </div>
  );
}
