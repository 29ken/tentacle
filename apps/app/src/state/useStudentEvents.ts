/**
 * Local mirror of the server's dated events (lesson day, milestones, blackouts).
 *
 * The server is the source of truth — these are written by /student/events and
 * arrive on the student model. But local notifications are scheduled ON DEVICE,
 * with no network, so "is tonight a lesson night?" has to be answerable offline.
 * Hence a cache, refreshed whenever the model is fetched.
 *
 * Account-scoped: a cached lesson day must not leak to the next person to sign
 * in on a shared device. Nothing is absorbed from the anonymous bucket — events
 * only exist for signed-in accounts, so there is never anonymous data to merge.
 */
import { create } from "zustand";

import type { StudentEvent } from "../api/student.ts";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

export const STUDENT_EVENTS_KEY = "tentacle.studentevents.v1";

interface Persisted {
  version: 1;
  events: StudentEvent[];
}

function read(): StudentEvent[] {
  if (!canStore()) return [];
  try {
    const raw = localStorage.getItem(scopedKey(STUDENT_EVENTS_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return Array.isArray(parsed?.events) ? (parsed.events as StudentEvent[]) : [];
  } catch {
    return [];
  }
}

function write(events: StudentEvent[]): void {
  if (!canStore()) return;
  try {
    const payload: Persisted = { version: 1, events };
    localStorage.setItem(scopedKey(STUDENT_EVENTS_KEY), JSON.stringify(payload));
  } catch {
    /* quota / disabled storage — the cache is best-effort by design */
  }
}

interface StudentEventsState {
  events: StudentEvent[];
  /** Replace the cache with what the server just returned. */
  setEvents(events: StudentEvent[]): void;
  /** Re-read the active account's bucket (scope switch). */
  reload(): void;
}

export const useStudentEvents = create<StudentEventsState>((set) => ({
  events: read(),
  setEvents(events) {
    write(events);
    set({ events });
  },
  reload() {
    set({ events: read() });
  },
}));

/** Refresh the offline mirror from a freshly-fetched model. */
export function cacheStudentEvents(events: StudentEvent[]): void {
  useStudentEvents.getState().setEvents(events);
}

accountScope.register({
  reload: () => useStudentEvents.getState().reload(),
  // Events belong to a server account; there is no anonymous bucket to merge.
  absorbAnon: () => {},
});
