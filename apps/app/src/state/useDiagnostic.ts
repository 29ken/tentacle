/**
 * Cold-start diagnostic status — drives the "take the skill check" nudge.
 *
 * Fetches GET /student/diagnostic once signed in and tracks how far the user has
 * got. `dismissed` is deliberately SESSION-ONLY (in memory): tapping "Later" hides
 * the banner for this run but it returns next launch, so it stays a gentle
 * persistent nudge until the diagnostic is actually complete (Ken's spec). Skills
 * seed through the normal /student/sessions ingest when each probe take is recorded
 * with `metadata.diagnostic_probe`; this store only owns the nudge state.
 */
import { create } from "zustand";
import { fetchDiagnostic, type DiagnosticInfo } from "../api/student.ts";

interface DiagnosticState {
  info: DiagnosticInfo | null;
  loaded: boolean;
  dismissed: boolean;
  /** Fetch the diagnostic status (idempotent; no-op once loaded). */
  load: () => Promise<void>;
  /** Re-fetch (e.g. after finishing a probe) to refresh completion. */
  refresh: () => Promise<void>;
  /** Hide the nudge for this session (returns next launch). */
  dismiss: () => void;
  /** Optimistically mark complete after the last probe, before a refresh. */
  markComplete: () => void;
}

export const useDiagnostic = create<DiagnosticState>((set, get) => ({
  info: null,
  loaded: false,
  dismissed: false,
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
}));

/** Whether the skill-check nudge should show: signed in (info present), not yet
 *  complete, and not dismissed this session. Pure — easy to unit-test. */
export function shouldShowDiagnostic(s: {
  info: DiagnosticInfo | null;
  dismissed: boolean;
}): boolean {
  return !!s.info && !s.info.is_complete && !s.dismissed;
}
