/**
 * Native Google Sign-In bridge. The "Continue with Google" button in Welcome
 * calls signInWithGoogle(); we hand off to the native Google SDK, get back a
 * Google ID token, and the server verifies it (POST /community/oauth/google).
 *
 * The plugin is loaded by *dynamic import* (same posture as audioRoute.ts /
 * pickImage.ts) so the web build doesn't need the native package present: on the
 * web — or before the plugin is installed and synced — the import fails and we
 * surface a friendly "use the app" message instead of crashing.
 *
 * ── To make this live (one-time setup) ────────────────────────────────────────
 *   1. Google Cloud Console → create OAuth 2.0 client IDs:
 *        • an **iOS** client id (bundle id com.tentacle.app)
 *        • a **Web** client id (used as the token *audience* the server verifies)
 *   2. Install the native plugin and sync:
 *        cd apps/app
 *        npm i @capgo/capacitor-social-login
 *        npx cap sync ios
 *   3. iOS: add the reversed iOS client id as a URL scheme in
 *        apps/app/ios/App/App/Info.plist (CFBundleURLTypes).
 *   4. Put the two client ids in apps/app/.env (see .env.example) as
 *        VITE_GOOGLE_IOS_CLIENT_ID / VITE_GOOGLE_WEB_CLIENT_ID and rebuild, and add
 *        the SAME ids to the server's TENTACLE_GOOGLE_CLIENT_IDS. See GOOGLE_SIGNIN.md.
 * ──────────────────────────────────────────────────────────────────────────────
 */

// Client ids come from the build env (apps/app/.env). Leaving the iOS id unset keeps
// the "Continue with Google" button visible but politely disables the flow, so the
// app builds and runs fine before Google is configured.
const GOOGLE_IOS_CLIENT_ID = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID ?? "";
const GOOGLE_WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ?? ""; // server-side audience

let initialized = false;

/** True only on a native shell where a client id has been configured — the
 *  Welcome screen uses this to decide whether to even offer the button. */
export async function isGoogleSignInAvailable(): Promise<boolean> {
  if (!GOOGLE_IOS_CLIENT_ID) return false;
  try {
    const { Capacitor } = await import("@capacitor/core");
    return Capacitor.isNativePlatform();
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
  if (!GOOGLE_IOS_CLIENT_ID) {
    throw new Error("Google sign-in isn't set up yet — add your Google client IDs (see README).");
  }

  // Reach the native @capgo/capacitor-social-login plugin (registered as
  // "SocialLogin") through Capacitor's bridge — the same way audioRoute/pickImage
  // reach their native plugins. Importing the package directly does NOT work: to
  // keep the web build from needing the native package it used a @vite-ignore
  // dynamic import, which then isn't bundled and can't resolve at runtime in the
  // WebView — the cause of the "only available in the Tentacle app" error.
  const { registerPlugin } = await import("@capacitor/core");
  const SocialLogin = registerPlugin<{
    initialize: (opts: unknown) => Promise<void>;
    login: (opts: unknown) => Promise<unknown>;
  }>("SocialLogin");

  if (!initialized) {
    // mode "online" makes the plugin return a Google ID token (offline mode returns
    // only a serverAuthCode). iOSServerClientId = the Web client id: it makes the ID
    // token's audience the Web/"server" client, which is what the backend verifies
    // (the server accepts either configured id, so this stays robust if it's unset).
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
