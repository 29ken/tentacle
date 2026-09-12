/**
 * What the studio clock does on the screen that is showing.
 *
 * The shell asks two questions on every render — is this a screen you *practise*
 * on, and may the loudness monitor hold the mic here — and this module owns both.
 * The table below is the single place either is written down.
 *
 * They live here, out of `App`, because the answer turns on something `App`'s own
 * routing cannot see. A full-screen reader — a scan in `PdfReader`, an engraved
 * score in `FullscreenScore`, an IMSLP page — is not a route: it is portalled over
 * everything from component state three levels down, so `tab` and the push stack
 * still say "Library" while sheet music fills the screen.
 *
 * Reading the answer off routing alone is what stopped the practice clock on the
 * one screen people practise from most. Opening a piece from the studio's "Play a
 * piece" left the session browsing for as long as the sheet was up, so the clock
 * stayed stopped — and the browse bar that would have said so was hidden under the
 * reader. Reached from the Library tab instead, the same sheet took the other half
 * of the same bug: nothing was browsing, but no mic was open either, so the idle
 * detector paused the clock a minute in however hard the player was playing. So a
 * reader answers both questions itself: finding the piece is over (you are looking
 * at it), and this is a screen to listen on.
 *
 * --- Why a table -----------------------------------------------------------
 *
 * Before this there was no table: two hand-kept arrays named the handful of
 * screens that were special, and every screen absent from both was judged by one
 * sensor — is the microphone hearing sound? That sensor is right about the tuner
 * and wrong about much else, because plenty of practice is silent and plenty of
 * silence is not practice:
 *
 *   • listening back to the take you just recorded is practice, and it is silent
 *     to the mic (the app is doing the sounding). The clock stopped, a full-screen
 *     break ambushed the playback, and the focus score booked the minutes as
 *     attention lost — the bug that prompted this table;
 *   • reading the report of a run, marking a fingering, tuning a peg by hand: also
 *     practice, also silent;
 *   • sitting in Settings, or scrolling the community feed, is not practice — but
 *     it stayed silent for the same 60 seconds and got the same verdict, so the
 *     clock billed half a minute of it and then took the screen over.
 *
 * So the class of the screen decides what may count as evidence of practice, and
 * presence — sound, touch, or the app's own playback (studio/activitySignal) —
 * decides the separate question of whether anyone is still here. See
 * state/useStudioTicker for how the two are applied.
 */

/**
 * What the screen on show is FOR, as far as the practice clock is concerned.
 *
 *   • "practice" — a screen you work on. Time here counts while there is any
 *     evidence of the player: sound at the mic, a take playing back, or a hand on
 *     the screen. This is the only class that bills.
 *   • "browse" — a screen you use to *choose* what to play. The clock stops the
 *     moment it opens (not 60s later, which used to bill searching as practice)
 *     and says so in a slim bar rather than a full-screen takeover, which would
 *     bury the search. Sound still restarts it: the mic stays open here, so
 *     picking the violin up with the picker on screen resumes the clock on its
 *     own. Touching does not — scrolling a list of pieces is not practice.
 *   • "away" — a screen with nothing to do with practising: settings, your
 *     profile, notifications, the feed. Same immediate stop and the same slim bar,
 *     but the mic is not held: nobody plays the violin while reading the feed, and
 *     an open mic there is a lit indicator and a flat battery for nothing.
 *
 * Neither "browse" nor "away" ever bills, so a hand on the screen cannot inflate
 * anyone's practice time: the screens where touching means working are exactly the
 * screens classed "practice".
 */
export type StudioScreenKind = "practice" | "browse" | "away";

/** How one screen answers both questions. */
interface ScreenRule {
  kind: StudioScreenKind;
  /**
   * May the studio's loudness monitor hold the mic here? Only about the SCREEN —
   * whether some tool is already holding the mic is decided by the monitor itself
   * (see useStudioPlayingMonitor and audio/micOwners), because that is a fact
   * about the mic rather than about where you are.
   */
  mic: boolean;
}

const practice = (mic: boolean): ScreenRule => ({ kind: "practice", mic });
const browse: ScreenRule = { kind: "browse", mic: true };
const away: ScreenRule = { kind: "away", mic: false };

/**
 * Every screen the app can show, and what the clock does there.
 *
 * The union is spelled out rather than defaulted, so a new tab or pushed view is a
 * type error here until someone decides what it means for practice time. That is
 * the point: the old blind spot was screens nobody had thought about, all silently
 * inheriting "practice, judged by the microphone alone".
 *
 * Row by row, and why:
 *
 *   karaoke      the studio room itself — the clock's own home.
 *   tuner        tuning is practice, and it is the one screen the mic is never
 *                wrong about. Its own pitch engine feeds the activity signal.
 *   metronome    playing to a click is practice. It holds no mic of its own, so
 *                the monitor listens (echo cancellation subtracts the click).
 *   scales/play/ the graded tools. They own the mic through usePitch, so the
 *   bowcheck/    monitor stands down — but everything AFTER the run happens here
 *   soundcheck   too: the report, the annotated sheet, and the recording you play
 *                back. That is why "practice" bills on playback and on touch and
 *                not only on sound; it is the same screen either way.
 *   lessons      recording, transcribing and reading back a lesson. A lesson is
 *                practice time, and the recorder owns its own mic.
 *   library      searching your library is choosing, not playing — whichever tab
 *                you reached it from. A reader opened on top of it overrides this
 *                (see studioScreenKind): the sheet is the piece, not the search.
 *   practiceset  today's set: the picker you open to choose the next piece.
 *   home         the launcher — streak, quests, jump-back-in cards. Nothing on it
 *                is practice, but it is one tap from playing, so the mic stays.
 *   community    the feed, classes, friends. Reading, not playing.
 *   account      profile, sign-in, sync.
 *   settings     app settings.
 *   profile      your public profile.
 *   notifications the inbox.
 *   skills       your skill estimates — a report about practice, not practice.
 *   growth       Inky's growth and glimmers: a reward screen.
 *   badges       the medal cabinet: the same kind of reward screen.
 *
 * The "report" rows are the one judgement call worth revisiting: reading what the
 * app made of your playing is arguably part of the session. The reports inside the
 * graded tools count, because they are the tail of a run you have just done on
 * that very screen; the two standalone report tabs (skills, growth) do not,
 * because you can read them on a bus.
 */
const SCREENS = {
  // Tabs
  home: browse,
  community: away,
  karaoke: practice(true),
  library: browse,
  account: away,
  // Pushed views
  tuner: practice(false),
  metronome: practice(true),
  notifications: away,
  scales: practice(false),
  // The mic is held here: PerformStage — the full-screen sheet you play from — is
  // on this screen, and BETWEEN graded takes nothing else is listening. Practising a
  // phrase from the sheet then counted only the seconds spent touching the glass,
  // and the break takeover landed on people mid-phrase (audit b1#43). The monitor
  // stands itself down for the take's own mic (useMicOwners), so this costs the
  // run nothing and gives the practice in between its minutes.
  play: practice(true),
  settings: away,
  soundcheck: practice(false),
  bowcheck: practice(false),
  practiceset: browse,
  skills: away,
  growth: away,
  badges: away,
  profile: away,
  lessons: practice(false),
} as const satisfies Record<string, ScreenRule>;

/** Any screen the shell can show — a root tab, or a pushed full-screen view. */
export type StudioScreenId = keyof typeof SCREENS;

export interface StudioScreen {
  /** A practice session is open (of any origin). */
  studioActive: boolean;
  /** A full-screen reader is covering the app (see state/useFullscreenReader). */
  readerOpen: boolean;
  /** The root tab showing under the push stack. */
  tab: StudioScreenId;
  /** The pushed view on top of it, if any. */
  pushed: StudioScreenId | null;
}

/** The rule for whatever is actually on screen: the push if there is one, else
 *  the tab. A reader is handled by the callers below, not here. */
function rule(s: StudioScreen): ScreenRule {
  return SCREENS[s.pushed ?? s.tab];
}

/**
 * What the screen on show is for — the answer the practice clock runs on.
 *
 * A full-screen reader outranks the table: sheet music is a screen you play from,
 * whatever route it was opened over (see the note at the top of this file). With
 * no session open the question is moot, and "practice" is the answer that changes
 * nothing.
 */
export function studioScreenKind(s: StudioScreen): StudioScreenKind {
  if (!s.studioActive || s.readerOpen) return "practice";
  return rule(s).kind;
}

/**
 * Should the passive loudness monitor hold the mic here?
 *
 * Sheet music joins the yes-list from wherever it was opened. Whether some *tool*
 * is already holding the mic is not decided here: the monitor stands itself down
 * for that (see `useStudioPlayingMonitor` and `audio/micOwners`), because it is a
 * fact about the mic rather than about the screen.
 */
export function studioShouldListen(s: StudioScreen): boolean {
  return s.studioActive && (s.readerOpen || rule(s).mic);
}
