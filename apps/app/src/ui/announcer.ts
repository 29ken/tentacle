/**
 * One live region for the whole app, mounted once and never unmounted.
 *
 * ARIA live regions announce CHANGES to a region that already exists in the
 * tree. Every banner in this app used to carry its own — `role="status"` on the
 * notice bar, the offline bar, the lock nudge — and every one of them returned
 * null until it had something to say, then mounted the region and its text in
 * the same commit. A region that appears already filled is the case screen
 * readers skip, and iOS VoiceOver, the one this app ships to, skips it most
 * reliably: a share-in that failed, the app going offline, the Guided Access
 * nudge all arrived in silence, while the bar sat on screen for its lifetime
 * unread. So the region is here, permanent and visually hidden (ui/LiveAnnouncer
 * .tsx), and the banners write INTO it. The visible bar is then just a bar.
 *
 * Text is given as parts, each rendered as its own text node, so a sentence and
 * its action label ("Couldn't import that file." / "Retry") stay separate
 * dictionary keys for the DOM translator rather than one spliced string no
 * locale has. A repeat of the same words still has to be spoken — going offline
 * twice is two events — so every call carries a sequence number the component
 * keys the node on: a fresh node is a change, identical text or not.
 *
 * Plain module state, like ui/notices.ts: side-effect code announces without
 * pulling React in.
 */
import { useSyncExternalStore } from "react";

export interface Announcement {
  parts: readonly string[];
  /** Increments per call; the component keys its node on it so repeats are heard. */
  seq: number;
}

let current: Announcement = { parts: [], seq: 0 };
const listeners = new Set<() => void>();

/** Say something to a screen reader. Empty parts are dropped; nothing said for none. */
export function announce(...parts: string[]): void {
  const said = parts.filter((p) => p.trim().length > 0);
  if (!said.length) return;
  current = { parts: said, seq: current.seq + 1 };
  for (const l of listeners) l();
}

/** Test seam. */
export function _resetAnnouncerForTests(): void {
  current = { parts: [], seq: 0 };
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

const get = () => current;

/** The latest announcement (tests; the component uses the hook). */
export function peekAnnouncement(): Announcement {
  return current;
}

export function useAnnouncement(): Announcement {
  return useSyncExternalStore(subscribe, get, get);
}
