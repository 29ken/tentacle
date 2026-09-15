/**
 * Native Google Sign-In bridge. The "Continue with Google" button in Welcome
 * calls signInWithGoogle(); we hand off to the native Google SDK, get back a
 * Google ID token, and the server verifies it (POST /community/oauth/google).
 *
 * The plugin is reached through Capacitor's bridge (same posture as audioRoute.ts /
 * pickImage.ts) so the web build doesn't need the native package present. It has no
 * web side, so Welcome asks isGoogleSignInAvailable() first and offers the button
 * only on a native shell whose client ids are in place; anywhere else it is simply
 * absent rather than a tap that fails.
 *
 * ── To make this live (one-time setup) ────────────────────────────────────────
 *   1. Google Cloud Console → create OAuth 2.0 client IDs:
 *        • an **iOS** client id (bundle id com.tentacle.app)
 *        • a **Web** client id (used as the token *audience* the server verifies)
 *   2. Install the native plugin and sync:
 *        cd apps/app
 *        npm i @capgo/capacitor-social-login
 *        npm run sync     # cap sync + the two patches it drops (GOOGLE_SIGNIN.md)
 *   3. iOS: add the reversed iOS client id as a URL scheme in
 *        apps/app/ios/App/App/Info.plist (CFBundleURLTypes).
 *   4. Put the two client ids in apps/app/.env (see .env.example) as
 *        VITE_GOOGLE_IOS_CLIENT_ID / VITE_GOOGLE_WEB_CLIENT_ID and rebuild, and add
 *        the SAME ids to the server's TENTACLE_GOOGLE_CLIENT_IDS. See GOOGLE_SIGNIN.md.
 * ──────────────────────────────────────────────────────────────────────────────
 */

// Client ids come from the build env (apps/app/.env). With the ids a platform needs
// unset, the "Continue with Google" button is not offered there at all (see
// googleSignInBlocker), so the app builds and runs fine before Google is configured.
const GOOGLE_IOS_CLIENT_ID = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID ?? "";
const GOOGLE_WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ?? ""; // server-side audience

let initialized = false;

/**
 * Why Google sign-in cannot run on this platform with these ids — or null when it can.
 * Welcome hides the button on a non-null answer (isGoogleSignInAvailable); the text is
 * what a tap that reaches signInWithGoogle regardless is refused with, and it goes to
 * the player as an exact-text notice, so every string here has a dictionary entry
 * (googleSignIn.test.ts). Pure, so the rule is testable.
 *
 * The two platforms need DIFFERENT ids. iOS drives its login sheet with the iOS client
 * id and can do without the Web one (the server accepts either audience). Android is
 * the other way round: the plugin's Android side reads `webClientId` alone and rejects
 * `initialize` outright when it is empty — the iOS id is never consulted there — so an
 * Android build with only the iOS id set showed a working-looking button whose every
 * tap failed with the plugin's raw "google.clientId is null or empty".
 */
export function googleSignInBlocker(
  platform: string,
  ids: { ios: string; web: string } = { ios: GOOGLE_IOS_CLIENT_ID, web: GOOGLE_WEB_CLIENT_ID },
): string | null {
  if (!ids.ios) return "Google sign-in isn't set up yet — add your Google client IDs (see GOOGLE_SIGNIN.md).";
  if (platform === "android" && !ids.web) {
    return "Google sign-in isn't set up for Android yet — add the Web client id (see GOOGLE_SIGNIN.md).";
  }
  return null;
}

/** True only on a native shell where the client ids this platform needs have been
 *  configured — the Welcome screen uses this to decide whether to even offer the button. */
export async function isGoogleSignInAvailable(): Promise<boolean> {
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform() && googleSignInBlocker(Capacitor.getPlatform()) === null;
  } catch {
    return false;
  }
}

/**
 * Run the native Google sign-in flow and return the Google ID token to send to
 * the server. Throws a user-facing Error when Google sign-in isn't set up yet,
 * isn't available on this platform, or the user cancels.
 */
export async function signInWithGoogle(): Promise<string> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  const blocker = googleSignInBlocker(Capacitor.getPlatform());
  if (blocker) throw new Error(blocker);

  // Reach the native @capgo/capacitor-social-login plugin (registered as
  // "SocialLogin") through Capacitor's bridge — the same way audioRoute/pickImage
  // reach their native plugins. Importing the package directly does NOT work: to
  // keep the web build from needing the native package it used a @vite-ignore
  // dynamic import, which then isn't bundled and can't resolve at runtime in the
  // WebView — the cause of the "only available in the Tentacle app" error.
  const SocialLogin = registerPlugin<{
    initialize: (opts: unknown) => Promise<void>;
    login: (opts: unknown) => Promise<unknown>;
  }>("SocialLogin");

  if (!initialized) {
    // mode "online" makes the plugin return a Google ID token (offline mode returns
    // only a serverAuthCode). iOSServerClientId = the Web client id: it makes the ID
    // token's audience the Web/"server" client, which is what the backend verifies
    // (the server accepts either configured id, so iOS stays robust if it's unset;
    // Android is refused above when it is, since the plugin needs it there).
    await SocialLogin.initialize({
      google: {
        iOSClientId: GOOGLE_IOS_CLIENT_ID,
        webClientId: GOOGLE_WEB_CLIENT_ID || undefined,
        iOSServerClientId: GOOGLE_WEB_CLIENT_ID || undefined,
        mode: "online",
      },
    });
    initialized = true;
  }

  const res = await SocialLogin.login({
    provider: "google",
    options: { scopes: ["email", "profile"] },
  });

  const idToken = extractIdToken(res);
  if (!idToken) throw new Error("Google didn't return a sign-in token. Please try again.");
  return idToken;
}

/** Pull the ID token out of the plugin's result, tolerating shape differences
 *  across plugin/SDK versions (idToken vs id_token, nested under .result). */
function extractIdToken(res: unknown): string | null {
  const seen = new Set<unknown>();
  const walk = (v: unknown): string | null => {
    if (!v || typeof v !== "object" || seen.has(v)) return null;
    seen.add(v);
    const obj = v as Record<string, unknown>;
    for (const key of ["idToken", "id_token"]) {
      if (typeof obj[key] === "string" && obj[key]) return obj[key] as string;
    }
    for (const nested of Object.values(obj)) {
      const found = walk(nested);
      if (found) return found;
    }
    return null;
  };
  return walk(res);
}
