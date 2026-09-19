/**
 * "Is the server refusing this account's library writes until consent lands?"
 *
 * The library's writes (shelf, marks, scans, imports) are gated on the server like
 * the student model is: an under-13 needs a parent's consent or a school's before
 * anything of theirs is stored. Every push helper treats a refused write as a soft
 * failure — return false, try again on the next change — which is the right thing
 * for "offline" and the wrong thing for "not allowed yet": the player would watch
 * their library never back up and be told nothing.
 *
 * So the helpers report what the server said here, and the Library shows one line.
 * The signal is the `X-Consent-Required` header the server puts on that 403 and on
 * nothing else; a plain 403 (a revoked token, say) is not a hold. Keyed on the
 * server's own answer rather than on the profile's `consent_status`, because the
 * profile can't tell a school-consented child (whose library syncs) from one still
 * waiting (whose doesn't) — the server can, and it says so on every push.
 */
import { useSyncExternalStore } from "react";
import type { ConsentRequirement } from "../api/community.ts";
import { accountScope } from "../state/accountScope.ts";

let hold: ConsentRequirement | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

// The hold is one account's answer, so it goes when the account does. Without this it
// outlived the sign-out: on a shared iPad the signed-out screen, and then whoever signed
// in next, kept reading the previous child's "until a parent approves" line until one of
// their own writes happened to succeed — indefinitely offline, or if that write failed.
// A switch clears it, and the new account's first push says where it stands.
accountScope.register({
  reload: () => resetLibraryHold(),
  absorbAnon: () => {},
});

/**
 * The consent the server says it is waiting on, read off one refused write — the
 * `X-Consent-Required` header on a 403, and nothing else. Null for every other answer,
 * including a bare 403. Exported so a write that wants to report the refusal as what it
 * is (the reader's deliberate scan send) reads the header the one way this module does.
 */
export function consentRequirementOf(res: Response): ConsentRequirement | null {
  if (res.status !== 403) return null;
  const h = res.headers.get("X-Consent-Required");
  return h === "age_unknown" || h === "parental_consent_required" ? h : null;
}

/**
 * Record what a library write came back with. Call on every response to a library
 * write, successful or not: a success clears the hold (consent has landed), a
 * consent refusal sets it, and anything else leaves it alone — an offline failure
 * after a hold does not mean the hold is over.
 */
export function noteLibraryPush(res: Response): void {
  let next: ConsentRequirement | null | undefined;
  if (res.ok) next = null;
  else next = consentRequirementOf(res) ?? undefined;
  if (next === undefined || next === hold) return;
  hold = next;
  emit();
}

/** What the server is waiting on before it will store this library, if anything. */
export function libraryHold(): ConsentRequirement | null {
  return hold;
}

/** Forget the hold: the account changed (above), or a test is starting over. */
export function resetLibraryHold(): void {
  if (hold === null) return;
  hold = null;
  emit();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useLibraryHold(): ConsentRequirement | null {
  return useSyncExternalStore(subscribe, libraryHold, libraryHold);
}

/**
 * The sentence the Library shows for each hold. Fixed English strings on purpose:
 * the DOM translator matches exact source text, so these have dictionary entries in
 * every locale — an interpolated variant here would ship in English.
 *
 * The age line names no place to go, on purpose: Settings has no birth-year control, and
 * the only way an account answers the gate is the prompt itself. The Library puts a button
 * that raises that prompt right beside this sentence (LibraryHome), so the sentence must
 * never send the player somewhere else to look for one.
 */
export function libraryHoldCopy(h: ConsentRequirement): string {
  return h === "age_unknown"
    ? "Tell us your birth year to back up your library."
    : "Your library stays on this device until a parent approves your account.";
}
