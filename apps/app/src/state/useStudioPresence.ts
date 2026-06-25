/**
 * Owner-side studio presence — publishes a live room while you practise in a
 * PUBLIC or FRIENDS studio, so others can find, join, watch and comment. Private
 * studios publish nothing (purely local). Mounted once, in App, so the room
 * stays live while you're on another tab or inside a tool.
 *
 * On the session opening it calls /me/studio/open; every ~12s it heartbeats with
 * what you're doing (active tool + break state) and stores the returned room
 * (occupants + comments) for StudioView; on the session ending it closes the
 * room. All calls degrade silently (offline / server without the endpoint).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { community, type StudioRoomState } from "../api/community.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";
import { useStudioSession } from "./useStudioSession.ts";

const HEARTBEAT_MS = 12_000;

interface RoomStore {
  /** The owner's live room (null when private / signed out / not yet loaded). */
  room: StudioRoomState | null;
  setRoom: (room: StudioRoomState | null) => void;
}

export const useStudioRoom = create<RoomStore>((set) => ({
  room: null,
  setRoom: (room) => set({ room }),
}));

export function useStudioPresence(): void {
  const token = useCommunityAuth((s) => s.token);
  const visibility = useStudioSession((s) => s.session?.visibility ?? null);

  useEffect(() => {
    // A room is only published for a signed-in owner of a non-private session.
    if (token === null || visibility === null || visibility === "private") {
      useStudioRoom.getState().setRoom(null);
      return;
    }
    const vis = visibility; // narrowed to "public" | "friends"
    let cancelled = false;
    const store = () => useStudioRoom.getState();

    community
      .openStudio(token, vis)
      .then((room) => !cancelled && store().setRoom(room))
      .catch(() => {});

    const beat = () => {
      const s = useStudioSession.getState();
      community
        .studioHeartbeat(token, s.activeTool, s.onBreak)
        .then((room) => !cancelled && store().setRoom(room))
        .catch(() => {});
    };
    const id = window.setInterval(beat, HEARTBEAT_MS);

    return () => {
      cancelled = true;
      window.clearInterval(id);
      community.closeStudio(token).catch(() => {});
      useStudioRoom.getState().setRoom(null);
    };
  }, [token, visibility]);
}
