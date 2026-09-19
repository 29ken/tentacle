/**
 * Welcome — the very first screen a first-time player sees, before the boot
 * veil's home even gets a tour. It does the one thing every app makes you do up
 * front: set up an account. So it owns that, out loud — the whole screen is
 * deliberately meta about the ritual rather than pretending it's delightful: it
 * narrates its own boot in a little terminal, parodies the fine print, and
 * stamps the form "1 of 1".
 *
 * Mechanically it's a thin shell over the real community auth that already
 * exists: community.register / community.login persisted through
 * useCommunityAuth (the same session the Community section reads). Skipping is a
 * first-class choice — practice grading is fully local, so an account only buys
 * streaks-that-follow-you and sharing. Either way we set a "seen" flag (same
 * recipe as the tour's and Sound Check's) so this screen shows exactly once, and
 * the guided tour starts the moment it closes.
 *
 * Motion: entrance is CSS (staggered --i delays); the terminal line is a JS
 * typewriter. Everything degrades to static under prefers-reduced-motion.
 *
 * Full-screen and portaled to <body> for the same reason Tour is: the home
 * screen animates with transforms and a transformed ancestor would hijack a
 * fixed child.
 */
import { track } from "../analytics/track.ts";
import { useTf } from "../i18n.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  community,
  isChildProviderRefusal,
  needsAgeGate,
  type AuthResponse,
  type Profile,
} from "../api/community.ts";
import { BirthMonthSelect } from "../community/BirthMonthSelect.tsx";
import type { BirthMonth } from "../community/birthMonth.ts";
import {
  identifierKind,
  looksLikeEmail,
  providerAgeGateRoute,
  signupPath,
} from "../community/parentConsent.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { isGoogleSignInAvailable, signInWithGoogle } from "../state/googleSignIn.ts";
import {
  isFirebaseAuthEnabled,
  firebaseDiscardIdentity,
  firebaseSignUp,
  firebaseSignIn,
  firebaseVerifiedIdToken,
  firebaseResendVerification,
  firebaseSendPasswordReset,
  firebaseSignInWithGoogleIdToken,
} from "../state/firebaseAuth.ts";
import { ProfileSetup } from "./ProfileSetup.tsx";
import { LegalLinks } from "../ui/legalLinks.tsx";
import { Logo } from "../ui/Logo.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { canStore } from "../state/canStore.ts";
import { FormError } from "../ui/FormError.tsx";
import { useModalDialog } from "../ui/useFocusTrap.ts";

/* --- Seen flag (guarded localStorage, mirrors the tour's seen flag) --- */

const SEEN_KEY = "tentacle.welcome.v1";

/** Build-time switch: with a Firebase project configured (see FIREBASE_AUTH.md),
 *  sign-up/sign-in run through Firebase Auth — link-click email verification and
 *  password reset handled for us — and the app exchanges the Firebase token for
 *  its normal session. Without one, the classic community register/login flow
 *  below keeps working unchanged. */
const FIREBASE = isFirebaseAuthEnabled();

/** New-password minimum, mirroring the server's default gate
 *  (community/password_policy.py MIN_PASSWORD_LENGTH). Here it's only a UX nudge:
 *  the server is the authority and also runs the breach/common-password blocklist.
 *  Login is NOT gated, so a returning user with a pre-policy short password can
 *  still sign in. Keep it EQUAL to the server's: it read 8 while the server took
 *  10, so the form accepted a password, submitted it, and the server bounced it. */
const MIN_PASSWORD_LENGTH = 10;

export function isWelcomeSeen(): boolean {
  if (!canStore()) return true; // can't persist → don't trap them here every launch
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markWelcomeSeen(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore */
  }
}

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The lines that type themselves out, on a loop.
 *
 * They used to narrate the screen's own existence ("pretending paperwork is
 * delightful…"), which is a joke that needs an adult reader who already knows
 * what a sign-up form is. The youngest players here are around eleven, so these
 * say something plain and true about what the app is for instead.
 */
const TERMINAL_LINES = [
  "tuning up…",
  "listening for your first note…",
  "counting you in…",
  "getting the ear ready…",
];

/** A drifting backdrop of musical glyphs — count, glyph, and per-item offsets
 *  are fixed here so the layout is deterministic (CSS does the floating). */
const NOTES = ["♪", "♫", "♩", "♬", "𝄞", "♪", "♫", "♩"];

// "agegate": a verified identity with no account yet that hasn't answered the age
// screen. The server refuses to create the account without it — a child used to be
// able to skip the whole COPPA gate by tapping the provider button — so we ask,
// then retry the same ID token. Reached from continueWithGoogle and from both
// Firebase email paths, which land on a form with no birth-year field of its own.
type Phase = "hello" | "account" | "verify" | "setup" | "agegate";

/** A freshly find-or-created account (e.g. first Google sign-in) — nothing has
 *  been filled in or done yet — so it gets the profile-setup walkthrough too. A
 *  returning account with any history skips it. (Explicit username/password
 *  *registration* always onboards, regardless of this.) */
function looksNewAccount(p: Profile): boolean {
  return (
    !p.instrument &&
    !p.bio &&
    !p.avatar &&
    p.posts === 0 &&
    p.followers === 0 &&
    p.following === 0
  );
}

/** The Google "G" mark, for the Continue-with-Google button. */
function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"
      />
    </svg>
  );
}

/** Splits a word into per-letter spans that rise in with a stagger. */
function Letters({ text, from = 0 }: { text: string; from?: number }) {
  return (
    <>
      {[...text].map((ch, i) => (
        <span key={i} className="wl" style={{ ["--i" as string]: from + i }}>
          {ch}
        </span>
      ))}
    </>
  );
}

export function Welcome({ onClose }: { onClose: (context?: "setup") => void }) {
  const tf = useTf();
  const reduce = useRef(prefersReducedMotion()).current;
  // This covers the whole app on first run, so the keyboard has to come with it:
  // focus opens inside, Tab stays inside (the screen behind is still tabbable
  // otherwise, with its focus ring invisible under an opaque layer), and the
  // control that opened it gets the ring back when it closes.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(layerRef);

  const [phase, setPhase] = useState<Phase>("hello");
  const [mode, setMode] = useState<"join" | "login">("join");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [birthYear, setBirthYear] = useState("");
  // Asked with the year on both age screens: on its own the year counts a
  // 12-year-old as 13 from the first of January (community/birthMonth.ts).
  const [birthMonth, setBirthMonth] = useState<BirthMonth | null>(null);
  // An under-13's PARENT's address. The child's own email is never asked for on
  // that path: the birth date is collected first (step 0) so the identity step
  // knows which of the two addresses to ask for.
  const [parentEmail, setParentEmail] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  // A verified provider (Google/Firebase) ID token whose account couldn't be created
  // because the age gate is unanswered. Held across the "agegate" phase so the same
  // token can be re-exchanged with the answers — no second trip through Google.
  const [pendingProviderToken, setPendingProviderToken] = useState<string | null>(null);
  // The birth date (as `year-month`) the SERVER refused a provider sign-up over,
  // as an under-13's. The client reads the same date by the same rule, so the two
  // only differ when a clock is wrong; when they do, the server's verdict is the
  // one that will be applied to the next request too, so it wins for as long as
  // that date stands — a changed date is judged afresh.
  const [refusedAsChild, setRefusedAsChild] = useState<string | null>(null);
  // Whether "Continue with Google" can complete on this build and platform: a native
  // shell with the client ids this platform's side of the plugin reads. Offered
  // otherwise, the button was a tap that always failed — on the web with the plugin's
  // "not implemented" exception, on a build missing an id with a set-up message meant
  // for whoever configures the app, not the player holding it. Nothing is offered
  // until the answer is in (a tick after mount), so a build that cannot run the flow
  // never shows the button at all.
  const [googleAvailable, setGoogleAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    void isGoogleSignInAvailable().then((ok) => {
      if (live) setGoogleAvailable(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  // Student vs teacher, chosen on the first sign-up step. Teachers can create
  // classes; students can only join one by code. null until they pick.
  const [role, setRole] = useState<"student" | "teacher" | null>(null);
  // Sign-up is a small wizard (0 → 1 → 2); login stays a single screen and ignores this.
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pending sign-up awaiting its emailed code (phase "verify"). `devCode` is
  // only set against a dev server with no mailer, to make the flow testable.
  const [pending, setPending] = useState<{ username: string; email: string; devCode?: string } | null>(
    null,
  );
  const [code, setCode] = useState("");
  const [resendMsg, setResendMsg] = useState<string | null>(null);
  // The just-created session, handed to the profile-setup walkthrough (phase
  // "setup") so its edits go out under the new account's token.
  const [setupSession, setSetupSession] = useState<{ token: string; user: Profile } | null>(null);
  const signIn = useCommunityAuth((s) => s.signIn);
  const setUser = useCommunityAuth((s) => s.setUser);
  const yearNow = new Date().getFullYear();
  const birthYearOk = /^\d{4}$/.test(birthYear) && +birthYear >= 1900 && +birthYear <= yearNow;
  const birthDateOk = birthYearOk && birthMonth !== null;
  // Which sign-up this is, by the SAME rule the server applies to the date it is
  // sent (community/parentConsent.ts) — or by the server's own word on this exact
  // date, if it has given one. Decided at step 0 so step 1 asks a child for a
  // parent's address and nobody for an email that will not be used.
  const dateKey = `${birthYear}-${birthMonth ?? ""}`;
  const childSignup =
    birthDateOk &&
    (refusedAsChild === dateKey || signupPath(Number(birthYear), birthMonth) === "child");
  // Mirror the server's format check (community/api.py _EMAIL_RE) as a UX gate only.
  const emailOk = looksLikeEmail(email);
  const parentEmailOk = looksLikeEmail(parentEmail);
  // Sign-up wizard: last step index and per-step "can advance / can submit" gate.
  // Birth date first, then identity: the date decides whose address step 1 asks for.
  const LAST_JOIN_STEP = 2;
  const passwordOk = password.length >= MIN_PASSWORD_LENGTH;
  const confirmOk = confirm === password;
  const stepValid = (s: number): boolean =>
    s === 0
      ? role !== null && birthDateOk
      : s === 1
        ? !!username.trim() && (childSignup ? parentEmailOk : emailOk)
        : passwordOk && confirmOk && acceptedTerms;

  // The typewriter: type a line, hold, delete, advance — forever. One timer
  // chain, fully torn down on unmount. Reduced motion shows the first line flat.
  const [typed, setTyped] = useState(reduce ? TERMINAL_LINES[0] : "");
  useEffect(() => {
    if (reduce) return;
    let line = 0;
    let ch = 0;
    let deleting = false;
    let timer: number;
    const tick = () => {
      const full = TERMINAL_LINES[line];
      if (!deleting) {
        ch += 1;
        setTyped(full.slice(0, ch));
        if (ch >= full.length) {
          deleting = true;
          timer = window.setTimeout(tick, 1500);
          return;
        }
        timer = window.setTimeout(tick, 42);
      } else {
        ch -= 1;
        setTyped(full.slice(0, Math.max(0, ch)));
        if (ch <= 0) {
          deleting = false;
          line = (line + 1) % TERMINAL_LINES.length;
          timer = window.setTimeout(tick, 280);
          return;
        }
        timer = window.setTimeout(tick, 22);
      }
    };
    timer = window.setTimeout(tick, 450);
    return () => window.clearTimeout(timer);
  }, [reduce]);

  // Done either way: account created/signed-in, or skipped. Flag it seen once
  // so the tour can take the stage.
  const finish = () => {
    markWelcomeSeen();
    onClose();
  };

  // A brand-new account doesn't go straight home: mark the welcome seen (the
  // account exists now) and hand off to the social-media-style profile-setup
  // walkthrough, which lets them in when it's done or skipped.
  const startSetup = (token: string, user: Profile) => {
    markWelcomeSeen();
    setSetupSession({ token, user });
    setPhase("setup");
  };

  // Setup finished or skipped: refresh the cached profile with whatever stuck,
  // then close so the home tour can begin.
  const finishSetup = (updated?: Profile) => {
    if (updated) setUser(updated);
    // A brand-new account just walked through the whole welcome+setup flow, so it
    // skips the "welcome back" greeting (which is for returning sign-ins).
    onClose("setup");
  };

  // The sign-up form's answers, for the Firebase token exchange that creates the
  // account (all optional there — an empty field just falls back server-side).
  const joinDetails = () => ({
    username: username.trim().toLowerCase() || undefined,
    displayName: displayName.trim() || undefined,
    birthYear: birthYearOk ? Number(birthYear) : undefined,
    birthMonth: birthMonth ?? undefined,
    acceptedTerms,
    role: role ?? undefined,
  });

  // Switch New-here / Returning: reset the wizard to its first step.
  const switchMode = (m: "join" | "login") => {
    setMode(m);
    setStep(0);
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Sign-up wizard: intermediate steps just advance (also handles Enter).
    if (mode === "join" && step < LAST_JOIN_STEP) {
      if (stepValid(step)) {
        setStep(step + 1);
        setError(null);
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "join") {
        if (childSignup && birthMonth !== null) {
          // An under-13 is a server-native account whatever the build's identity
          // provider: a username, a password and a PARENT's email, never their
          // own (Firebase allows one account per address, and the parent's is
          // shared by their own account and every child of theirs). The session
          // comes back at once — there is no email of theirs to confirm — and
          // the account waits, pending, for the code the parent was emailed to
          // be entered in Settings.
          const r = await community.registerChild(
            username.trim(),
            password,
            displayName.trim() || undefined,
            Number(birthYear),
            birthMonth,
            acceptedTerms,
            parentEmail.trim(),
            role ?? "student",
          );
          signIn(r.token, r.user);
          track("signup", { method: "password" });
          startSetup(r.token, r.user);
          return;
        }
        if (FIREBASE) {
          // Firebase owns the credentials and emails a verification LINK. An
          // already-registered email resumes (firebaseSignUp signs in with the
          // same password), so a half-finished sign-up simply continues.
          const res = await firebaseSignUp(email.trim(), password);
          if (res.emailVerified) {
            // Verified on an earlier attempt (e.g. retrying after "that username
            // is taken") — no need to wait on email again; exchange and go.
            const r = await community.loginWithFirebase(res.idToken, joinDetails());
            signIn(r.token, r.user);
            track("signup", { method: "password" });
            startSetup(r.token, r.user);
            return;
          }
          setPending({ username: username.trim().toLowerCase(), email: email.trim() });
          setCode("");
          setResendMsg(null);
          setPhase("verify");
          setBusy(false);
          return;
        }
        const res = await community.register(
          username.trim(),
          email.trim(),
          password,
          displayName.trim() || undefined,
          Number(birthYear),
          acceptedTerms,
          role ?? "student",
          birthMonth ?? undefined,
        );
        // A code was emailed; the account isn't usable (no session) until it's
        // entered — collect it before letting them in.
        setPending({
          username: username.trim().toLowerCase(),
          email: res.email,
          devCode: res.dev_code,
        });
        setCode("");
        setResendMsg(null);
        setPhase("verify");
        setBusy(false);
      } else {
        // On a Firebase build the one identity field is an email — except for an
        // under-13's account, which has none and signs in by username against the
        // server itself (the one password sign-in Firebase leaves open).
        if (FIREBASE && identifierKind(email) === "email") {
          const res = await firebaseSignIn(email.trim(), password);
          if (!res.emailVerified) {
            // Signed in but never confirmed the address — back to the link step
            // (the server refuses the exchange until it's verified).
            setPending({ username: "", email: email.trim() });
            setResendMsg(null);
            setPhase("verify");
            setBusy(false);
            return;
          }
          try {
            const r = await community.loginWithFirebase(res.idToken);
            signIn(r.token, r.user);
            track("signin", { method: "password" });
            finish();
          } catch (err) {
            if (!needsAgeGate(err)) throw err;
            // Verified with Firebase, but there is no account yet — someone who
            // tapped the emailed link and never came back. The server refuses to
            // CREATE one without the gate, and this form has no birth-year field,
            // so ask on the gate screen instead of dropping a raw 400 into it.
            // Same shape as continueWithGoogle; submitAgeGate re-exchanges the
            // held token, whichever provider minted it.
            setPendingProviderToken(res.idToken);
            setPhase("agegate");
            setBusy(false);
          }
          return;
        }
        const res = await community.login((FIREBASE ? email : username).trim(), password);
        signIn(res.token, res.user);
        track("signin", { method: "password" });
        finish();
      }
    } catch (err) {
      // The wizard only reaches a provider sign-up with an adult's date, so this
      // refusal means the server read the same date as a child's: take its word.
      if (isChildProviderRefusal(err)) {
        toParentPath((err as Error).message);
        return;
      }
      setError((err as Error).message);
      setBusy(false);
    }
  };

  // Enter the emailed code → the account's first real session, then straight into
  // the profile-setup walkthrough (it's a brand-new account).
  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const res = await community.verifyEmail(pending.username, code.trim());
      signIn(res.token, res.user);
      track("signup", { method: "password" });
      startSetup(res.token, res.user);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  // Firebase flow: they say they tapped the emailed link — confirm with Firebase
  // (reload + fresh token), then exchange it for the account's first session.
  const submitLinkChecked = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    try {
      const idToken = await firebaseVerifiedIdToken();
      if (!idToken) {
        setError("Not verified yet — tap the link in the email, then try again.");
        setBusy(false);
        return;
      }
      try {
        const res = await community.loginWithFirebase(idToken, joinDetails());
        signIn(res.token, res.user);
        track("signup", { method: "password" });
        startSetup(res.token, res.user);
      } catch (err) {
        if (isChildProviderRefusal(err)) {
          // The date in joinDetails() read as an adult's here and a child's on
          // the server: the verified address is theirs, so no account is made
          // from it — the username sign-up with a parent's email is the way in.
          toParentPath((err as Error).message);
          return;
        }
        if (!needsAgeGate(err)) throw err;
        // joinDetails() carries the wizard's answers, but a sign-up resumed in a
        // fresh launch has none — ask rather than 400 on a screen with nothing
        // to answer with.
        setPendingProviderToken(idToken);
        setPhase("agegate");
        setBusy(false);
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const resendCode = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    setResendMsg(null);
    try {
      if (FIREBASE) {
        await firebaseResendVerification();
        setResendMsg("Sent a fresh link — check your email.");
      } else {
        const res = await community.resendVerification(pending.username);
        setPending({ ...pending, devCode: res.dev_code });
        setResendMsg("Sent a fresh code — check your email.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Firebase-only: email a password-reset link (the classic flow has no reset
  // path at all — this is new).
  const forgotPassword = async () => {
    if (busy) return;
    if (!emailOk) {
      setError("Enter your email above, then tap Forgot password.");
      return;
    }
    setBusy(true);
    setError(null);
    setResendMsg(null);
    try {
      await firebaseSendPasswordReset(email.trim());
      setResendMsg(`Sent a password-reset link to ${email.trim()}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Exchange a provider token for a session. Both `role` and `gate` are only
  // meaningful for a brand-new account — the server ignores them for a returning
  // identity — so a returning user effectively sends nothing extra.
  const exchangeProviderToken = async (
    token: string,
    gate?: { birthYear: number; birthMonth?: number; acceptedTerms: boolean },
  ) =>
    FIREBASE
      ? await community.loginWithFirebase(token, {
          ...(role ? { role } : {}),
          ...(gate ?? {}),
        })
      : await community.loginWithGoogle(token, gate);

  const afterProviderAuth = (res: AuthResponse) => {
    signIn(res.token, res.user);
    track(looksNewAccount(res.user) ? "signup" : "signin", { method: "google" });
    if (looksNewAccount(res.user)) startSetup(res.token, res.user);
    else finish();
  };

  // One-tap Google path — same for "New here" and "Returning"; the server
  // find-or-creates the account from the verified Google identity. A first-time
  // (find-or-*created*) account gets the setup walkthrough; a returning one goes
  // straight in.
  //
  // Creating an account now requires the age gate. Rather than guess up front
  // whether this identity is new, just try: the server tells us (400 +
  // X-Consent-Required: age_unknown) when it needs an answer, and we ask then.
  // That keeps the one-tap path one tap for the common case — a returning user.
  const continueWithGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      const raw = await signInWithGoogle();
      // With Firebase on, the Google identity lives inside Firebase too (one
      // identity system); either way the server answers with the same session.
      const token = FIREBASE ? await firebaseSignInWithGoogleIdToken(raw) : raw;
      try {
        afterProviderAuth(await exchangeProviderToken(token));
      } catch (err) {
        if (!needsAgeGate(err)) throw err;
        // New account, gate unanswered. Hold the verified token and ask.
        setPendingProviderToken(token);
        setPhase("agegate");
        setBusy(false);
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  // An under-13 has answered the age screen — or the server has just said so. The
  // held provider identity is an email of the child's, which the parent path never
  // collects and the server makes no account from, so it is let go of rather than
  // retried, and the sign-up wizard resumes at its identity step, which asks a
  // child for a username and a PARENT's email. The date they typed stays in state,
  // so the wizard already knows which sign-up this is; the server's refusal, when
  // it is what brought them here, is shown as the reason.
  const toParentPath = (serverDetail: string | null) => {
    if (serverDetail !== null) setRefusedAsChild(dateKey);
    setPendingProviderToken(null);
    // Dropping the token is not enough on a Firebase build: the one-tap already
    // created a Firebase user carrying the child's address, and it is deleted
    // (or at least signed out) rather than left in the project. Not awaited —
    // the child is moved on regardless, and the helper never throws.
    if (FIREBASE) void firebaseDiscardIdentity();
    setMode("join");
    setStep(1);
    setError(serverDetail);
    setPhase("account");
    setBusy(false);
  };

  // The age screen shown after a provider sign-up was refused for want of one.
  // Retries the very same (already-verified) provider token, now with the answers
  // — for an adult. A child's answer never sends the token (toParentPath above):
  // the decision is made here, by the server's rule, so its refusal is the
  // exception (a clock that disagrees) and is routed the same way when it comes.
  const submitAgeGate = async (e: FormEvent) => {
    e.preventDefault();
    if (!pendingProviderToken || !birthDateOk || !acceptedTerms) return;
    if (providerAgeGateRoute(Number(birthYear), birthMonth) === "parent-path") {
      toParentPath(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      afterProviderAuth(
        await exchangeProviderToken(pendingProviderToken, {
          birthYear: Number(birthYear),
          birthMonth: birthMonth ?? undefined,
          acceptedTerms,
        }),
      );
    } catch (err) {
      if (isChildProviderRefusal(err)) {
        toParentPath((err as Error).message);
        return;
      }
      // The held provider token can expire (Google/Firebase ID tokens last ~1h),
      // so a user who lingered on this screen fails here with no way forward but
      // the token is dead. Don't strand them on a screen whose one button replays
      // the same stale token — drop it and send them back to sign in again. Their
      // birth year stays in state, so it's pre-filled when they land back here.
      setPendingProviderToken(null);
      setPhase("account");
      setError(`${(err as Error).message} — sign in again to continue.`);
      setBusy(false);
    }
  };

  return createPortal(
    <div
      ref={layerRef}
      className={["welcome-layer", reduce ? "no-motion" : ""].join(" ")}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Tentacle"
    >
      {/* Ambient backdrop: drifting notes + two slow gradient blobs. */}
      <div className="welcome-bg" aria-hidden="true">
        <span className="wbg-blob wbg-blob-a" />
        <span className="wbg-blob wbg-blob-b" />
        {NOTES.map((n, i) => (
          <span key={i} className="wnote" style={{ ["--n" as string]: i }}>
            {n}
          </span>
        ))}
      </div>

      <div className="welcome-card" key={phase}>
        <header className="welcome-hero">
          <span className="welcome-logo-wrap" aria-hidden="true">
            <Logo size={62} className="welcome-logo" />
            <span className="welcome-ring" />
          </span>
          <h1 className="welcome-title" aria-label="Welcome.">
            <span aria-hidden="true">
              <Letters text="Welcome" />
              <span className="wl brand-dot" style={{ ["--i" as string]: 7 }}>
                .
              </span>
            </span>
          </h1>

          {/* The screen narrating its own existence. */}
          <div className="welcome-term" aria-hidden="true">
            <span className="wt-dot" />
            <span className="wt-dot" />
            <span className="wt-dot" />
            <code className="wt-text">
              {typed}
              <i className="wt-caret" />
            </code>
          </div>
        </header>

        {phase === "hello" && (
          <div className="welcome-body">
            {/* Plain words, short sentences, and the playing comes first. The old
                copy opened on "grades every note in cents" (jargon before anyone
                has played a note) and spent the rest apologising for asking you to
                sign up — which reads as a joke to an adult and as nothing at all
                to an eleven-year-old. */}
            <p className="welcome-lede reveal" style={{ ["--i" as string]: 8 }}>
              Play your instrument and Tentacle listens. It shows you which notes were in
              tune, which were sharp or flat, and which bars need the most work.
            </p>
            <p className="hint reveal" style={{ ["--i" as string]: 9 }}>
              An account takes about twenty seconds, and it keeps your practice, your streak
              and everything you've played — so it's all still here on your next phone. You
              can play without one.
            </p>
            <div className="welcome-actions reveal" style={{ ["--i" as string]: 10 }}>
              <button className="primary welcome-cta" onClick={() => setPhase("account")}>
                <span>Create an account</span>
              </button>
              <button className="text-btn welcome-skip" onClick={finish}>
                Maybe later →
              </button>
            </div>
          </div>
        )}

        {phase === "account" && (
          <div className="welcome-body">
            <div className="welcome-formhead reveal" style={{ ["--i" as string]: 8 }}>
              <span className="welcome-formhead-text">
                {mode === "login" ? "Welcome back." : "Create your account"}
              </span>
              <span className="welcome-stamp">
                {mode === "join" ? `Step ${step + 1} of ${LAST_JOIN_STEP + 1}` : "Sign in"}
              </span>
            </div>

            {/* Mode toggle only on the first sign-up step (and on login); once the
                wizard is underway, Back/Next takes over. */}
            {(mode === "login" || step === 0) && (
              <div className="reveal" style={{ ["--i" as string]: 9, marginBottom: 14 }}>
                <Segmented
                  label="New or returning"
                  value={mode}
                  onChange={switchMode}
                  options={[
                    { key: "join", label: "New here" },
                    { key: "login", label: "Returning" },
                  ]}
                />
              </div>
            )}

            <form className="auth-form reveal" style={{ ["--i" as string]: 10 }} onSubmit={submit}>
              {/* Step 0 (join): pick your role first — it decides what the class
                  feature lets you do (teachers create classes; students join one). */}
              {mode === "join" && step === 0 && (
                <div className="auth-role">
                  <span className="hint-inline" style={{ display: "block", marginBottom: 6 }}>
                    I'm signing up as a…
                  </span>
                  <Segmented
                    label="Account type"
                    value={role}
                    onChange={(id) => {
                      setRole(id);
                      setError(null);
                    }}
                    options={[
                      { key: "student", label: "Student" },
                      { key: "teacher", label: "Teacher" },
                    ]}
                  />
                  <p className="hint-inline" style={{ marginTop: 6 }}>
                    {role === "teacher"
                      ? "Teachers create classes and approve who joins."
                      : role === "student"
                        ? "Students join a class with a code from their teacher."
                        : "Teachers create classes; students join with a code."}
                  </p>
                </div>
              )}
              {/* Step 0 (join): the birth date, before any address is asked for —
                  it decides whether step 1 wants the player's email or a parent's. */}
              {mode === "join" && step === 0 && (
                <>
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
                    />
                  </label>
                  <BirthMonthSelect value={birthMonth} onChange={setBirthMonth} disabled={busy} />
                </>
              )}
              {/* Step 1 (join) / login: identity. */}
              {((mode === "join" && step === 1) || (mode === "login" && !FIREBASE)) && (
                <label>
                  Username <span className="hint-inline">(what other players will see)</span>
                  <input
                    type="text"
                    name="username"
                    id="welcome-username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. anna.violin"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="username"
                    required
                  />
                </label>
              )}
              {mode === "join" && step === 1 && childSignup && (
                <>
                  <label>
                    Parent's email{" "}
                    <span className="hint-inline">(we'll send them a code to give their OK)</span>
                    <input
                      type="email"
                      name="parent-email"
                      id="welcome-parent-email"
                      value={parentEmail}
                      onChange={(e) => setParentEmail(e.target.value)}
                      placeholder="parent@example.com"
                      autoCapitalize="none"
                      autoCorrect="off"
                      autoComplete="off"
                      inputMode="email"
                      required
                    />
                  </label>
                  <p className="hint-inline">
                    Because you're under 13, a parent or guardian gets an email to approve the
                    account. We don't ask for your own email.
                  </p>
                </>
              )}
              {((mode === "join" && step === 1 && !childSignup) || (mode === "login" && FIREBASE)) && (
                <label>
                  {mode === "login" ? "Email or username" : "Email"}{" "}
                  <span className="hint-inline">
                    {mode === "join"
                      ? FIREBASE
                        ? "(we'll email you a confirmation link)"
                        : "(we'll send a code to confirm it)"
                      : "(the one you signed up with)"}
                  </span>
                  <input
                    type={mode === "login" ? "text" : "email"}
                    name="email"
                    id="welcome-email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete={mode === "login" ? "username" : "email"}
                    inputMode="email"
                    required
                  />
                </label>
              )}

              {/* Step 1 (join): about you. */}
              {mode === "join" && step === 1 && (
                <label>
                  Display name <span className="hint-inline">(what humans call you — optional)</span>
                  <input
                    type="text"
                    name="name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Anna K"
                    autoComplete="name"
                    maxLength={40}
                  />
                </label>
              )}

              {/* Step 2 (join) / login: password (twice on sign-up) + terms. */}
              {((mode === "join" && step === 2) || mode === "login") && (
                <label>
                  Password{" "}
                  <span className="hint-inline">
                    {mode === "join" ? "(a passphrase — a few random words)" : "(your password)"}
                  </span>
                  <input
                    // Remount on mode switch so iOS re-reads the autocomplete hint
                    // (new-password ⇒ Strong Password generator; current-password ⇒ AutoFill).
                    key={mode}
                    type="password"
                    name="password"
                    id="welcome-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      mode === "join"
                        ? `at least ${MIN_PASSWORD_LENGTH} — try a few random words`
                        : ""
                    }
                    minLength={mode === "join" ? MIN_PASSWORD_LENGTH : 1}
                    autoComplete={mode === "join" ? "new-password" : "current-password"}
                    autoFocus={mode === "join" && step === 2}
                    required
                  />
                </label>
              )}
              {mode === "join" && step === 2 && password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
                <p className="hint-inline">
                  {/* One phrase, not a count + a spliced plural "s": the translator matches
                      whole text nodes. */}
                  {MIN_PASSWORD_LENGTH - password.length === 1
                    ? "1 more character"
                    : tf("{n} more characters", { n: MIN_PASSWORD_LENGTH - password.length })}{" "}
                  — random words get there fastest.
                </p>
              )}
              {mode === "join" && step === 2 && (
                <label>
                  Confirm password <span className="hint-inline">(type it again)</span>
                  <input
                    type="password"
                    name="confirm-password"
                    id="welcome-confirm"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </label>
              )}
              {mode === "join" && step === 2 && confirm.length > 0 && confirm !== password && (
                <p className="hint-inline">Those don't match yet.</p>
              )}
              {mode === "join" && step === 2 && (
                <>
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
                </>
              )}
              {FIREBASE && mode === "login" && (
                <button
                  type="button"
                  className="text-btn"
                  style={{ alignSelf: "flex-start" }}
                  onClick={forgotPassword}
                  disabled={busy}
                >
                  Forgot password?
                </button>
              )}
              {error && <FormError>{error}</FormError>}
              {resendMsg && <p className="hint-inline">{resendMsg}</p>}
              <button
                className="primary welcome-cta"
                disabled={
                  busy ||
                  (mode === "join"
                    ? !stepValid(step)
                    : FIREBASE
                      ? !(emailOk || (identifierKind(email) === "username" && !!email.trim()))
                      : !username)
                }
              >
                <span>
                  {busy
                    ? "Filing it…"
                    : mode === "login"
                      ? "Let me back in →"
                      : step < LAST_JOIN_STEP
                        ? "Next →"
                        : "Stamp it & continue →"}
                </span>
              </button>
            </form>

            {/* Google + "or" only where it belongs — login, or the first sign-up step — and
                only where the flow can complete (googleAvailable, above). Not for an
                under-13: a Google identity is an email of the child's, which their
                sign-up never collects and the server makes no account from, so once
                the date on this step says child the button would only lead to a refusal. */}
            {googleAvailable && (mode === "login" || (step === 0 && !childSignup)) && (
              <>
                <div
                  className="welcome-or reveal"
                  style={{
                    ["--i" as string]: 10,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    margin: "14px 0",
                    opacity: 0.7,
                    fontSize: "0.8125rem",
                  }}
                >
                  <span style={{ flex: 1, height: 1, background: "currentColor", opacity: 0.25 }} />
                  or
                  <span style={{ flex: 1, height: 1, background: "currentColor", opacity: 0.25 }} />
                </div>

                <button
                  type="button"
                  className="tonal welcome-cta reveal"
                  style={{
                    ["--i" as string]: 10,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                  }}
                  onClick={continueWithGoogle}
                  // Signing up? Pick a role first (login doesn't need one).
                  disabled={busy || (mode === "join" && role === null)}
                >
                  <GoogleGlyph />
                  <span>Continue with Google</span>
                </button>
              </>
            )}

            <div className="welcome-actions welcome-actions-row reveal" style={{ ["--i" as string]: 11 }}>
              <button
                className="text-btn"
                onClick={() => {
                  setError(null);
                  // Sign-up: step back through the wizard; first step (or login) bails to hello.
                  if (mode === "join" && step > 0) setStep(step - 1);
                  else {
                    setStep(0);
                    setPhase("hello");
                  }
                }}
              >
                {mode === "join" && step > 0 ? "← Back" : "← Actually, wait"}
              </button>
              <button className="text-btn welcome-skip" onClick={finish}>
                Skip for now
              </button>
            </div>
          </div>
        )}

        {/* Google got us a verified identity but not an age. COPPA needs a neutral
            age screen before we create the account, so ask here and re-exchange the
            same token — no second trip through Google. */}
        {phase === "agegate" && (
          <div className="welcome-body">
            <div className="welcome-formhead reveal" style={{ ["--i" as string]: 8 }}>
              <span className="welcome-formhead-text">One thing before we start.</span>
              <span className="welcome-stamp">Age check</span>
            </div>
            <p className="hint reveal" style={{ ["--i" as string]: 9 }}>
              We ask everyone their birth year — it decides what we're allowed to keep
              about your practice.
            </p>
            <form
              className="auth-form reveal"
              style={{ ["--i" as string]: 10 }}
              onSubmit={submitAgeGate}
            >
              {error && <FormError>{error}</FormError>}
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
                className="primary welcome-cta"
                disabled={busy || !birthDateOk || !acceptedTerms}
              >
                <span>{busy ? "One moment…" : "Continue →"}</span>
              </button>
              <button
                type="button"
                className="text-btn"
                style={{ alignSelf: "flex-start" }}
                onClick={() => {
                  setPendingProviderToken(null);
                  setError(null);
                  setPhase("account");
                }}
              >
                Back
              </button>
            </form>
          </div>
        )}

        {phase === "verify" && pending && (
          <div className="welcome-body">
            <div className="welcome-formhead reveal" style={{ ["--i" as string]: 8 }}>
              <span className="welcome-formhead-text">Check your email.</span>
              <span className="welcome-stamp">Form 1 of 1</span>
            </div>
            {FIREBASE ? (
              <>
                <p className="hint reveal" style={{ ["--i" as string]: 9 }}>
                  We sent a verification link to <strong>{pending.email}</strong>. Tap it, come
                  back here, and finish up — the account isn't real until you do.
                </p>
                <div className="auth-form reveal" style={{ ["--i" as string]: 10 }}>
                  {error && <FormError>{error}</FormError>}
                  {resendMsg && <p className="hint-inline">{resendMsg}</p>}
                  <button
                    type="button"
                    className="primary welcome-cta"
                    onClick={submitLinkChecked}
                    disabled={busy}
                  >
                    <span>{busy ? "Checking…" : "I tapped the link →"}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="hint reveal" style={{ ["--i" as string]: 9 }}>
                  We sent a 6-digit code to <strong>{pending.email}</strong>. Type it in to finish —
                  the account isn't real until you do.
                </p>
                {pending.devCode && (
                  <p className="hint-inline reveal" style={{ ["--i" as string]: 9 }}>
                    Dev server (no mailer): your code is <strong>{pending.devCode}</strong>.
                  </p>
                )}
                <form className="auth-form reveal" style={{ ["--i" as string]: 10 }} onSubmit={submitCode}>
                  <label>
                    Verification code
                    <input
                      type="text"
                      name="one-time-code"
                      id="welcome-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder="123456"
                      maxLength={6}
                      autoFocus
                      required
                    />
                  </label>
                  {error && <FormError>{error}</FormError>}
                  {resendMsg && <p className="hint-inline">{resendMsg}</p>}
                  <button className="primary welcome-cta" disabled={busy || code.length < 6}>
                    <span>{busy ? "Checking…" : "Verify & continue →"}</span>
                  </button>
                </form>
              </>
            )}
            <div
              className="welcome-actions welcome-actions-row reveal"
              style={{ ["--i" as string]: 11 }}
            >
              <button
                className="text-btn"
                onClick={() => {
                  setPhase("account");
                  setError(null);
                }}
              >
                ← Wrong email?
              </button>
              <button className="text-btn" onClick={resendCode} disabled={busy}>
                {FIREBASE ? "Resend link" : "Resend code"}
              </button>
            </div>
          </div>
        )}

        {phase === "setup" && setupSession && (
          <ProfileSetup
            token={setupSession.token}
            profile={setupSession.user}
            onDone={finishSetup}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
