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
| Karaoke | `karaoke` | `karaoke/`, `live/`, `scoring/`, `audio/` |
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
apps/server    FastAPI backend — deep analysis + library search + note timelines (heavy/off-device work only)
packages/content  Built-in starter library (MusicXML + backing tracks + manifest)
```

Tooling note: the plan specifies pnpm workspaces; this scaffold uses **npm workspaces**
(equivalent) because pnpm wasn't available in the bootstrap environment. Switching later is
a drop-in change.

## Develop

You need **Node 22**, **Python 3.12**, **ffmpeg** and a local **PostgreSQL 16** before
any of this works.

- **Node 22** (`brew install node@22`). It is what CI runs and what `infra/runner/setup.sh`
  installs; vitest 5 and the Capacitor CLI both declare Node 22 as their floor, and CI
  refuses anything else. Node 20 left maintenance on 2026-04-30.
- **PostgreSQL 16** (`brew install postgresql@16 && brew services start postgresql@16`),
  then `createdb tentacle` and put its URL in `apps/server/.env` as `DATABASE_URL`
  (`apps/server/.env.example` shows the shape). The account, community, library, lessons,
  student-model and analytics routes all live on it; `/analyze` and `/scores` do not. It is
  not optional for anything with a sign-in: without a reachable database the server
  starts fine and every such request waits out the 90 s pool timeout before failing, with
  nothing in the response that says "no Postgres".
- **Python 3.12** (`brew install python@3.12`), not just "a python3". `requirements.txt`
  holds exact pins that were resolved as a wheels-only install for cp312 — the
  interpreter both the Docker image and CI run. On a newer interpreter a pin with no
  matching wheel falls back to a source build,
  and that surfaces as a compiler error deep inside a native package with nothing to say
  the version was the problem. `run.sh` builds its venv from `$PYTHON`, so
  `PYTHON=python3.12 ./run.sh` when 3.12 isn't your default `python3`. The version lives in
  one place, `apps/server/Dockerfile`'s `FROM` line; `infra/ci/python-version.sh` prints it.
- **ffmpeg** on `PATH`. It is what decodes the AAC/M4A the app records on iOS; without it
  every take from a phone comes back from `/analyze` as "couldn't read that recording",
  which is why the Dockerfile installs it into the image. `brew install ffmpeg`.

```bash
# Frontend (web)
npm install
npm run dev          # Vite dev server for apps/app
npm run build        # production build
npm run typecheck

# Backend
cd apps/server
./run.sh             # creates .venv, installs deps, runs uvicorn on :8000
                     # listens on 0.0.0.0 so a phone on the same Wi-Fi can reach it
                     # (Settings ▸ server override); HOST=127.0.0.1 ./run.sh to keep
                     # it on this machine. It refuses to bind the network at all while
                     # .env points at the production database.
```

**A dev build does not talk to your local server.** With `VITE_API_BASE_URL` unset the
client goes to the hosted API at `https://api.jointentacle.com/v1` — there is no localhost
fallback and no dev proxy — so `npm run dev` beside a running `./run.sh` sends sign-ups,
recordings and analytics events to **production** while your uvicorn logs nothing, and the
server change you are testing looks like it did nothing. To work against your own server,
copy `apps/app/.env.example` to `apps/app/.env` and set

```
VITE_API_BASE_URL=http://localhost:8000/v1
```

The `/v1` suffix is mandatory: the client appends only the route to this value. In-app
Settings ▸ server override does the same thing at runtime, without a rebuild.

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
- **Backend features** (Score / deep analysis / library) go to the hosted API,
  `https://api.jointentacle.com/v1`, unless the build says otherwise. To reach a server you are
  running, set `VITE_API_BASE_URL` (with its `/v1`) and rebuild: `http://localhost:8000/v1`
  works from the iOS simulator, which shares the host network, while a real device needs your
  machine's LAN IP. Capacitor live-reload (`server.url` in `capacitor.config.ts`) is the other
  way in.
- The native **source** is tracked — `Info.plist`, `AndroidManifest.xml`, app icons, and
  `capacitor.config.ts` (the source of truth for the bundle id, `com.tentacle.app`). The Xcode
  project (`project.pbxproj`) and generated Capacitor config are **git-ignored / per-clone** —
  regenerate them locally with `npx cap sync ios` after cloning. Build outputs are git-ignored too.
- **Two Xcode targets do not come back with the project**: the **Share Extension** (what puts
  Tentacle in the iOS share sheet) and **TentacleWidget** (the home-screen widgets). Their
  sources are tracked, but the targets that reference them live in the git-ignored
  `project.pbxproj`, and `cap sync` does not recreate targets. Nothing fails — the app builds
  and runs — the two features are simply absent, which is why the symptom (no Tentacle in the
  share sheet, no widget in the gallery) never points at its cause. Wire both in once per
  clone: [`apps/app/ios/App/ShareExtension/SETUP.md`](apps/app/ios/App/ShareExtension/SETUP.md).

## Deploy to a physical iPhone (from the command line)

Reproducible device install without the Xcode UI. Bundle id is `com.tentacle.app` (from
`capacitor.config.ts`). Signing is **per-clone** — open the project in Xcode and set your own
development team (automatic signing). If the Xcode project is absent on a fresh clone, regenerate
it first: `npm run build && npx cap sync ios` from `apps/app` (or `npx cap add ios` when the
platform folder itself is missing) — then step 2's icon patch below.

```bash
cd apps/app

# 1. Find the connected device's IDs
xcrun xctrace list devices     # "== Devices ==" → e.g. Ken (18.7.9) (00008020-000454C90202002E)
xcrun devicectl list devices   # the coredevice "Identifier" used for install/launch

# 2. Build the web app and sync it into the native iOS project
npm run build
npx cap sync ios               # copies dist/ AND wires up native plugins (camera/haptics/…)
node scripts/ios-alternate-icons.mjs   # put back what the sync just dropped (see notes)
node scripts/ios-localized-plist.mjs   # …and the translated permission prompts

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
- `npx cap sync` regenerates `project.pbxproj`, which drops the two build settings that compile
  the Deep skin's alternate app icon into the binary. `scripts/ios-alternate-icons.mjs` puts them
  back, and skipping it fails **silently**: the build succeeds, and `setAlternateIconName` just
  never moves the home-screen icon (`src/skins/appIcon.ts` swallows that so the skin still
  changes). `npm run ios` / `npm run sync` / `scripts/deploy-device.sh` all run it for you — only
  a hand-rolled sequence like this one has to.
- The same regenerated project also loses the `<lang>.lproj/InfoPlist.strings` entries that
  translate the permission alerts; `scripts/ios-localized-plist.mjs` puts those back, and the
  same three commands run it. Skip it and the alerts come up in English on every device.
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
