/**
 * Cold-start diagnostic status — drives the "take the skill check" nudge.
 *
 * Fetches GET /student/diagnostic once signed in and tracks how far the user has
 * got. `dismissed` is deliberately SESSION-ONLY (in memory): tapping "Later" hides
 * the banner for this run but it returns next launch, so it stays a gentle
 * persistent nudge until the diagnostic is actually complete (Ken's spec). Skills
 * seed through the normal /student/sessions ingest when each probe take is recorded
 * with `metadata.diagnostic_probe`; this store only owns the nudge state.
 *
 * PROGRESS IS PER-PROBE, so closing the check half-way resumes where you left off
 * instead of restarting at probe 1. The server is the source of truth
 * (`completed_probe_ids`), but each take is POSTed fire-and-forget and its ingest
 * lags, so a `refresh()` straight after grading can still answer "not done".
 * `localDone` remembers the probes graded THIS session and is union'd with the
 * server's list — that union is what "how far have I got" means anywhere in the UI.
 */
import { create } from "zustand";
import { fetchDiagnostic, type DiagnosticInfo, type DiagnosticProbe } from "../api/student.ts";

interface DiagnosticState {
  info: DiagnosticInfo | null;
  loaded: boolean;
  dismissed: boolean;
  /** Probe ids graded this session — covers the window before the server sees them. */
  localDone: string[];
  /** Fetch the diagnostic status (idempotent; no-op once loaded). */
  load: () => Promise<void>;
  /** Re-fetch (e.g. after finishing a probe) to refresh completion. */
  refresh: () => Promise<void>;
  /** Hide the nudge for this session (returns next launch). */
  dismiss: () => void;
  /** Optimistically mark complete after the last probe, before a refresh. */
  markComplete: () => void;
  /** Record that a probe was just graded, so a close/reopen resumes past it. */
  markProbeDone: (id: string) => void;
  /** Drop this session's progress — the signed-in user changed, so it isn't theirs. */
  clearLocalDone: () => void;
}

export const useDiagnostic = create<DiagnosticState>((set, get) => ({
  info: null,
  loaded: false,
  dismissed: false,
  localDone: [],
  load: async () => {
    if (get().loaded) return;
    set({ info: await fetchDiagnostic(), loaded: true });
  },
  refresh: async () => {
    set({ info: await fetchDiagnostic(), loaded: true });
  },
  dismiss: () => set({ dismissed: true }),
  markComplete: () =>
    set((s) => ({ info: s.info ? { ...s.info, is_complete: true } : s.info })),
  markProbeDone: (id) =>
    set((s) => (s.localDone.includes(id) ? {} : { localDone: [...s.localDone, id] })),
  clearLocalDone: () => set({ localDone: [] }),
}));

/** Every probe the user has finished: what the server has ingested, plus what was
 *  graded this session but may not have landed yet. */
export function completedProbeIds(s: {
  info: DiagnosticInfo | null;
  localDone?: string[];
}): Set<string> {
  return new Set([...(s.info?.completed_probe_ids ?? []), ...(s.localDone ?? [])]);
}

/**
 * The onboarding subset of the sequence — one probe per faculty, which is what
 * the nudge runs. The extended drills (crossings, shifts, double stops) are left
 * out on purpose: a genuine beginner can't execute them at all, so probing them
 * cold seeds a floor score that reads as data. They stay reachable through the
 * deliberate re-take in Settings, which runs the full list.
 *
 * Older servers don't send `core_probe_ids` — then every probe is core.
 */
export function coreProbes(info: DiagnosticInfo | null): DiagnosticProbe[] {
  if (!info) return [];
  const core = info.core_probe_ids;
  if (!core || core.length === 0) return info.probes;
  const want = new Set(core);
  return info.probes.filter((p) => want.has(p.id));
}

/** Index of the first probe still to play, or `probes.length` when none are left. */
export function nextProbeIndex(probes: DiagnosticProbe[], done: Set<string>): number {
  const i = probes.findIndex((p) => !done.has(p.id));
  return i === -1 ? probes.length : i;
}

/** Cursor after grading the probe at `from`: the next one not already recorded
 *  (a probe done in an earlier sitting is stepped over), else `probes.length`. */
export function advanceProbeIndex(
  probes: DiagnosticProbe[],
  done: Set<string>,
  from: number,
): number {
  let next = from + 1;
  while (next < probes.length && done.has(probes[next]!.id)) next++;
  return next;
}

/** Whether the skill-check nudge should show: signed in (info present), not yet
 *  complete, and not dismissed this session. Having finished every probe counts as
 *  complete even when the server hasn't caught up, so grading the last probe never
 *  bounces the banner back. Pure — easy to unit-test. */
export function shouldShowDiagnostic(s: {
  info: DiagnosticInfo | null;
  dismissed: boolean;
  localDone?: string[];
}): boolean {
  if (!s.info || s.dismissed || s.info.is_complete) return false;
  const done = completedProbeIds(s);
  // Against the CORE set: the extended drills are opt-in, so leaving them
  // unplayed must not keep the nudge coming back forever.
  const core = coreProbes(s.info);
  return !(core.length > 0 && core.every((p) => done.has(p.id)));
}
