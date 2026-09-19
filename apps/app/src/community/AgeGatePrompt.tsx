/**
 * The birth-year prompt for an account that was never asked.
 *
 * Every account created before the age gate became mandatory sits on
 * `consent_status='none'`, which the server fails closed — posting, following,
 * studios, lesson uploads and student-model ingest all 403 with
 * `X-Consent-Required: age_unknown`. Those accounts hold a valid session, so they
 * never re-run the sign-in flow that would ask them (Welcome.tsx handles the 400
 * on a *new* provider sign-up; this handles the 403 on an *existing* one).
 *
 * Mounted once at the app root. It registers itself as the API client's age-gate
 * handler, so it appears on whatever screen provoked the block and the request
 * that provoked it is replayed the moment the answer lands — nothing else in the
 * app has to know the gate exists.
 *
 * Answering under-13 stores `pending`: the account needs a parent's consent, which
 * Settings → Account collects (a parent's email, a code sent there — see
 * ParentConsentPanel), so we say where to go rather than retrying into another 403.
 */
import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { community, setAgeGateHandler } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { LegalLinks } from "../ui/legalLinks.tsx";
import { useAgeGate } from "./ageGate.ts";
import { BirthMonthSelect } from "./BirthMonthSelect.tsx";
import type { BirthMonth } from "./birthMonth.ts";

export function AgeGatePrompt() {
  const token = useCommunityAuth((s) => s.token);
  const open = useAgeGate((s) => s.open);
  const pending = useAgeGate((s) => s.pending);
  const ask = useAgeGate((s) => s.ask);
  const close = useAgeGate((s) => s.close);

  const [birthYear, setBirthYear] = useState("");
  // Asked alongside the year: on its own the year counts a 12-year-old as 13
  // from the first of January (see birthMonth.ts).
  const [birthMonth, setBirthMonth] = useState<BirthMonth | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hand the API client a way to ask. Registered only while signed in — a 403 on
  // a signed-out request isn't an account we could gate anyway.
  useEffect(() => {
    if (token == null) return;
    setAgeGateHandler(ask);
    return () => setAgeGateHandler(null);
  }, [token, ask]);

  const yearNow = new Date().getFullYear();
  const yearOk = /^\d{4}$/.test(birthYear) && +birthYear >= 1900 && +birthYear <= yearNow;
  const dateOk = yearOk && birthMonth !== null;

  if (!open || token == null) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dateOk || !acceptedTerms || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await community.resolveAgeGate(
        token,
        Number(birthYear),
        acceptedTerms,
        birthMonth,
      );
      // 'granted' replays the blocked request; 'pending' (under-13) would only
      // 403 again, so it stops here with an explanation instead.
      close(res.consent_status === "granted" ? "granted" : "pending");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return createPortal(
    <div style={scrim} role="dialog" aria-modal="true" aria-label="Confirm your age">
      <div style={card}>
        {pending ? (
          <>
            <strong style={{ fontSize: "1.15rem" }}>A parent needs to approve this account</strong>
            <p className="hint" style={{ margin: "8px 0 0" }}>
              Because you're under 13, a parent or guardian has to approve the account
              before you can post, comment, follow or upload a recording. Everything you
              practise on this device keeps working in the meantime.
            </p>
            <p className="hint" style={{ margin: "8px 0 0" }}>
              Add a parent's email in Settings → Account and we'll send them a code to give
              their OK.
            </p>
            <button
              className="primary"
              style={{ marginTop: 20, width: "100%" }}
              onClick={() => close("dismissed")}
            >
              Got it
            </button>
          </>
        ) : (
          <>
            <strong style={{ fontSize: "1.15rem" }}>One thing we never asked</strong>
            <p className="hint" style={{ margin: "8px 0 0" }}>
              Your account was made before we started asking, and we need it before we
              can save anything else to it.
            </p>
            <form className="auth-form" onSubmit={submit} style={{ marginTop: 14 }}>
              {error && <p className="form-error">{error}</p>}
              <label>
                Birth year <span className="hint-inline">(required)</span>
                <input
                  type="number"
                  name="birth-year"
                  inputMode="numeric"
                  value={birthYear}
                  onChange={(e) => setBirthYear(e.target.value)}
                  placeholder="e.g. 2010"
                  min={1900}
                  max={yearNow}
                  autoFocus
                />
              </label>
              <BirthMonthSelect value={birthMonth} onChange={setBirthMonth} disabled={busy} />
              <label
                className="hint"
                style={{ display: "flex", alignItems: "flex-start", gap: 8, lineHeight: 1.35 }}
              >
                <input
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  style={{ marginTop: 3, flex: "0 0 auto" }}
                />
                <span>
                  I agree to the Terms of Use and Privacy Policy, and to post nothing
                  objectionable or abusive.
                </span>
              </label>
              <LegalLinks />
              <button
                type="submit"
                className="primary"
                style={{ width: "100%" }}
                disabled={busy || !dateOk || !acceptedTerms}
              >
                {busy ? "One moment…" : "Continue"}
              </button>
              <button
                type="button"
                className="text-btn"
                style={{ alignSelf: "center" }}
                onClick={() => close("dismissed")}
                disabled={busy}
              >
                Not now
              </button>
            </form>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

const scrim: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "rgba(0,0,0,.55)",
  display: "grid",
  placeItems: "center",
  padding: 16,
};
// --surface is defined nowhere, so this card used to paint its #1c1c22 fallback in
// BOTH themes while --text followed the theme — near-black #241b12 ink on a dark
// charcoal card in light mode, a contrast ratio of 1.00:1. The real tokens are
// --md-*, and every skin redefines those in both themes; no hex fallback, so a
// future typo shows up as an unstyled card instead of hiding until light mode.
const card: CSSProperties = {
  width: "min(420px, 100%)",
  maxHeight: "90vh",
  overflowY: "auto",
  background: "var(--md-surface-container-high)",
  color: "var(--md-on-surface)",
  borderRadius: 18,
  padding: 20,
  boxShadow: "0 12px 40px rgba(0,0,0,.4)",
};
