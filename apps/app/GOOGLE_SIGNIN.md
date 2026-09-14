# Enabling Google Sign-In — complete setup guide

The **code is already wired end-to-end** — the "Continue with Google" button
(`onboarding/Welcome.tsx`) calls `signInWithGoogle()` (`src/state/googleSignIn.ts`),
which hands off to the native Google SDK, gets a Google **ID token**, and POSTs it to
`/community/oauth/google`, which verifies it and find-or-creates the account. What's
left is entirely **credentials + native config that only you can create** in your own
Google account. Until then the button is not offered at all (`isGoogleSignInAvailable()`
answers false without the ids a platform needs) — nothing breaks, password sign-up is
unaffected.

**The app/bundle id is `com.tentacle.app`** (from `capacitor.config.ts` — the single
source of truth; use this exact value everywhere below).

There are **7 steps** across 3 places: Google Cloud Console (1–2), the app repo (3–5),
and the server (6), then rebuild/deploy (7).

---

## How it fits together (read this once)

```
 iPhone (native Google SDK)                 Your API server
 ─────────────────────────                  ───────────────
 tap "Continue with Google"
   → Google login sheet
   → returns a signed ID token  ──POST /community/oauth/google──▶ verify signature
     (a JWT; aud = your client id)          (google-auth lib)     + audience + issuer
                                                                   → find/create account
                                            ◀──── { token, user } ─── issue session
```

Two OAuth client IDs are involved:
- **iOS client** — identifies the app to Google on the device (drives the login sheet
  + the URL-scheme redirect back into the app).
- **Web client** — used as the ID token's **audience** (`aud`) so your **server** can
  verify it. The app sets it as `iOSServerClientId`; the server lists it in
  `TENTACLE_GOOGLE_CLIENT_IDS`. You configure **both** ids on the server so it accepts
  the token whichever audience it carries.

---

## Step 1 — Google Cloud project + OAuth consent screen

1. Go to <https://console.cloud.google.com> → top bar → **Select a project → New
   Project** (name it e.g. "Tentacle"). Select it.
2. **APIs & Services → OAuth consent screen** (or **Google Auth Platform → Branding**):
   - **User type: External** → Create.
   - **App name:** Tentacle. **User support email:** `support@jointentacle.com`.
   - **App logo** (optional), **App domain** (optional): Home `https://jointentacle.com`,
     **Privacy policy** `https://jointentacle.com/privacy.html`, **Terms**
     `https://jointentacle.com/terms.html`.
   - **Developer contact email:** your email. Save.
3. **Scopes:** add only the non-sensitive **`.../auth/userinfo.email`** and
   **`.../auth/userinfo.profile`** (and `openid`). These need **no Google review**.
4. **Publishing status:** while it says **"Testing"**, only accounts you add under
   **Test users** can sign in. For yourself/testers that's fine — add your Google
   account as a test user. For a public launch, click **Publish app** (with only
   email/profile scopes, no verification/review is required).

## Step 2 — Create the two OAuth client IDs

**APIs & Services → Credentials → Create credentials → OAuth client ID**, twice:

**A) iOS client**
- Application type: **iOS**
- Name: "Tentacle iOS"
- **Bundle ID:** `com.tentacle.app`
- Create. Copy the **Client ID** (looks like `1234567890-abcdef.apps.googleusercontent.com`).
- Its **reversed** form is the dotted-segments reversed:
  `com.googleusercontent.apps.1234567890-abcdef`. (Google also shows this as the
  "iOS URL scheme" on the client's detail page — copy it from there to be safe.)
- iOS clients have **no client secret** (native apps use PKCE) — that's expected.

**B) Web application client**
- Application type: **Web application**
- Name: "Tentacle server (token audience)"
- You do **not** need to add redirect URIs for this flow (the server only *verifies*
  tokens; it doesn't run a browser redirect).
- Create. Copy the **Client ID**. (Ignore the client secret — unused here.)

You now have **two** ids ending in `.apps.googleusercontent.com`: an **iOS** one and a
**Web** one, plus the iOS **reversed** id.

**C) Android client — only if you ship the Android build**
- Application type: **Android**
- Name: "Tentacle Android"
- **Package name:** `com.tentacle.app`
- **SHA-1 certificate fingerprint:** of the signing key the build uses. For a debug
  build: `keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey
  -storepass android | grep SHA1`; for release, the same against your release keystore
  (and the Play App Signing key's SHA-1 from the Play Console, if you use it). Add one
  Android client per fingerprint.
- Create. Nothing from this client goes in `.env`: Google matches the app by package
  name + fingerprint, and the plugin's Android side signs in with the **Web** client id
  (`VITE_GOOGLE_WEB_CLIENT_ID`) as the token audience. **On Android the Web id is
  required** — the plugin rejects `initialize` without it, so an Android build without
  the Web id does not offer the button at all rather than showing one that fails (and a
  tap that reaches the flow anyway is refused with a set-up message). Without an Android
  client for the build's fingerprint, the Google sheet opens and then fails with
  `DEVELOPER_ERROR` / error 10.

## Step 3 — Install the native plugin + sync

```bash
cd apps/app
npm i @capgo/capacitor-social-login
npm run sync        # build + cap sync + the two patches the sync drops (README ▸ notes)
```

> The package is **`@capgo/capacitor-social-login`** (the maintained plugin; the old
> `@capacitor-community/social-login` name does not exist on npm). `googleSignIn.ts`
> already imports this exact name by dynamic import, so no code change is needed — but
> the app must be rebuilt + synced after installing so the native pod is present.
> Installing it also changes `package.json`/`package-lock.json` (share those on
> **`infra`**); the `cap sync` native churn stays local per your clone.

## Step 4 — Add the iOS URL scheme to Info.plist

The native SDK returns to the app via a URL scheme = your **reversed iOS client id**.
Edit **`apps/app/ios/App/App/Info.plist`** and add, just before the final `</dict>`:

```xml
<key>CFBundleURLTypes</key>
<array>
  <dict>
    <key>CFBundleURLSchemes</key>
    <array>
      <string>com.googleusercontent.apps.1234567890-abcdef</string>
    </array>
  </dict>
</array>
```

Replace the string with **your** reversed iOS client id — it **must start with**
`com.googleusercontent.apps.`. (`Info.plist` is tracked, shared native source → this
edit belongs on **`infra`**.)

## Step 5 — Give the client the ids (build-time env)

The client reads the ids from Vite env at **build** time. In **`apps/app/.env`**
(gitignored; copy from `.env.example`) add and then rebuild:

```
VITE_GOOGLE_IOS_CLIENT_ID=1234567890-abcdef.apps.googleusercontent.com
VITE_GOOGLE_WEB_CLIENT_ID=0987654321-uvwxyz.apps.googleusercontent.com
```

- iOS id → the plugin's `iOSClientId`. Web id → `webClientId` + `iOSServerClientId`
  (the token audience). Both are wired already in `googleSignIn.ts`.
- Leaving `VITE_GOOGLE_IOS_CLIENT_ID` empty hides the button on every platform (no
  crash). On **Android** the Web id is what the plugin signs in with, so leaving
  `VITE_GOOGLE_WEB_CLIENT_ID` empty hides the button there too (Step 2C); iOS still
  offers it on the iOS id alone.

## Step 6 — Tell the server which token audiences to trust

On the **API server**, set (comma-separated — include **both** ids so verification
succeeds whichever audience the token carries):

```
TENTACLE_GOOGLE_CLIENT_IDS=1234567890-abcdef.apps.googleusercontent.com,0987654321-uvwxyz.apps.googleusercontent.com
```

The server also needs the `google-auth` Python package (already in
`apps/server/requirements.txt`). With `TENTACLE_GOOGLE_CLIENT_IDS` unset the endpoint
returns a clean **503 "not configured"** and password sign-up still works.

## Step 7 — Rebuild + deploy

```bash
cd apps/app
npm run sync        # build + cap sync + the two patches the sync drops (README ▸ notes)
# then deploy to the device (repo script): apps/app/scripts/deploy-device.sh
```

Rebuild the app **after** editing `.env` (Vite inlines env at build time). Restart the
server after setting `TENTACLE_GOOGLE_CLIENT_IDS`.

---

## Test checklist

1. Server has `TENTACLE_GOOGLE_CLIENT_IDS` set and was restarted.
2. App rebuilt after `.env` + plugin install + `cap sync ios`, deployed to the device.
3. Phone's **Settings → server address** points at that server (over HTTPS, or a
   LAN/Tailscale dev server).
4. Tap **Continue with Google** → Google sheet → pick your account (a **test user** if
   the consent screen is still in "Testing") → you land in the app, signed in.
5. New Google accounts go through profile-setup; returning ones go straight in.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Button says **"Google sign-in isn't set up yet"** | `VITE_GOOGLE_IOS_CLIENT_ID` empty in the build. Set `.env`, rebuild. |
| **"only available in the Tentacle app"** | You're on web/simulator without the native pod. Install the plugin, `cap sync ios`, run on a device. |
| Server **503 "isn't configured"** | `TENTACLE_GOOGLE_CLIENT_IDS` unset (or server not restarted). |
| Server **401 "invalid token"** | The token's `aud` isn't in `TENTACLE_GOOGLE_CLIENT_IDS`. Add **both** client ids; confirm the Web id matches `VITE_GOOGLE_WEB_CLIENT_ID`. |
| Google sheet opens then **immediately dismisses / can't return to app** | `Info.plist` URL scheme missing or wrong — it must be the **reversed** iOS client id and start with `com.googleusercontent.apps.`. |
| **"access blocked / app not verified"** or only your account works | Consent screen is in **Testing** — add the account under **Test users**, or **Publish** the app. |
| Sign-in works but **409 / duplicate account** | An existing password account already uses that Google email — the server links them by verified email; check the account already exists. |

See `googleSignIn.ts` (client bridge) and `apps/server/app/community/google_oauth.py`
(token verification) for the exact behavior.
