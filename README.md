# Tentacle

**Real-time, cents-accurate intonation feedback for violin & strings — scored across whole
pieces, bar by bar.** Play along to scrolling notation and see exactly which notes ran sharp
or flat (and by how many cents), which measures keep costing you, and whether your pitch is
trending toward center — the feedback loop a mirror and a metronome can't give you.

Around that core: live play-along with a metronome and synth melody guide, deep-analysis
reports on recorded takes (tendency, weakest bars, practice plan), a tuner with a
just-intonation drone mode, guided scale routines, practice history/streaks/quests,
and a lesson recorder that transcribes (multilingual) and summarizes your teacher's
lesson. Bringing your own music is here today: import a MusicXML/`.mxl` file and it becomes a
gradeable piece, or import a PDF — or photograph the pages with the in-app scanner — and read
it in the annotating sheet reader. What was removed from `main` is **optical music
recognition** (turning a sheet *photo* into notation you can be graded against); that is
parked in [`docs/future/OMR.md`](docs/future/OMR.md). Scanning still produces a readable,
annotatable PDF — it just doesn't produce notes.

## Git workflow

Work is organized into **one long-lived git branch per app section**. Make small, concisely-messaged
commits on the relevant section branch — never straight to `main` — and at day's end push each
changed branch so it can be reviewed and merged via PR. Claude follows the full process (start-of-day
branch checks, commit style, end-of-day push) in [`CLAUDE.md`](./CLAUDE.md).

| Section | Branch | Code area (under `apps/app/src/` unless noted) |
|---------|--------|------------------------------------------------|
| Library | `library` | `library/`, `omr/` |
| Profile | `account-security` | `account/` |
| Community | `community` | `community/`, `classroom/`, `apps/server/app/community/` |
| Karaoke | `karaoke` | `karaoke/`, `live/`, `compare/`, `scoring/`, `audio/` |
| UI / theme | `ui-theme` | `ui/`, `styles.css`, `state/useTheme.ts`, `onboarding/`, skins |
| Tuner | `tuner` | `tuner/`, `pitch/` |
| Metronome | `metronome` | `metronome/` |
| Practice | `practice` | `practice/`, `scales/`, `quests/`, `history/` |
| Studio | `studio` | `studio/`, `lessons/`, studio state hooks, `apps/server/app/lessons/` |
| Home | `home` | `home/` |
| Settings | `settings` | `settings/` |
| Analytics | `analytics` | `analytics/`, `state/useAnalyticsPrefs.ts`, `apps/server/app/analytics/` |
| Student model | `student-model` | `apps/server/app/student/` (sessions, skill estimates, `/student/*`) |
| Infra | `infra` | native/Capacitor build config (`android/**`, `ios/**`), tooling |

Section branches are long-lived; topic/feature/`worktree-*` branches are deleted once their PR merges.

## Monorepo layout

```
apps/app       React + TypeScript + Vite — shared client (web → Capacitor iOS/Android)
apps/server    FastAPI backend — deep analysis + audio comparison + note timelines (heavy/off-device work only)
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
  Android `RECORD_AUDIO` (AndroidManifest). The tuner, practice drills, pitch detection and the
  **real-time intonation grading run on-device**; play-along fetches a piece's note timeline from
  the server once, then caches it (`state/scoreCache.ts`) so the piece replays and grades **offline**
  on every subsequent visit. The initial timeline fetch (and the optional deep post-take report) are
  the only server round-trips in the play loop.
- **Backend features** (Score / deep analysis / library) call `http://localhost:8000`. That works in the iOS simulator
  (shares the host network); on a real device set `VITE_API_BASE_URL` to your machine's LAN IP and
  rebuild, or use Capacitor live-reload by setting `server.url` in `capacitor.config.ts`.
- The native **source** is tracked — `Info.plist`, `AndroidManifest.xml`, app icons, and
  `capacitor.config.ts` (the source of truth for the bundle id, `com.tentacle.app`). The Xcode
  project (`project.pbxproj`) and generated Capacitor config are **git-ignored / per-clone** —
  regenerate them locally with `npx cap sync ios` after cloning. Build outputs are git-ignored too.

## Deploy to a physical iPhone (from the command line)

Reproducible device install without the Xcode UI. Bundle id is `com.tentacle.app` (from
`capacitor.config.ts`). Signing is **per-clone** — open the project in Xcode and set your own
development team (automatic signing). If the Xcode project is absent on a fresh clone, regenerate
it first: `npm run build && npx cap sync ios` (or `npx cap add ios`).

```bash
cd apps/app

# 1. Find the connected device's IDs
xcrun xctrace list devices     # "== Devices ==" → e.g. Ken (18.7.9) (00008020-000454C90202002E)
xcrun devicectl list devices   # the coredevice "Identifier" used for install/launch

# 2. Build the web app and sync it into the native iOS project
npm run build
npx cap sync ios               # copies dist/ AND wires up native plugins (camera/haptics/…)

# 3. Build + sign for the device (Debug)
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'platform=iOS,id=<UDID-from-xctrace>' \
  -derivedDataPath ios/DerivedData -allowProvisioningUpdates build

# 4. Install + launch (use the devicectl identifier, not the UDID)
APP=ios/DerivedData/Build/Products/Debug-iphoneos/App.app
xcrun devicectl device install app   --device <coredevice-id> "$APP"
xcrun devicectl device process launch --device <coredevice-id> com.tentacle.app
```

Notes:
- Phone must be unlocked, paired ("trust this computer"), with Developer Mode on.
- Always `npm run build` **then** `npx cap sync ios` — skipping sync ships a stale UI.
- A Debug build runs standalone once installed; re-sign/reinstall when the dev profile expires.
- After adding a Capacitor plugin (e.g. `@capacitor/camera`), `cap sync` registers it and you
  must add the matching `NS…UsageDescription` keys to `ios/App/App/Info.plist`.

## Getting parallel worktree work into the build

Feature work often lives in separate git worktrees under `.claude/worktrees/` for isolation.
**Xcode only builds the main checkout**, so anything sitting in a worktree never reaches the
device until its files are on disk here.

Committed work goes to the **section branch** the file area maps to (see the table above) —
never a `worktree-*` or topic branch, and `main` moves only through a merged PR. The
`git-guardrails` hook blocks both mistakes:

```bash
cd .claude/worktrees/<name>                 # commit onto the EXISTING section branch
git add -p && git commit -m "<section>: <concise change>"
git push -u origin <section>
gh pr create --base main --head <section>   # then merge it yourself once CI is green
```

To put an in-flight feature on the device **before** it merges, overlay its files into the main
checkout rather than moving branches:

```bash
git checkout <section> -- apps/app/src/<area>   # overlay the feature's files
cd apps/app && npm install && npm run build && npm test
# …then the device-deploy steps above…
git checkout HEAD -- apps/app/src/<area>        # put the checkout back exactly as it was
```

If you need several in-flight features on the device at once, overlay them all into one build.
Conflict hotspots when two features touch the same file: `styles.css`, `live/*`,
`home/HomeView.tsx`, `live/timeline.ts` — usually additive (keep both sides), but logic files
(`live/useLiveScore.ts`, `live/melodyPlayer.ts`) need their two features genuinely combined,
not just concatenated.
