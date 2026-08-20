/**
 * When — and how rarely — the app is allowed to mention how it's funded.
 *
 * Tentacle is free for every student and means to stay that way, which is worth
 * saying out loud once in a while. The risk is obvious: a "please donate" that
 * turns up on a schedule stops being information and becomes a tax on opening
 * the app. So the note is governed by a ledger rather than a timer, and every
 * rule here exists to make it appear less often, never more.
 *
 * The shape of it:
 *
 *  - **It is earned, not scheduled.** It waits for a real relationship with the
 *    app — two weeks of account and five finished practice sessions — so the
 *    first time anyone reads it, the thing being funded is already something
 *    they use. A brand-new account is never asked.
 *  - **It is rare and it retires.** Three appearances in a lifetime, sixty then
 *    a hundred and twenty days apart, each also gated on twenty more sessions.
 *    After the third it is gone for good with nothing to switch off.
 *  - **Reading it buys a year of silence.** Someone who tapped through has seen
 *    the page; asking again soon would only annoy the person most inclined to
 *    help.
 *  - **It never asks a child or a classroom.** Money talk belongs to adults, and
 *    a student sitting in a school class is neither the payer nor a person who
 *    should be asked. Both gates fail CLOSED: unknown age means no note.
 *
 * The verdict is a pure function of a context object so the cadence can be
 * tested directly rather than waited out; the DOM half lives in SupportNote.tsx.
 */
import { canStore } from "../state/canStore.ts";
import { scopedKey } from "../state/accountScope.ts";

/** Where the note sends people. The page does the asking; the banner only points. */
export const SUPPORT_URL = "https://jointentacle.com/support";

/** Days of account history before the first note. */
export const MIN_ACCOUNT_DAYS = 14;
/** Finished practice sessions before the first note. */
export const FIRST_SESSIONS = 5;
/** Further sessions between later notes — time alone shouldn't earn one. */
export const REPEAT_SESSIONS = 20;
/** Quiet days after the 1st and 2nd showing. Its length is the point. */
export const GAP_DAYS = [60, 120];
/** Lifetime cap. After this the note is retired, switch or no switch. */
export const MAX_SHOWN = 3;
/** Quiet days after someone actually opens the funding page. */
export const READ_QUIET_DAYS = 365;

const DAY = 86_400_000;

export interface SupportNoteLedger {
  /** Epoch ms of each appearance, oldest first. Its length is also the copy shown. */
  shown: number[];
  /** When they last tapped through to the funding page (epoch ms). */
  read: number | null;
  /** "Don't show this again" — offered from the second appearance on. */
  off: boolean;
  /** Practice sessions finished since the last appearance. */
  sessions: number;
}

export const EMPTY_LEDGER: SupportNoteLedger = { shown: [], read: null, off: false, sessions: 0 };

export interface SupportNoteContext {
  now: number;
  /** Signed in. A signed-out device has no person to address. */
  signedIn: boolean;
  /** Known to be an adult. UNKNOWN MUST BE FALSE — see the fail-closed note above. */
  adult: boolean;
  /** In at least one classroom, i.e. using the app for school. */
  inClass: boolean;
  /** Account creation (epoch ms); null when it can't be read. */
  accountCreated: number | null;
  ledger: SupportNoteLedger;
}

/**
 * May the note appear right now? Every branch is a reason NOT to show it; the
 * only way through is to pass all of them, which is the intended asymmetry.
 */
export function shouldShowSupportNote(ctx: SupportNoteContext): boolean {
  const { now, ledger } = ctx;
  if (ledger.off) return false;
  if (ledger.shown.length >= MAX_SHOWN) return false;
  // Who: an adult, on their own account, not sitting in a class.
  if (!ctx.signedIn || !ctx.adult || ctx.inClass) return false;
  // Fail closed on an unreadable account age rather than treat it as ancient.
  if (ctx.accountCreated == null) return false;
  if (now - ctx.accountCreated < MIN_ACCOUNT_DAYS * DAY) return false;
  // Someone who has read the page is left alone for a year.
  if (ledger.read != null && now - ledger.read < READ_QUIET_DAYS * DAY) return false;

  const nth = ledger.shown.length; // 0 = never shown
  if (ledger.sessions < (nth === 0 ? FIRST_SESSIONS : REPEAT_SESSIONS)) return false;

  const last = ledger.shown[nth - 1];
  if (last != null) {
    const gap = GAP_DAYS[nth - 1] ?? GAP_DAYS[GAP_DAYS.length - 1] ?? 0;
    if (now - last < gap * DAY) return false;
  }
  return true;
}

export interface SupportNoteCopy {
  title: string;
  body: string;
}

/**
 * What each appearance says. Three different facts rather than one repeated ask:
 * a note that turns up twice a year should teach something the second time, and
 * the reason this app can be free is genuinely the interesting part.
 */
export const SUPPORT_NOTES: SupportNoteCopy[] = [
  {
    title: "Tentacle is free for every student",
    body: "Not a trial, and not a limited tier — grading runs on your own device, so a student costs us almost nothing to serve.",
  },
  {
    title: "Your practice never leaves this device",
    body: "Pitch, rhythm and bow analysis all run locally. There's no ad network here and nothing about you to sell.",
  },
  {
    title: "Nobody pays to learn here",
    body: "Lessons, grading and sheet music stay free whatever a family can afford. What that costs is covered elsewhere.",
  },
];

/** The copy for the nth appearance, clamped so it can never fall off the end. */
export function noteFor(nth: number): SupportNoteCopy {
  return (
    SUPPORT_NOTES[Math.min(Math.max(nth, 0), SUPPORT_NOTES.length - 1)] ?? SUPPORT_NOTES[0]!
  );
}

/** The "don't show this again" way out is offered once they've seen it before —
 *  a first-time reader gets a clean note, not a note plus an escape hatch. */
export function offersOptOut(ledger: SupportNoteLedger): boolean {
  return ledger.shown.length >= 2;
}

// --- persistence (per account; a device with two accounts keeps two ledgers) ---

const BASE = "tentacle.support.v1";

export function loadLedger(): SupportNoteLedger {
  if (!canStore()) return { ...EMPTY_LEDGER };
  try {
    const raw = localStorage.getItem(scopedKey(BASE));
    if (!raw) return { ...EMPTY_LEDGER };
    const p = JSON.parse(raw) as Partial<SupportNoteLedger>;
    return {
      shown: Array.isArray(p.shown) ? p.shown.filter((n) => typeof n === "number") : [],
      read: typeof p.read === "number" ? p.read : null,
      off: p.off === true,
      sessions: typeof p.sessions === "number" ? p.sessions : 0,
    };
  } catch {
    // A corrupt ledger must never surface the note MORE often than a fresh one
    // would, and an empty ledger is the conservative reading (it still has to
    // earn the session and tenure gates from zero).
    return { ...EMPTY_LEDGER };
  }
}

export function saveLedger(ledger: SupportNoteLedger): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(BASE), JSON.stringify(ledger));
  } catch {
    /* quota — losing the ledger is not worth breaking a practice session over */
  }
}

/** One finished practice session. Also the only writer that runs on a hot path. */
export function countSession(): SupportNoteLedger {
  const next = { ...loadLedger() };
  next.sessions += 1;
  saveLedger(next);
  return next;
}

/** The note went on screen: stamp it and reset the session counter it just spent. */
export function recordShown(now: number): SupportNoteLedger {
  const l = loadLedger();
  const next = { ...l, shown: [...l.shown, now], sessions: 0 };
  saveLedger(next);
  return next;
}

/** They opened the funding page — worth a year of quiet either way. */
export function recordRead(now: number): SupportNoteLedger {
  const next = { ...loadLedger(), read: now };
  saveLedger(next);
  return next;
}

/** They asked to stop being told. Permanent, and it needs no confirmation. */
export function turnOff(): SupportNoteLedger {
  const next = { ...loadLedger(), off: true };
  saveLedger(next);
  return next;
}
