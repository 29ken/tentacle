/**
 * The parent path for an under-13 account — the client's side of the decisions.
 *
 * A child signing up never gives their own email. The sign-up asks for a
 * username, a password and a PARENT's address; a code goes to the parent and is
 * typed into the child's Settings. Which of the two sign-ups a person gets is
 * decided here from the birth date, with the SAME rule the server applies to the
 * dates it is sent (community/_shared.py _completed_years): completed years, one
 * fewer until the birth month has passed, and the birth month itself counted as
 * not yet passed because the day is unknown. Disagreeing with the server would
 * send a child down the adult path and have the server answer 'pending' with an
 * email on file that should never have been asked for.
 */
import type { BirthMonth } from "./birthMonth.ts";

export type SignupPath = "adult" | "child";

/**
 * Completed years of age on `today`, erring young inside the birth month.
 *
 * Read on the UTC clock, not the device's, because that is the clock the server
 * reads (`_completed_years` takes `utcnow_iso()`). On the first of a month a
 * device ahead of UTC is already in the new month for its first hours while the
 * server is still in the old one — in Seoul, midnight to nine — and a child born
 * in the month that just ended locally would be "adult" here and "pending"
 * there: the client would then take the adult path, and the server would create
 * a pending row carrying the child's own email, the one thing the parent path
 * exists to prevent. Reading the same clock keeps the two verdicts identical to
 * the hour.
 */
export function completedYears(
  birthYear: number,
  birthMonth: BirthMonth | null,
  today: Date = new Date(),
): number {
  let years = today.getUTCFullYear() - birthYear;
  if (birthMonth !== null && today.getUTCMonth() + 1 <= birthMonth) years -= 1;
  return years;
}

/** "child" when the age gate would land on 'pending' — under 13 by the rule above. */
export function signupPath(
  birthYear: number,
  birthMonth: BirthMonth | null,
  today: Date = new Date(),
): SignupPath {
  return completedYears(birthYear, birthMonth, today) < 13 ? "child" : "adult";
}

/**
 * What the age screen shown after a provider sign-up does with its answer.
 *
 * That screen holds a verified Google/Firebase identity with no account yet. An
 * adult's is exchanged for one with the answers attached ("exchange"). A child's
 * is let go of: the identity is an email of the child's, and the server makes no
 * account from it — an under-13's row has no email, and the parent's address is
 * where the consent code goes — so the only way forward is the username sign-up,
 * which asks for a parent's email ("parent-path"). Decided here, before the token
 * goes out, by the rule the server would apply, so the refusal is the exception
 * (api/community.ts isChildProviderRefusal) rather than the step.
 */
export type ProviderAgeGateRoute = "exchange" | "parent-path";

export function providerAgeGateRoute(
  birthYear: number,
  birthMonth: BirthMonth | null,
  today: Date = new Date(),
): ProviderAgeGateRoute {
  return signupPath(birthYear, birthMonth, today) === "child" ? "parent-path" : "exchange";
}

/** Mirrors the server's format check (community/_shared.py _EMAIL_RE), as a UX gate. */
export function looksLikeEmail(raw: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw.trim());
}

/** What the "Returning" form's one identity field holds: an email goes through
 *  the identity provider; anything else is a username, which only a child's
 *  (server-native) account can sign in with. */
export function identifierKind(raw: string): "email" | "username" {
  return raw.includes("@") ? "email" : "username";
}

/**
 * The state of the "Waiting for a parent's OK" panel in Settings, from what the
 * profile says. `parentEmail` is the masked address the server reports, or null
 * for a pending account that never gave one (a provider sign-up).
 */
export interface ConsentPanelState {
  /** Whether the panel shows at all — only a pending account has anything to do. */
  show: boolean;
  /** Whether the panel has to ask for a parent's address before it can send a code. */
  needsAddress: boolean;
  /** The masked address the code went to, for "We emailed a code to …". */
  sentTo: string | null;
}

export function consentPanelState(profile: {
  consent_status?: "granted" | "pending" | "none";
  parent_email?: string | null;
}): ConsentPanelState {
  if (profile.consent_status !== "pending") {
    return { show: false, needsAddress: false, sentTo: null };
  }
  const sentTo = profile.parent_email || null;
  return { show: true, needsAddress: sentTo === null, sentTo };
}

/**
 * The three ways the panel sends the parent's code, and what each carries.
 *
 * "first" — no address on file; the typed one goes out, if it looks like one.
 * "resend" — "Send a new code": the address ON FILE, always. The button sits
 *   next to the collapsed "Wrong email?" field, and whatever is typed there —
 *   half an address, or a whole one not yet submitted — is not a decision to
 *   replace; only that form's own button is.
 * "replace" — that form's button: the typed address goes out, if it looks like one.
 *
 * `address: undefined` is the API's "the one on file"; `ok: false` means this
 * send must not go out at all.
 */
export type ParentCodeSend = "first" | "resend" | "replace";

export function parentCodeSend(
  kind: ParentCodeSend,
  typed: string,
): { ok: true; address: string | undefined } | { ok: false } {
  if (kind === "resend") return { ok: true, address: undefined };
  const address = typed.trim();
  return looksLikeEmail(address) ? { ok: true, address } : { ok: false };
}

/** Whether the code field holds something worth sending: the server's codes are
 *  six digits, and a partial entry should not burn one of the capped guesses. */
export function codeReady(raw: string): boolean {
  return /^\d{6}$/.test(raw.trim());
}
