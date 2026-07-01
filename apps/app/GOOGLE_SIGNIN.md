# Enabling Google Sign-In

The code is fully wired — client (`src/state/googleSignIn.ts` + the "Continue with
Google" button in `onboarding/Welcome.tsx`) and server (`/community/oauth/google`,
which verifies the Google ID token and find-or-creates the account). What's left is
**credentials + the native plugin**, which only you can create in your Google
account. Until these are set, the button stays visible but politely says Google
sign-in isn't set up yet — the app builds and runs fine.

## 1. Create OAuth client IDs (Google Cloud Console)

1. Go to <https://console.cloud.google.com> → create/select a project.
2. **APIs & Services → OAuth consent screen** → configure (External), add the app
   name, support email (`support@jointentacle.com`), and the privacy/terms links
   (`https://jointentacle.com/privacy.html`, `/terms.html`).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, twice:
   - **iOS** client — bundle id **`com.tentacle.app`**. Note its **client ID** and
     its **reversed client ID** (`com.googleusercontent.apps.xxxx…`).
   - **Web application** client — this is the token *audience* the server verifies.

## 2. Install the native plugin + sync

```bash
cd apps/app
npm i @capacitor-community/social-login
npm run build && npx cap sync ios
```

## 3. iOS URL scheme

In `apps/app/ios/App/App/Info.plist`, add the **reversed iOS client ID** as a URL
scheme under `CFBundleURLTypes`:

```xml
<key>CFBundleURLTypes</key>
<array>
  <dict>
    <key>CFBundleURLSchemes</key>
    <array>
      <string>com.googleusercontent.apps.YOUR-REVERSED-IOS-CLIENT-ID</string>
    </array>
  </dict>
</array>
```

(`Info.plist` is tracked/shared native source — this edit belongs on `infra`.)

## 4. Wire the client IDs (build-time env)

Put both IDs in `apps/app/.env` (gitignored; see `.env.example`) and rebuild:

```
VITE_GOOGLE_IOS_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
VITE_GOOGLE_WEB_CLIENT_ID=yyyyyyyy.apps.googleusercontent.com
```

## 5. Tell the server which audiences to trust

Set the SAME client IDs (comma-separated — the iOS one, plus the Web one) on the
API server:

```
TENTACLE_GOOGLE_CLIENT_IDS=xxxxxxxx.apps.googleusercontent.com,yyyyyyyy.apps.googleusercontent.com
```

The server also needs the `google-auth` Python package (already in
`apps/server/requirements.txt`). Without `TENTACLE_GOOGLE_CLIENT_IDS`, the endpoint
returns a clean "not configured" 503 and password sign-up still works.

## 6. Rebuild + deploy

`npm run build → npx cap sync ios → run on device`. The "Continue with Google"
button now completes the native flow and signs in.
