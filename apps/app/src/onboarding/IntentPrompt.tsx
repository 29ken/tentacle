/**
 * "What are you working toward?" — the single intent question, asked once.
 *
 * WHERE IT IS ASKED, and why not in onboarding: the sign-up flow is already
 * welcome → profile (3 steps) → sound check (3 steps) → skill check (~3 min) →
 * sheet prefs, and every extra up-front step is paid for by everyone, including
 * the students who quit before they ever play a note. So this rides the existing
 * nudge slot above a practice screen and only appears once the student has
 * actually recorded a graded run — the moment a date starts paying off (that's
 * when there's a plan to phase and a countdown worth showing), and the moment
 * they can see what they'd get for answering.
 *
 * It is a nudge, not a gate: "Not now" hides it for the session, "Skip" settles
 * it for good, and it never renders signed out — events live behind the student
 * model, and the app is deliberately fully usable signed out with local-first
 * grading. Nothing here blocks practice.
 *
 * Functional UI only (policy): the layout reuses the shared `sc-banner` + intro
 * panel pattern (see DiagnosticBanner); styling is deferred.
 */
import { useState, type CSSProperties } from "react";
import { createStudentEvent } from "../api/student.ts";
import { canStore } from "../state/canStore.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useDiagnostic, shouldShowDiagnostic } from "../state/useDiagnostic.ts";
import { useHistory } from "../state/useHistory.ts";
import { mondayIndex, todayISO } from "../student/eventDates.ts";
import { shouldAskIntent, validateIntent, WEEKDAY_LABELS, type IntentKind } from "./intent.ts";

/** Same recipe as Sound Check's / the tour's seen flag. Device-local on purpose:
 *  it only suppresses the ASK — the answer itself lives on the account. */
const ASKED_KEY = "tentacle.intent.asked.v1";

export function isIntentAsked(): boolean {
  if (!canStore()) return true; // can't persist → don't risk asking every launch
  try {
    return localStorage.getItem(ASKED_KEY) === "1";
  } catch {
    return true;
  }
}

export function markIntentAsked(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(ASKED_KEY, "1");
  } catch {
    /* storage full / denied — worst case we ask again next launch */
  }
}

const veil: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.45)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  zIndex: 60,
};
const card: CSSProperties = { maxWidth: 460, width: "100%", maxHeight: "80vh", overflowY: "auto" };

export function IntentPrompt() {
  const signedIn = useCommunityAuth((s) => !!s.user);
  const runs = useHistory((s) => s.runs);
  const diagInfo = useDiagnostic((s) => s.info);
  const diagDismissed = useDiagnostic((s) => s.dismissed);
  const diagLoaded = useDiagnostic((s) => s.loaded);

  const [asked, setAsked] = useState(() => isIntentAsked());
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<IntentKind>("commitment");
  const [title, setTitle] = useState("Lesson");
  const [date, setDate] = useState(() => todayISO());
  // Monday-first, like the stored event — NOT getDay(), which would offer
  // "Sunday" and store Monday.
  const [weekday, setWeekday] = useState(() => mondayIndex(new Date()));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const visible = shouldAskIntent({
    signedIn,
    gradedRuns: runs.length,
    askedBefore: asked,
    dismissed,
    // Until the skill-check status is back, assume it may claim the slot —
    // otherwise this banner flashes for a frame and then vanishes under it.
    otherNudgeVisible:
      !diagLoaded || shouldShowDiagnostic({ info: diagInfo, dismissed: diagDismissed }),
  });
  if (!visible) return null;

  const settle = () => {
    markIntentAsked();
    setAsked(true);
    setOpen(false);
  };

  const save = async () => {
    const check = validateIntent({ kind, title, date, weekday }, new Date());
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    setError("");
    setSaving(true);
    const saved = await createStudentEvent(check.event);
    setSaving(false);
    if (!saved) {
      // Never lose the answer to a bad connection — leave the sheet open so
      // Save can be retried, rather than silently pretending it landed.
      setError("Couldn't save that just now — check your connection and try again.");
      return;
    }
    settle();
  };

  // Switching shape swaps in the sensible default title for it, unless the
  // student has already typed something of their own.
  const pickKind = (k: IntentKind) => {
    setKind(k);
    setError("");
    if (title === "" || title === "Lesson") setTitle(k === "commitment" ? "Lesson" : "");
  };

  return (
    <>
      <div className="sc-banner">
        <div className="settings-row-text">
          <span className="settings-row-title">What are you working toward?</span>
          <span className="settings-row-sub">
            One question: a date you&apos;re preparing for, or the day of your weekly lesson.
            We&apos;ll shape your practice plan around it and count down to it.
          </span>
        </div>
        <div className="row" style={{ gap: 8, flex: "none" }}>
          <button className="text-btn" onClick={() => setDismissed(true)}>
            Not now
          </button>
          <button className="primary" onClick={() => setOpen(true)}>
            Tell us
          </button>
        </div>
      </div>

      {open && (
        <div style={veil} onClick={() => setOpen(false)}>
          <div className="panel" style={card} onClick={(e) => e.stopPropagation()}>
            <h2>What are you working toward?</h2>
            <p className="hint">
              This is the one thing the app can&apos;t hear for itself. Your practice plan
              builds, polishes and then tapers as the date gets close — and reminders stay
              quiet on lesson nights.
            </p>

            <div className="row" style={{ gap: 8, margin: "12px 0" }}>
              <button
                className={kind === "commitment" ? "primary" : "tonal"}
                onClick={() => pickKind("commitment")}
              >
                Weekly lesson
              </button>
              <button
                className={kind === "milestone" ? "primary" : "tonal"}
                onClick={() => pickKind("milestone")}
              >
                A date I&apos;m preparing for
              </button>
            </div>

            <label className="settings-row-title" htmlFor="intent-title">
              {kind === "commitment" ? "Call it" : "What is it?"}
            </label>
            <input
              id="intent-title"
              value={title}
              placeholder={kind === "commitment" ? "Lesson" : "Spring recital"}
              onChange={(e) => setTitle(e.target.value)}
              style={{ width: "100%", margin: "6px 0 12px" }}
            />

            {kind === "commitment" ? (
              <>
                <label className="settings-row-title" htmlFor="intent-weekday">
                  Which day?
                </label>
                <select
                  id="intent-weekday"
                  value={weekday}
                  onChange={(e) => setWeekday(Number(e.target.value))}
                  style={{ width: "100%", margin: "6px 0 0" }}
                >
                  {WEEKDAY_LABELS.map((label, i) => (
                    <option key={label} value={i}>
                      {label}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="settings-row-title" htmlFor="intent-date">
                  When?
                </label>
                <input
                  id="intent-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  style={{ width: "100%", margin: "6px 0 0" }}
                />
              </>
            )}

            {error && (
              <p className="hint" role="alert" style={{ color: "var(--md-sys-color-error, #f2a)" }}>
                {error}
              </p>
            )}

            <div className="row" style={{ gap: 8, marginTop: 16 }}>
              <button className="text-btn" onClick={settle} disabled={saving}>
                Skip
              </button>
              <button className="primary" onClick={() => void save()} disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
