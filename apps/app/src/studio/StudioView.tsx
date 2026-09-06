import { useEffect } from "react";
import { sessionFocus, weekBars } from "./studioStats.ts";
import { STEP_TOOL, TOOLS, type Tool } from "./studioTools.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useStudioRoom } from "../state/useStudioPresence.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useLessonsEnabled } from "../state/useLessonsEnabled.ts";
import { stepReady, usePracticeSet, type PracticeStep } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { dayOf, groupByPiece, streakDays, type PieceGroup } from "../state/history.ts";
import { usePieceBests } from "../state/usePieceBests.ts";
import { useHistory } from "../state/useHistory.ts";
import { useGamification } from "../state/useGamification.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { useStudioLayout } from "../state/useStudioLayout.ts";
import { community } from "../api/community.ts";
import { buildStudioTimeline, todayMs, weekMs } from "../state/studioTime.ts";
import type { StudioLayoutProps } from "./studioParts.tsx";
import { StudioClassic } from "./StudioClassic.tsx";
import { StudioFocus } from "./StudioFocus.tsx";
import { StudioDashboard } from "./StudioDashboard.tsx";
import { StudioJournal } from "./StudioJournal.tsx";
import { StudioCoach } from "./StudioCoach.tsx";
import { StudioRepertoire } from "./StudioRepertoire.tsx";
import { StudioChain } from "./StudioChain.tsx";
import { StudioJourney } from "./StudioJourney.tsx";
import { StudioQuiet } from "./StudioQuiet.tsx";
import { chainState } from "./studioChain.ts";
import { journey } from "./studioJourney.ts";
import { coachActions } from "./studioCoach.ts";
import { dayKey } from "../state/studioTime.ts";

/** The shelf's openers — every one a bare `() => void`, so a Tool can name one. */
export interface StudioToolProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenScales: () => void;
  onOpenBowcheck: () => void;
  onOpenPracticeSet: () => void;
  /** Browse the library for a piece to play along to (stays inside the studio flow). */
  onFindMusic: () => void;
  /** Open the Lessons tool (record → transcribe → summarize). */
  onOpenLessons: () => void;
}

export interface StudioViewProps extends StudioToolProps {
  /**
   * Start one step of today's set. Only a `piece` step truly needs this — it
   * carries its own MusicXML, and loading that is the app router's job; the
   * other kinds are just their tool, so they go through the openers above.
   *
   * Optional on purpose: without it a piece step falls back to opening the
   * practice-set screen, which keeps this file working on its own (and keeps
   * the studio and karaoke halves of this change independently mergeable).
   */
  onStartStep?: (step: PracticeStep) => void;
  /**
   * Pick a piece out of the play history and open it again — what the
   * Repertoire room's cards do, and what a Coach action about a piece needs.
   * Resolving a group back to something playable is its own small problem
   * (see studio/resumeGroup.ts); the host owns the navigation, so it owns this.
   * Optional, so the studio still works standalone — without it those cards
   * simply don't offer to open anything.
   */
  onResumePiece?: (group: PieceGroup) => void;
  /** Open one of the player's classes (a Coach action with a deadline). */
  onOpenClass?: (classId: number) => void;
}

/**
 * The Studio — your personal practice room, opened from the Karaoke tab. It
 * tracks how long you practise (pausing on a break when you go quiet — see
 * useStudioTicker) and is the launch pad for every practice tool. When it's
 * public/friends, the room panel shows who's dropped in to watch + a comment
 * wall (presence published by useStudioPresence).
 *
 * This file is the room's BOOKKEEPING, not its look. It gathers everything the
 * room knows — the clock, the focus score, today's set, the journal, the room —
 * and hands it to whichever layout the player picked in Settings (see
 * useStudioLayout). Four shapes, one set of facts: a layout decides what to
 * show and how to arrange it, never what is true.
 */
export function StudioView(props: StudioViewProps) {
  const session = useStudioSession((s) => s.session);
  const onBreak = useStudioSession((s) => s.onBreak);
  const holding = useStudioSession((s) => s.holding);
  const totals = useStudioSession((s) => s.totals);
  const sessionMs = useStudioSession((s) => s.sessionMs);
  const sessionIdleMs = useStudioSession((s) => s.sessionIdleMs);
  const sessionBreakMs = useStudioSession((s) => s.sessionBreakMs);
  const sessionEvents = useStudioSession((s) => s.sessionEvents);
  const breakSince = useStudioSession((s) => s.breakSince);
  const leave = useStudioSession((s) => s.leave);
  const startBreak = useStudioSession((s) => s.startBreak);
  const setActiveTool = useStudioSession((s) => s.setActiveTool);
  const adopt = useStudioSession((s) => s.adopt);
  const room = useStudioRoom((s) => s.room);
  const token = useCommunityAuth((s) => s.token);
  const me = useCommunityAuth((s) => s.user);
  const steps = usePracticeSet((s) => s.steps);
  const doneToday = useDailyProgress((s) => s.done);
  const refreshProgress = useDailyProgress((s) => s.refresh);
  const lessonsOn = useLessonsEnabled((s) => s.enabled);
  const layout = useStudioLayout((s) => s.layout);
  // The streak the room is protecting — same reckoning the studio door uses
  // (KaraokeView), so the number doesn't change when you walk through it.
  const runs = useHistory((s) => s.runs);
  // Bests on record, not "best in the last 200 runs" — see state/usePieceBests.
  const bests = usePieceBests();
  const frozenDays = useGamification((s) => s.frozenDays);
  const streakOverride = useStreakOverride((s) => s.value);

  // Showing the room = not inside a tool right now; clear what we report.
  useEffect(() => {
    setActiveTool("");
  }, [setActiveTool]);

  // Standing in the room claims an ambient (auto-started) session — from here
  // on the full studio experience applies (break screen, practice lock).
  useEffect(() => {
    adopt();
  }, [adopt]);

  // Re-sync today's ticks on entry, so a studio left open overnight doesn't show
  // yesterday's set as finished.
  useEffect(() => refreshProgress(), [refreshProgress]);

  if (!session) return null;

  const { visibility } = session;
  const today = todayMs(totals);
  const week = weekMs(totals);
  const shared = visibility !== "private";
  const streak =
    streakOverride != null ? streakOverride : streakDays(runs, new Date(), new Set(frozenDays));
  // Whether today is already on the streak's record. streakDays anchors on
  // today only when a run exists for it, so this is the same test it makes —
  // and it's what decides whether the set's end promises a day or protects one.
  const bankedToday = runs.some((r) => dayOf(r.date) === dayOf(new Date().toISOString()));

  const launch = (tool: Tool) => {
    // Report what we're practising to anyone watching, then open the tool.
    setActiveTool(tool.label);
    props[tool.onOpen]();
  };

  // Start a step of today's set. Tuning/warm-up/scales ARE their tool, so they
  // go through the same openers the shelf uses — and they still tick off,
  // because App checks off the first unfinished step of the matching kind when
  // the activity begins. A `piece` step carries its own music, so it needs the
  // router (onStartStep); without it we fall back to the practice-set screen,
  // which is also where a piece step with no music chosen has to go.
  const startStep = (step: PracticeStep) => {
    if (step.kind === "piece" && (!stepReady(step) || !props.onStartStep)) {
      return props.onOpenPracticeSet();
    }
    setActiveTool(STEP_TOOL[step.kind]);
    if (step.kind === "tuning") return props.onOpenTuner();
    if (step.kind === "warmup") return props.onOpenBowcheck();
    if (step.kind === "scales") return props.onOpenScales();
    props.onStartStep?.(step);
  };

  const postComment =
    token && me
      ? async (text: string) => {
          const fresh = await community.addStudioComment(token, me.username, text);
          useStudioRoom.getState().setRoom(fresh);
        }
      : undefined;

  // Lessons is deferred pre-revenue — the pill shows only for accounts the
  // server allows (internal/demo). Everyone else never sees this entry point.
  const visible = TOOLS.filter((t) => t.onOpen !== "onOpenLessons" || lessonsOn);
  // The running break is added at render time so the score decays while you're
  // away. The clock's per-second accrual re-renders this view whenever the
  // score could rise; while paused, the break screen covers the room anyway.
  const breakNowMs =
    sessionBreakMs + (onBreak && breakSince != null ? Math.max(0, Date.now() - breakSince) : 0);
  const focus = sessionFocus({
    activeMs: sessionMs,
    breakMs: breakNowMs,
    idleMs: sessionIdleMs,
    events: sessionEvents,
  });
  // Door to door, for the journal. Floored at what we've actually accounted for
  // the same way leave() does, so a clock skew can never lay the log out
  // against a span shorter than the stretches inside it.
  const wallMs = Math.max(
    Date.now() - new Date(session.startedAt).getTime(),
    sessionMs + breakNowMs,
  );

  // The longer story, for the rooms built around motivation rather than
  // measurement. All of it is folded from history the app already keeps — the
  // studio adds no new bookkeeping to show any of it.
  const pieces = groupByPiece(runs, bests).slice(0, 12);
  const chain = chainState(totals.daily);
  const theJourney = journey(runs, totals.lifetimeMs);
  // "Tuned this session" is read off the journal rather than tracked: opening
  // the tuner IS the event, and a tuning step ticked today counts too.
  const tunedThisSession =
    sessionEvents.some((e) => e.kind === "tool" && e.detail === "Tuner") ||
    steps.some((s) => s.kind === "tuning" && doneToday.includes(s.id));
  const coach = coachActions({
    today: dayKey(),
    steps,
    done: doneToday,
    runs,
    pieces,
    // Homework is the one signal the coach can't see yet: assignments live
    // behind the per-class detail cache that Home's DueHomework loads with a
    // component per class, and that loader can't be lifted out of `home/`
    // from here. The input is part of the contract (and tested) so wiring it
    // is a change to this call and nothing else.
    due: [],
    tunedThisSession,
    todayMin: Math.floor(today / 60_000),
  });

  const layoutProps: StudioLayoutProps = {
    session,
    todayMs: today,
    weekMs: week,
    lifetimeMs: totals.lifetimeMs,
    weekBars: weekBars(totals),
    holding,
    onBreak,
    sessionMs,
    wallMs,
    segments: buildStudioTimeline(sessionEvents, wallMs),
    focus,
    steps,
    done: doneToday,
    next: steps.find((s) => !doneToday.includes(s.id)),
    streak,
    bankedToday,
    pieces,
    daily: totals.daily,
    chain,
    journey: theJourney,
    coach,
    onResumePiece: props.onResumePiece,
    onOpenClass: props.onOpenClass,
    tools: visible,
    visibility,
    shared,
    room,
    signedIn: token != null,
    onLaunch: launch,
    onStartStep: startStep,
    onEditSet: props.onOpenPracticeSet,
    onBreakStart: startBreak,
    // Called through a lambda, not passed straight in: leave() reads its first
    // argument as the reason a session ended, not as a click.
    onLeave: () => leave(),
    onComment: postComment,
  };

  if (layout === "focus") return <StudioFocus {...layoutProps} />;
  if (layout === "dashboard") return <StudioDashboard {...layoutProps} />;
  if (layout === "journal") return <StudioJournal {...layoutProps} />;
  if (layout === "coach") return <StudioCoach {...layoutProps} />;
  if (layout === "repertoire") return <StudioRepertoire {...layoutProps} />;
  if (layout === "chain") return <StudioChain {...layoutProps} />;
  if (layout === "journey") return <StudioJourney {...layoutProps} />;
  if (layout === "quiet") return <StudioQuiet {...layoutProps} />;
  return <StudioClassic {...layoutProps} />;
}
