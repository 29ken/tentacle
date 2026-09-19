/**
 * Firebase Auth bridge. Firebase is the app's identity provider: it owns the
 * credentials (email/password, Google), the verification emails and password
 * reset. It is NOT the session — after any Firebase sign-in the app exchanges
 * the Firebase ID token at POST /community/oauth/firebase for a normal Tentacle
 * session token, and everything downstream (secure storage, request auth,
 * sign-out) works exactly as before.
 *
 * Loaded lazily (dynamic import → its own chunk) so the boot bundle doesn't
 * carry the Firebase SDK; nothing here runs unless sign-in is actually used.
 * With the env vars unset, isFirebaseAuthEnabled() is false and Welcome keeps
 * the classic username/password endpoints — the app works with no Firebase
 * project at all.
 *
 * ── To make this live (one-time setup) ────────────────────────────────────────
 *   1. console.firebase.google.com → create a project → Authentication →
 *      enable the Email/Password provider (and Google, if using it).
 *   2. Project settings → General → "Your apps" → add a Web app; copy its config
 *      into apps/app/.env (see .env.example): VITE_FIREBASE_API_KEY,
 *      VITE_FIREBASE_PROJECT_ID (+ optional AUTH_DOMAIN / APP_ID), and rebuild.
 *   3. Put the SAME project id in the server's TENTACLE_FIREBASE_PROJECT_ID.
 * ──────────────────────────────────────────────────────────────────────────────
 */

import type { Auth, User } from "firebase/auth";
import { canStore } from "./canStore.ts";

const API_KEY = import.meta.env.VITE_FIREBASE_API_KEY ?? "";
const PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID ?? "";
const AUTH_DOMAIN =
  import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || (PROJECT_ID ? `${PROJECT_ID}.firebaseapp.com` : "");
const APP_ID = import.meta.env.VITE_FIREBASE_APP_ID ?? "";

/** True when a Firebase project is configured in the build env — the Welcome
 *  screen uses this to pick Firebase or the classic community endpoints. */
export function isFirebaseAuthEnabled(): boolean {
  return Boolean(API_KEY && PROJECT_ID);
}

let cachedAuth: Promise<Auth> | null = null;

function auth(): Promise<Auth> {
  if (!isFirebaseAuthEnabled()) {
    return Promise.reject(new Error("Firebase sign-in isn't set up in this build."));
  }
  cachedAuth ??= (async () => {
    const { initializeApp, getApps } = await import("firebase/app");
    const { initializeAuth, getAuth, inMemoryPersistence } = await import("firebase/auth");
    const existing = getApps()[0];
    if (existing) return getAuth(existing);
    const app = initializeApp({
      apiKey: API_KEY,
      authDomain: AUTH_DOMAIN,
      projectId: PROJECT_ID,
      ...(APP_ID ? { appId: APP_ID } : {}),
    });
    // getAuth() auto-probes IndexedDB for persistence, which HANGS in the iOS
    // WKWebView (capacitor://) — sign-in never resolves. Pinning persistence
    // explicitly skips the probe entirely.
    //
    // In MEMORY, not localStorage. Firebase is not the session (see the header):
    // nothing here is read across launches — sign-in, sign-up, the "I tapped the
    // link" retry and the resend all live inside one run, and Welcome holds the
    // pending sign-up in React state that a relaunch drops anyway. Persisting to
    // localStorage bought none of that and left `firebase:authUser:<apiKey>:
    // [DEFAULT]` — the child's email, their Firebase uid and a long-lived refresh
    // token — in the WebView after a sign-out, which firebaseSignOut() could not
    // reach in a fresh JS context.
    return initializeAuth(app, { persistence: inMemoryPersistence });
  })();
  return cachedAuth;
}

/** Firebase error codes → the friendly, form-sized messages the auth UI shows.
 *  Sign-in failures collapse to one message (don't confirm which emails exist). */
function friendly(err: unknown): Error {
  const code = (err as { code?: string })?.code ?? "";
  const map: Record<string, string> = {
    "auth/email-already-in-use": "an account already uses that email — try signing in instead",
    "auth/invalid-email": "enter a valid email address",
    "auth/weak-password": "that password is too weak — try a few random words",
    "auth/invalid-credential": "wrong email or password",
    "auth/user-not-found": "wrong email or password",
    "auth/wrong-password": "wrong email or password",
    "auth/user-disabled": "this account has been disabled",
    "auth/too-many-requests": "too many attempts — wait a bit and try again",
    "auth/network-request-failed": "can't reach the sign-in service — check your connection",
  };
  return new Error(map[code] ?? (err instanceof Error ? err.message : "sign-in failed"));
}

/** Create the Firebase account and send the verification-link email — or, when
 *  the email is already registered, RESUME it by signing in with the same
 *  password (a half-finished sign-up, or a retry after "that username is
 *  taken", just continues; a wrong password surfaces "already uses that
 *  email"). The user stays signed in to Firebase (not to Tentacle) so the "I
 *  tapped the link" retry and resend can find them; the Tentacle session comes
 *  later, from the token exchange. */
export async function firebaseSignUp(
  email: string,
  password: string,
): Promise<{ idToken: string; emailVerified: boolean }> {
  const a = await auth();
  const { createUserWithEmailAndPassword, signInWithEmailAndPassword, sendEmailVerification } =
    await import("firebase/auth");
  let user: User;
  try {
    user = (await createUserWithEmailAndPassword(a, email, password)).user;
  } catch (err) {
    if ((err as { code?: string })?.code !== "auth/email-already-in-use") throw friendly(err);
    try {
      user = (await signInWithEmailAndPassword(a, email, password)).user;
    } catch {
      // Same email, different password — a real "someone already has this".
      throw friendly(err);
    }
  }
  if (!user.emailVerified) {
    try {
      await sendEmailVerification(user);
    } catch (err) {
      throw friendly(err);
    }
  }
  return { idToken: await user.getIdToken(), emailVerified: user.emailVerified };
}

/** Sign in with email/password. Returns the ID token for the server exchange,
 *  plus whether the address is verified — an unverified user must go (back) to
 *  the "tap the link" step, since the server refuses unverified exchanges. */
export async function firebaseSignIn(
  email: string,
  password: string,
): Promise<{ idToken: string; emailVerified: boolean }> {
  const a = await auth();
  const { signInWithEmailAndPassword } = await import("firebase/auth");
  try {
    const cred = await signInWithEmailAndPassword(a, email, password);
    return { idToken: await cred.user.getIdToken(), emailVerified: cred.user.emailVerified };
  } catch (err) {
    throw friendly(err);
  }
}

/** After the user says they tapped the emailed link: reload their Firebase user
 *  and, once the address is verified, return a FRESH ID token (force-refreshed —
 *  a cached token still carries email_verified=false and the server would bounce
 *  it). Null while still unverified, or with no Firebase user to check. */
export async function firebaseVerifiedIdToken(): Promise<string | null> {
  const a = await auth();
  const user: User | null = a.currentUser;
  if (!user) return null;
  await user.reload();
  if (!user.emailVerified) return null;
  return user.getIdToken(true);
}

/** Re-send the verification-link email to the signed-in Firebase user. */
export async function firebaseResendVerification(): Promise<void> {
  const a = await auth();
  if (!a.currentUser) throw new Error("sign in first, then resend the verification email");
  const { sendEmailVerification } = await import("firebase/auth");
  try {
    await sendEmailVerification(a.currentUser);
  } catch (err) {
    throw friendly(err);
  }
}

/** Email a password-reset link. Resolves even for unknown addresses (Firebase
 *  doesn't reveal which emails exist, and neither do we). */
export async function firebaseSendPasswordReset(email: string): Promise<void> {
  const a = await auth();
  const { sendPasswordResetEmail } = await import("firebase/auth");
  try {
    await sendPasswordResetEmail(a, email);
  } catch (err) {
    throw friendly(err);
  }
}

/** Turn a Google ID token (from the native Google Sign-In flow) into a Firebase
 *  sign-in and return the Firebase ID token for the server exchange — so Google
 *  players live under the same Firebase identity as everyone else. */
export async function firebaseSignInWithGoogleIdToken(googleIdToken: string): Promise<string> {
  const a = await auth();
  const { GoogleAuthProvider, signInWithCredential } = await import("firebase/auth");
  try {
    const cred = await signInWithCredential(a, GoogleAuthProvider.credential(googleIdToken));
    return await cred.user.getIdToken();
  } catch (err) {
    throw friendly(err);
  }
}

/** Firebase's own persisted records, out of a list of localStorage keys — the
 *  signed-in user (`firebase:authUser:<apiKey>:[DEFAULT]`) and the redirect
 *  bookkeeping beside it. Pure, so the sweep below is testable (same shape as
 *  library/purgeLibrary's libraryKeysToPurge). */
export function firebaseKeysToClear(allKeys: readonly string[]): string[] {
  return allKeys.filter((k) => k.startsWith("firebase:"));
}

/**
 * Discard the Firebase identity a provider sign-in just created, because no
 * account will be made from it.
 *
 * The one-tap creates the Firebase user — the child's Google address, under a
 * fresh uid — BEFORE the server is asked whether an account may be made from
 * it, and for an under-13 the answer is no: their sign-up collects a parent's
 * email and never their own. Left alone, that record would sit in the Firebase
 * project holding exactly the address the parent path exists not to collect,
 * with nothing on the server to ever point at it. So the user is deleted here,
 * while the sign-in is fresh enough for Firebase to allow it without a
 * re-authentication, and the SDK is signed out either way.
 *
 * Best effort, never throws: the caller is moving the child on to the username
 * sign-up and nothing here may stand in the way of that. A delete Firebase
 * refuses (auth/requires-recent-login on a sign-in that lingered on the age
 * screen, or no network) is logged and falls back to the sign-out, so the
 * token is at least dropped; the record then outlives this run, and the
 * server's account-erasure path — which deletes the Firebase user by uid — is
 * the backstop that can still reach it.
 */
export async function firebaseDiscardIdentity(): Promise<void> {
  if (isFirebaseAuthEnabled() && cachedAuth) {
    try {
      const a = await auth();
      const user: User | null = a.currentUser;
      if (user) await user.delete();
    } catch (err) {
      console.warn("[tentacle] discarding the Firebase identity failed; signing out instead", err);
    }
  }
  await firebaseSignOut();
}

/** Best-effort Firebase sign-out, for the app's sign-out path. Never throws —
 *  the Tentacle session is already gone; a Firebase hiccup must not block it.
 *
 *  The signOut() call only matters when the SDK was actually loaded this run;
 *  the key sweep is what makes the promise true on a device that signed in on an
 *  earlier launch, or on a build that still persisted to localStorage. */
export async function firebaseSignOut(): Promise<void> {
  if (isFirebaseAuthEnabled() && cachedAuth) {
    try {
      const a = await auth();
      const { signOut } = await import("firebase/auth");
      await signOut(a);
    } catch {
      /* ignore */
    }
  }
  if (!canStore()) return;
  try {
    for (const k of firebaseKeysToClear(Object.keys(localStorage))) localStorage.removeItem(k);
  } catch {
    /* storage unavailable — nothing persisted to leave behind */
  }
}
