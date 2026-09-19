/**
 * "Waiting for a parent's OK" — the Settings panel a pending under-13 sees.
 *
 * This is the screen the sign-up copy points at, and it has to do what that copy
 * promises: show where the parent's code went, take the code, and offer to send
 * another. A pending account that never gave a parent's address (a provider
 * sign-up, or one from before the parent path existed) is asked for one here
 * first — the same server route sends the code either way. On the right code the
 * profile is re-read so consent_status flips everywhere the app reads it.
 *
 * Lives in community/ beside the sign-up half (parentConsent.ts) so the two agree
 * about the state machine; Settings only mounts it.
 */
import { useState, type FormEvent } from "react";
import { community, type Profile } from "../api/community.ts";
import { useTf } from "../i18n.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { FormError } from "../ui/FormError.tsx";
import {
  codeReady,
  consentPanelState,
  looksLikeEmail,
  parentCodeSend,
  type ParentCodeSend,
} from "./parentConsent.ts";

export function ParentConsentPanel({ token, user }: { token: string; user: Profile }) {
  const setUser = useCommunityAuth((s) => s.setUser);
  const tf = useTf();
  const state = consentPanelState(user);
  const [code, setCode] = useState("");
  const [parentEmail, setParentEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The masked address the LAST send went to — the profile's until a resend or
  // a first request answers with one, so the panel never says "we emailed …"
  // about an address nothing has been sent to yet.
  const [sentTo, setSentTo] = useState<string | null>(state.sentTo);

  if (!state.show) return null;

  // Which of the three sends this is decides what goes out (parentCodeSend): a
  // plain resend carries no address, so nothing typed in the collapsed "Wrong
  // email?" field can leave with it — only that form's own submit replaces.
  const send = async (kind: ParentCodeSend, e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const decision = parentCodeSend(kind, parentEmail);
    if (!decision.ok) return;
    setBusy(true);
    setError(null);
    try {
      const res = await community.requestParentConsent(token, decision.address);
      setSentTo(res.parent_email);
      if (decision.address !== undefined) setParentEmail("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !codeReady(code)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await community.submitParentConsent(token, code.trim());
      if (res.consent_status === "granted") {
        // Re-read rather than patch: consent_status is read all over the app
        // (Follow, the boards, the practice backup) and the profile is the one
        // place they all read it from.
        setUser(await community.me(token));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-form" style={{ marginTop: 14 }}>
      <strong>Waiting for a parent's OK</strong>
      {sentTo === null ? (
        <>
          <p className="hint" style={{ margin: 0 }}>
            Because you're under 13, a parent or guardian has to approve this account. Enter
            their email and we'll send them a code to give their OK.
          </p>
          <form onSubmit={(e) => void send("first", e)} className="auth-form">
            <label>
              Parent's email
              <input
                type="email"
                name="parent-email"
                value={parentEmail}
                onChange={(e) => setParentEmail(e.target.value)}
                placeholder="parent@example.com"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                inputMode="email"
                disabled={busy}
              />
            </label>
            <button
              type="submit"
              className="tonal"
              disabled={busy || !looksLikeEmail(parentEmail)}
            >
              {busy ? "Sending…" : "Send the code"}
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="hint" style={{ margin: 0 }}>
            {tf("We emailed a code to {email}. Ask your parent for it and enter it here.", {
              email: sentTo,
            })}
          </p>
          <form onSubmit={submitCode} className="auth-form">
            <label>
              Parent's code
              <input
                type="text"
                name="parent-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6 digits"
                maxLength={6}
                disabled={busy}
              />
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button type="submit" className="tonal" disabled={busy || !codeReady(code)}>
                {busy ? "Checking…" : "Confirm"}
              </button>
              <button
                type="button"
                className="text-btn"
                onClick={() => void send("resend")}
                disabled={busy}
              >
                Send a new code
              </button>
            </div>
          </form>
          {/* The address on file may be the typo the child only notices when nothing
              arrives: let them replace it without support. */}
          <details>
            <summary className="hint" style={{ margin: 0, cursor: "pointer" }}>
              Wrong email?
            </summary>
            <form onSubmit={(e) => void send("replace", e)} className="auth-form" style={{ marginTop: 8 }}>
              <label>
                Parent's email
                <input
                  type="email"
                  name="parent-email"
                  value={parentEmail}
                  onChange={(e) => setParentEmail(e.target.value)}
                  placeholder="parent@example.com"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  inputMode="email"
                  disabled={busy}
                />
              </label>
              <button
                type="submit"
                className="tonal"
                disabled={busy || !looksLikeEmail(parentEmail)}
              >
                {busy ? "Sending…" : "Send the code there instead"}
              </button>
            </form>
          </details>
        </>
      )}
      {error && <FormError>{error}</FormError>}
    </div>
  );
}
