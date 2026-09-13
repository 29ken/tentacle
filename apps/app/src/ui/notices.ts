/**
 * App-wide notices: one line the player needs to see, shown once, with something
 * they can do about it.
 *
 * The app had no such thing. Its failures were either a native dialog (which the
 * DOM translator cannot reach — see library/dialogCopy.ts) or nothing: a shared-in
 * file that failed to import simply vanished, with the only copy deleted in a
 * `finally` (audit b3#54). The celebration toaster is for good news and lives in the
 * gamification store; the offline bar is one fixed sentence. This is the third
 * thing: a small queue that any module may push to, rendered once at the app root
 * by ui/NoticeBar.tsx.
 *
 *   notify({ text: "Couldn't import that file.", action: { label: "Retry", run } });
 *
 * `text` is shown as its own text node, so an exact English sentence with a
 * dictionary entry is translated by the DOM translator, and a `tf()` result is
 * already in the right language. Keep it to one sentence; a notice is not a dialog.
 *
 * A notice is also SPOKEN, through ui/announcer.ts, because the bar itself cannot
 * be: it mounts with its text already inside, which is the live-region change a
 * screen reader does not reliably announce. The bar is what a sighted player sees;
 * the announcer is what a blind one hears, action label included, so they learn a
 * Retry exists.
 *
 * Plain module state with a subscribe(), like library/syncHold.ts, rather than a
 * zustand store: nothing here needs persistence or selectors, and a module that any
 * side-effect code can import must not pull React in.
 */
import { useSyncExternalStore } from "react";
import { announce } from "./announcer.ts";

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  id: number;
  text: string;
  action?: NoticeAction;
  /** Auto-dismiss after this many ms; null = stays until tapped. */
  ttlMs: number | null;
}

/** Long enough to read and reach for the action; a notice with one stays longer. */
export const NOTICE_TTL_MS = 6000;
export const NOTICE_TTL_WITH_ACTION_MS = 12000;

let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Show a notice. Returns its id, for an early dismiss. */
export function notify(n: {
  text: string;
  action?: NoticeAction;
  /** Override the default lifetime; `null` keeps it until tapped. */
  ttlMs?: number | null;
  /** A key that replaces an earlier notice with the same key instead of stacking. */
  key?: string;
}): number {
  const id = nextId++;
  const ttlMs = n.ttlMs === undefined ? (n.action ? NOTICE_TTL_WITH_ACTION_MS : NOTICE_TTL_MS) : n.ttlMs;
  const notice: Notice & { key?: string } = { id, text: n.text, action: n.action, ttlMs, key: n.key };
  notices = [...(n.key ? notices.filter((x) => (x as { key?: string }).key !== n.key) : notices), notice];
  emit();
  announce(n.text, n.action?.label ?? "");
  return id;
}

export function dismissNotice(id: number): void {
  const before = notices.length;
  notices = notices.filter((n) => n.id !== id);
  if (notices.length !== before) emit();
}

/** Test seam. */
export function clearNotices(): void {
  if (!notices.length) return;
  notices = [];
  emit();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

const get = () => notices;

/** The queue as it stands (tests; the UI uses the hook). */
export function peekNotices(): readonly Notice[] {
  return notices;
}

export function useNotices(): readonly Notice[] {
  return useSyncExternalStore(subscribe, get, get);
}
