# Tentacle

Karaoke for violin & string instruments — play along to backing tracks with scrolling notation,
live cents-accurate intonation/rhythm scoring, a tuner, practice drills, sheet-music (image/PDF)
→ MusicXML conversion, and scoring against a professional recording.

## Monorepo layout

```
apps/app       React + TypeScript + Vite — shared client (web → Capacitor mobile, Tauri desktop)
apps/server    FastAPI backend — OMR pipeline + audio comparison (heavy/off-device work only)
packages/content  Built-in starter library (MusicXML + backing tracks + manifest)
```

Tooling note: the plan specifies pnpm workspaces; this scaffold uses **npm workspaces**
(equivalent) because pnpm wasn't available in the bootstrap environment. Switching later is
a drop-in change.

## Develop

```bash
# Frontend (web)
npm install
npm run dev          # Vite dev server for apps/app
npm run build        # production build
npm run typecheck

# Backend
cd apps/server
./run.sh             # creates .venv, installs deps, runs uvicorn on :8000
```

The client talks to the server at `http://localhost:8000` by default
(override via `VITE_API_BASE_URL`).

## Mobile (iOS + Android via Capacitor)

The same React/TypeScript app ships as native iOS and Android apps via
[Capacitor](https://capacitorjs.com). The UI is **Material 3** (color roles, type scale, shape,
elevation, a bottom navigation bar) and renders identically on both platforms.

```bash
# from the repo root
npm run build            # build the web app into apps/app/dist
npm run ios              # build + sync + open the Xcode project
npm run android          # build + sync + open the Android Studio project
npm run sync             # just copy the latest web build into both native projects
```

`npm run ios` opens `apps/app/ios/App/App.xcodeproj` in Xcode — pick a simulator (or your device
+ a signing team) and Run. The project compiles as-is (verified with `xcodebuild`). Android needs
Android Studio + SDK installed; `npm run android` opens `apps/app/android/`.

- **Mic permission** is declared for both: iOS `NSMicrophoneUsageDescription` (Info.plist) and
  Android `RECORD_AUDIO` (AndroidManifest). The tuner/practice/play features run fully on-device.
- **Backend features** (Score / OMR) call `http://localhost:8000`. That works in the iOS simulator
  (shares the host network); on a real device set `VITE_API_BASE_URL` to your machine's LAN IP and
  rebuild, or use Capacitor live-reload by setting `server.url` in `capacitor.config.ts`.
- The `ios/` and `android/` projects are committed (they hold the Info.plist / manifest / icons);
  their build outputs are git-ignored.
