/**
 * The piece the player's teacher set, fetched once and shared.
 *
 * The practice set and Home both want it, and it costs one request per class, so
 * it lives in a store with a short freshness window rather than being fetched per
 * mount. Signed-out players (and anyone in no classes) simply have none, and every
 * caller falls back to the behaviour that existed before this.
 *
 * Failures are swallowed on purpose: homework is an ENHANCEMENT to the practice
 * set. A class server that's down must leave the routine working, not break the
 * one screen a student opens daily.
 */
import { create } from "zustand";
import { community } from "../api/community.ts";
import type { ClassroomDetail } from "../api/community.ts";
import { pickHomework, type Homework } from "./homework.ts";

/** How long a fetched pick stays fresh. Long enough that moving between Home and
 *  the practice set doesn't refetch; short enough that turning in a piece on one
 *  screen updates the other within a session. */
const FRESH_MS = 2 * 60 * 1000;

interface HomeworkState {
  homework: Homework | null;
  loading: boolean;
  fetchedAt: number | null;
  /** Fetch unless a fresh result is already in hand (or `force`). */
  refresh: (token: string | null, opts?: { force?: boolean }) => Promise<void>;
  clear: () => void;
}

export const useHomeworkStore = create<HomeworkState>((set, get) => ({
  homework: null,
  loading: false,
  fetchedAt: null,

  clear: () => set({ homework: null, fetchedAt: null, loading: false }),

  refresh: async (token, opts) => {
    if (token == null) {
      get().clear();
      return;
    }
    const { loading, fetchedAt } = get();
    if (loading) return;
    if (!opts?.force && fetchedAt != null && Date.now() - fetchedAt < FRESH_MS) return;

    set({ loading: true });
    try {
      const { classrooms } = await community.myClassrooms(token);
      // Only the classes they're actually in as a student can carry homework;
      // fetching a class they teach would be a wasted round trip.
      const mine = classrooms.filter((c) => c.role !== "teacher" && c.status !== "pending");
      const details = await Promise.all(
        mine.map((c) => community.getClassroom(token, c.id).catch(() => null)),
      );
      set({
        homework: pickHomework(
          details.filter((d): d is ClassroomDetail => d !== null),
          new Date(),
        ),
        fetchedAt: Date.now(),
        loading: false,
      });
    } catch {
      // Leave any previous pick in place rather than blanking the row on a blip.
      set({ loading: false, fetchedAt: Date.now() });
    }
  },
}));
