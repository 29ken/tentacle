/**
 * The one place the app mentions how it pays for itself.
 *
 * It rides the same top-notification furniture as the skill check — dropped in
 * under the status bar, tap to open, swipe up to hide — but with the opposite
 * temperament. The skill check wants to be taken; this one is content to be
 * ignored, and its cadence (ui/supportNote.ts) is built to make being ignored
 * cheap: three appearances in a lifetime, months apart, adults only.
 *
 * Two things about the timing are deliberate:
 *
 *  - **It arrives after the session summary is closed**, not during it and never
 *    at launch. A wrap is the one moment the app has just visibly done its job,
 *    and the note reads as a footnote to that rather than as an interruption of
 *    something. Practice is never interrupted: the note cannot appear while a
 *    session is open, because the only thing that arms it is a session ending.
 *  - **It yields to the skill check.** Both hang from the same 8px below the
 *    safe area, so if the cold-start nudge is up this one waits for another day
 *    rather than stack on top of it.
 *
 * The link goes out to the website on purpose. Money is collected there, in the
 * system browser, never in the app — which is both what the App Store rules ask
 * of an app that isn't an approved nonprofit, and the honest shape: the banner
 * points, the page explains and asks.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { shouldShowDiagnostic, useDiagnostic } from "../state/useDiagnostic.ts";
import { readCache } from "../state/resourceCache.ts";
import { CLASSES_KEY } from "../classroom/shared.tsx";
import type { ClassroomSummary } from "../api/community.ts";
import {
  beginToastSwipe,
  endToastSwipe,
  moveToastSwipe,
  type ToastSwipeState,
} from "../onboarding/toastSwipe.ts";
import {
  SUPPORT_URL,
  countSession,
  loadLedger,
  noteFor,
  offersOptOut,
  recordRead,
  recordShown,
  shouldShowSupportNote,
  turnOff,
  type SupportNoteLedger,
} from "./supportNote.ts";

/** Wait for the wrap to finish sliding away before dropping the note in. */
const AFTER_WRAP_MS = 900;
/** Left unread this long, it takes itself off screen — an ask that sits there
 *  until it's acknowledged is the kind that gets resented. */
const LINGER_MS = 14_000;

export function SupportNote() {
  const user = useCommunityAuth((s) => s.user);
  const token = useCommunityAuth((s) => s.token);
  const summary = useStudioSession((s) => s.summary);

  const [ledger, setLedger] = useState<SupportNoteLedger | null>(null); // non-null = on screen
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  // Latches on first touch: a running drop-in animation outranks an inline
  // transform, so a banner still animating is dead under the finger.
  const [grabbed, setGrabbed] = useState(false);
  const swipe = useRef<ToastSwipeState | null>(null);
  const moved = useRef(false);
  const hadSummary = useRef(false);

  const hide = useCallback(() => {
    setDismissing(true);
    window.setTimeout(() => {
      setLedger(null);
      setDismissing(false);
      setPull(0);
      setGrabbed(false);
    }, 240);
  }, []);

  /**
   * The whole trigger. A session summary appearing and then going away is one
   * finished practice session, which is the only event that can lead to a note.
   * Everything else here is a reason to stay silent.
   */
  useEffect(() => {
    if (summary) {
      hadSummary.current = true;
      return;
    }
    if (!hadSummary.current) return;
    hadSummary.current = false;

    const banked = countSession();
    if (!token || !user) return;

    // Adult, or a teacher (an account that runs a class is one by definition).
    // Anything less certain is not an adult — `is_adult` is absent on an older
    // server, in which case only the teacher route can qualify.
    const adult = user.is_adult === true || user.role === "teacher";
    // Being in a class means school, and school is no place to be asked for
    // money — but a teacher's own classes are exactly why they'd be asked.
    const classes = readCache<ClassroomSummary[]>(CLASSES_KEY)?.data ?? [];
    const inClass = user.role !== "teacher" && classes.length > 0;
    const created = Date.parse(user.created_at ?? "");

    if (
      !shouldShowSupportNote({
        now: Date.now(),
        signedIn: true,
        adult,
        inClass,
        accountCreated: Number.isFinite(created) ? created : null,
        ledger: banked,
      })
    )
      return;

    const timer = window.setTimeout(() => {
      // Re-checked on the way in, not just on the way here: the skill check is
      // dismissed per launch and may have dropped in while we waited. Read off
      // the STORE, not the render's `diag` — that binding is the snapshot from
      // whenever this effect last ran, which for a session ending while the
      // diagnostic fetch is still in flight is `info: null`, i.e. "no skill check
      // coming". The answer landing inside the wait then drops the skill check
      // into the slot, this fires against the stale copy, and the funding note
      // lands on top of it — and banks one of the three it gets in a lifetime.
      if (shouldShowDiagnostic(useDiagnostic.getState())) return;
      setLedger(recordShown(Date.now()));
    }, AFTER_WRAP_MS);
    return () => window.clearTimeout(timer);
    // Deliberately not depending on the diagnostic store: re-running this on
    // every diagnostic tick would re-arm the note against a session already
    // counted. The read above is what keeps it current instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, token, user]);

  // Unread and untouched, it leaves on its own.
  useEffect(() => {
    if (!ledger || dragging) return;
    const t = window.setTimeout(hide, LINGER_MS);
    return () => window.clearTimeout(t);
  }, [ledger, dragging, hide]);

  if (!ledger) return null;

  // `recordShown` already appended this appearance, so the copy for it is the
  // one before the end of the list.
  const nth = Math.max(0, ledger.shown.length - 1);
  const note = noteFor(nth);
  const canOptOut = offersOptOut(ledger);

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const y = e.touches[0]?.clientY;
    if (y == null) return;
    swipe.current = beginToastSwipe(y, performance.now());
    moved.current = false;
    setDragging(true);
    setGrabbed(true);
    setPull(0);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = swipe.current;
    const y = e.touches[0]?.clientY;
    if (!s || y == null) return;
    const next = moveToastSwipe(s, y, performance.now());
    swipe.current = next;
    moved.current = next.moved;
    setPull(next.pull);
  };
  /** Both ends land here — on a banner this close to the top edge a
   *  `touchcancel` is the normal end of a swipe, not an error path. */
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = swipe.current;
    swipe.current = null;
    setDragging(false);
    if (!s) return;
    const y = e.changedTouches[0]?.clientY;
    const final = y == null ? s : moveToastSwipe(s, y, performance.now());
    moved.current = final.moved;
    if (endToastSwipe(final) === "dismiss") hide();
    else setPull(0);
  };

  const read = () => {
    if (moved.current) return; // that was a swipe, not a tap
    recordRead(Date.now());
    hide();
  };

  const style: CSSProperties = {
    transform: dismissing
      ? "translateX(-50%) translateY(-140%)"
      : pull
        ? `translateX(-50%) translateY(${-pull}px)`
        : undefined,
    opacity: dismissing ? 0 : pull ? Math.max(0.4, 1 - pull / 140) : undefined,
    transition: dragging ? "none" : "transform 240ms ease, opacity 240ms ease",
    touchAction: "none",
    animation: grabbed ? "none" : undefined,
  };

  return (
    <div
      className="diag-toast support-note"
      style={style}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <span className="diag-toast-grab" aria-hidden="true" />
      <div className="diag-toast-row">
        {/* A real link, so Capacitor hands it to the system browser: the payment
            page must open outside the app, never in a web view inside it. */}
        <a
          className="diag-toast-open support-note-open"
          href={SUPPORT_URL}
          target="_blank"
          rel="noreferrer"
          onClick={read}
        >
          <span className="diag-toast-icon" aria-hidden="true">
            🐙
          </span>
          <span className="diag-toast-text">
            <strong>{note.title}</strong>
            <span>{note.body}</span>
            <span className="support-note-cta">How Tentacle is funded →</span>
          </span>
        </a>
        <button className="diag-toast-x" aria-label="Hide" onClick={hide}>
          ×
        </button>
      </div>
      {canOptOut && (
        <button
          className="support-note-off"
          onClick={() => {
            turnOff();
            hide();
          }}
        >
          Don&apos;t show this again
        </button>
      )}
    </div>
  );
}

/** Exported for the dev harness / tests: the ledger as it stands right now. */
export const peekSupportLedger = loadLedger;
