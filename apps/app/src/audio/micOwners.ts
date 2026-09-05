import { useEffect } from "react";
import { create } from "zustand";

/**
 * How many components are holding the microphone right now.
 *
 * Two concurrent mic sessions fight on iOS — the second `getUserMedia` can leave the first
 * with a dead stream — so the app has always had a rule that only one thing listens at a
 * time. That rule used to be expressed as a hand-kept list of screens (`MIC_FREE_PUSHES` in
 * App), which works only while "does this screen own a mic?" is a property of the SCREEN.
 * It stopped being one when the readers grew tools of their own: a sheet of music owns no
 * mic until you open its floating tuner or tap 🎙 to record, and then it owns one until you
 * close it again.
 *
 * So the fact is recorded where the mic is actually opened, and the studio's passive
 * loudness monitor (the one listener that is not a tool) reads it and stands down. Nothing
 * is lost by standing down: every tool that holds the mic already feeds the same
 * `playingSignal` the monitor exists to feed.
 *
 * A count rather than a flag, because a stop-then-start swap briefly has two alive and a
 * boolean would be cleared by the one leaving.
 */
interface MicOwnersState {
  /** Live mic sessions owned by tools (never the studio monitor itself). */
  count: number;
}

export const useMicOwners = create<MicOwnersState>(() => ({ count: 0 }));

/** Register this component as holding the mic for as long as `active` stays true. */
export function useOwnsMic(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    useMicOwners.setState((s) => ({ count: s.count + 1 }));
    return () => useMicOwners.setState((s) => ({ count: Math.max(0, s.count - 1) }));
  }, [active]);
}
