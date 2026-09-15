# CLAUDE.md — Tentacle working agreement

**Read this before any code work.** Tentacle organizes work into one long-lived git branch
per app section. Follow this process every session.

## AWS — ask first, explain every command

The user is learning AWS and wants to stay in control of the account. For **any** AWS-touching
action (`aws` CLI, CloudFormation deploys, SDK calls, console instructions):

- **Before running it, show the command and explain in plain language what it does and why** —
  one short line per command is enough.
- **Wait for the user's go-ahead** before executing anything that creates, changes, or deletes
  AWS resources. Read-only inspection (`list`/`describe`/`get`/`ls`, `sts get-caller-identity`,
  `validate-template`) may run without asking, but still say what it's checking.
- Destructive actions (delete/replace a bucket, distribution, stack, database) are **always**
  proposed first and run by the user or only after an explicit yes — never inferred.
- Infra is code: changes go through `infra/aws/*.yaml` (CloudFormation) on the `infra` branch,
  not ad-hoc console/CLI edits. Local CLI auth: `aws sso login --profile tentacle`.

## Server redeploys — the pending queue

Merging a server/infra PR does **not** make it live — the hosted API + AWS stacks are
redeployed by Ken's collaborator, on their machine. The handoff is
**[`apps/server/PENDING_DEPLOYS.md`](apps/server/PENDING_DEPLOYS.md)**:

- **Redeploying (collaborator side):** work through that file — it lists every stack update,
  DB migration, and image roll that's merged but not yet live, each with a read-only verify
  probe. Tick off what you ship. `GET /v1/health` reports the `sha` the live server was built
  from, so `git log <sha>..origin/main -- apps/server infra/aws` is always the true pending list.
- **Merging a PR that touches `apps/server/` or `infra/aws/` (Ken's side):** add a one-line
  entry to that file's Queue (what, commit/PR, verify probe) as part of the change — that's how
  the collaborator finds out it exists.

## How work reaches `main`

- Each section has its own branch (see map). Do feature work **on that branch** — never commit
  features straight to `main`.
- **Never create a new branch for committed work — commit to the existing section branch from
  the map and PR through it.** No `worktree-*`, topic, or feature branches for delivery; tooling /
  meta (incl. this file) goes on `infra`. The only exception is a genuinely new *section* (a bare
  section name added to the map), which is rare. If a section branch is checked out in another
  worktree, add your commit onto its `origin/<section>` tip and push that — do **not** fork a new branch.
  This is **enforced**: the `git-guardrails` PreToolUse hook blocks any `git push` that would *create*
  a new remote branch on GitHub (or *delete* an existing one) — pick an existing branch from the map
  instead. For a genuinely new section, re-run the push once with `TENTACLE_ALLOW_GIT=1` to confirm.
- Make **small commits**, each with a **concise imperative message**.
- At the end of the day, **push** every section branch that received new commits, open its PR,
  and **merge the PR yourself once CI is green**. `main` still moves **only** through PR merges —
  never a direct push (the `git-guardrails` hook blocks pushes to `main`).
- `gh` **is** authenticated on Ken's Mac (as `29ken`), so after pushing, **open and merge the PR
  yourself**:

  ```bash
  gh pr create --base main --head <section>
  gh pr checks <number> --watch        # wait for CI (runs on every PR to main)
  gh pr merge <number> --merge         # merge commit — matches the repo's history
  ```

  Merge rules:
  - **Only merge green.** A failing or errored check means fix and re-push — never merge red,
    never `--admin`. (CI flakes on the contended self-hosted runner do happen — re-run the
    check once before assuming your change broke it.)
  - **Merge commits only** (`--merge`) — never `--squash` or `--rebase`; the history is merge
    commits and squashing would strand section branches.
  - **Never `--delete-branch`** — section branches are long-lived and get reused.
  - If Ken said he wants to look at something before it lands, leave that PR open for him.

## Section → branch map

| Section    | Branch      | Code area (under `apps/app/src/` unless noted)                   |
|------------|-------------|------------------------------------------------------------------|
| Library    | `library`   | `library/`, `omr/`                                               |
| Profile    | `account-security` | `account/` (profile picture, account/data sync)          |
| Community  | `community` | `community/`, `classroom/`, `apps/server/app/community/`          |
| Karaoke    | `karaoke`   | `karaoke/`, `live/`, `scoring/`, `audio/`                       |
| UI / theme | `ui-theme`  | `ui/`, `styles.css`, `state/useTheme.ts`, `onboarding/`, skins/appearance |
| Tuner      | `tuner`     | `tuner/`, `pitch/`                                               |
| Metronome  | `metronome` | `metronome/`                                                     |
| Practice   | `practice`  | `practice/`, `scales/`, `quests/`, `history/`                   |
| Studio     | `studio`    | `studio/`, `lessons/`, `state/useStudio*`, `state/studioTime*`, `state/lessons.ts`, `apps/server/app/lessons/` (lesson recorder → transcribe → summarize rides on Studio) |
| Home       | `home`      | `home/`                                                          |
| Settings   | `settings`  | `settings/`                                                      |
| Analytics  | `analytics` | `analytics/`, `state/useAnalyticsPrefs.ts`, `apps/server/app/analytics/` (first-party product analytics) |
| Student model | `student-model` | `apps/server/app/student/` (Student Model core: sessions, skill estimates, engine interfaces, `/student/*` API) |
| Infra      | `infra`     | *intentional* native source (Info.plist/manifest/icons), tooling, deps — **not** per-machine Xcode/`cap sync` churn (see below) |

- Branch names are the **bare section name**; the section branches above are **long-lived** —
  reused next time that section changes, not deleted after a merge.
- **Only the section branches are long-lived.** Topic / feature / `worktree-*` branches (anything
  not a section in the table above) are **deleted once their PR merges** — their work is in `main`,
  so keeping them only grows clutter. Steady state on the remote is *these sections + `main`*.
- `infra` is the catch-all for *intentional* native source + tooling/deps changes; per-machine
  Xcode signing and `cap sync` churn stay **local per clone** (see "Native iOS / Xcode").
- The list is a starting set, not a ceiling — a genuinely new section gets a new bare-named branch
  (that's how `studio` was added). But fold sub-features into the closest existing section rather
  than spawning a branch (e.g. `classroom/` rides on `community`, `onboarding/` on `ui-theme`,
  `lessons/` — the lesson recorder/transcriber/summarizer — rides on `studio`).
- **Name collisions:** if a bare name would clash with an existing `<section>/<topic>` remote
  branch, suffix it. The UI section uses **`ui-theme`** (not bare `ui`) to avoid ever colliding
  with a `ui/<topic>` namespace.

## Daily routine

**Start** — decide which section you're touching, then:

```bash
git fetch --all --prune
git switch <section>                  # if the branch already exists (local or origin)
# …or, if it does not exist yet:
git switch -c <section> origin/main
```

Before adding to an **existing** branch, check what's already applied so you build on it (the user
asked for this explicitly):

```bash
git log --oneline main..<section>             # commits on the branch not yet on main
git log --oneline origin/<section>..<section> # local commits not yet pushed
```

**Pull / stay in sync** — after PRs merge (yours or the user's), refresh local `main` and replay your
section branch on top so you keep building on the latest:

```bash
git switch main && git pull --ff-only         # fast-forward local main to the merged origin/main
git switch <section> && git rebase main        # replay your section work on top (or: git merge main)
```

**While working** — commit in small steps; concise, imperative messages, optionally section-scoped:

```bash
git commit -m "ui: add gradient skin"
git commit -m "community: fix feed pagination"
```

**Push** — `git push -u origin <section>` (never force-push a shared branch).

**End of day** — for **every** section branch that received commits not yet on `main`, push it:

```bash
for b in $(git for-each-ref --format='%(refname:short)' refs/heads); do
  [ "$b" = main ] && continue
  if [ -n "$(git log --oneline main..$b)" ]; then git push -u origin "$b"; fi
done
```

Then open a PR for each pushed branch, merge each once its checks pass (see "How work reaches
`main`"), and report what merged — branch, PR number, commit summaries. **Never push directly
to `main`** — it only moves through PR merges.

## Rules

- **One section per branch.** Never mix two sections in a single commit. If a change spans sections,
  split it into per-branch commits.
- **Concise commit messages** — imperative, ~50 chars, optional `section:` scope.
- **Don't commit runtime/generated artifacts** — root `*.patch` files, build output, and
  `apps/server/_community/community.db` (commit the db only when you intend to reseed it).
- **Native source you intend to share** (Info.plist keys, `AndroidManifest.xml`, icons,
  `capacitor.config.ts`) → `infra`. **Per-machine Xcode signing and `cap sync` churn stay local —
  never commit them** (see "Native iOS / Xcode — keep your own per clone").

## Native iOS / Xcode — keep your own per clone

The Xcode/native project is **per-machine**, so each clone (yours or Claude's) keeps and manages its
own copy instead of sharing it across clones. Treat these as **local-only — do not commit them to
shared branches**:

- **Signing & Xcode state** — development team, provisioning profile, scheme/run settings, and
  everything under `ios/DerivedData/` (already git-ignored).
- **`npx cap sync` regenerated churn** — `ios/App/App.xcodeproj/project.pbxproj`,
  `ios/App/CapApp-SPM/Package.swift`, `android/app/capacitor.build.gradle`,
  `android/capacitor.settings.gradle`,
  `android/app/src/main/assets/capacitor.plugins.json`, and the
  `android/capacitor-cordova-android-plugins/` folder. These are derived from `package.json` +
  installed plugins, not hand-authored, and differ per machine/plugin-version. A stale
  `CapApp-SPM/Package.swift` is the nastiest of them: a missing plugin is not a build error
  (`registerPlugin()` returns a proxy that only rejects when called), so the app just loses
  Filesystem, SecureStorage, push and the share-in routes at runtime.

**After cloning**, regenerate native state locally rather than expecting a teammate's to match, then
set your own signing team in Xcode:

```bash
npm install
npm run build && npx cap sync ios        # and: npx cap sync android
node apps/app/scripts/ios-alternate-icons.mjs   # every sync drops these settings; see below
node apps/app/scripts/ios-localized-plist.mjs   # …and the translated permission prompts
# wire the two per-clone Xcode targets: apps/app/ios/App/ShareExtension/SETUP.md
# open apps/app/ios/App/App.xcodeproj → set YOUR signing team → Run
```

Three things the sync will not do for you, all of which fail *silently* — a clean build, no
error, just a feature that isn't there:

- **The alternate app icon.** The Deep skin's icon has to be compiled into the binary, and the
  two build settings that do it live in the regenerated `project.pbxproj`, so every sync drops
  them. `scripts/ios-alternate-icons.mjs` re-applies them; `npm run ios` and `npm run sync`
  already run it, a hand-rolled `cap sync` does not. Miss it and `setAlternateIconName` fails,
  which `src/skins/appIcon.ts` swallows on purpose so the skin still changes — leaving the
  default icon on the home screen with nothing to connect it to the missed step.
- **The translated permission prompts.** iOS takes the microphone/camera/photo alert text from
  `App/<lang>.lproj/InfoPlist.strings` — tracked, eight languages — but only if the project
  lists them, and that list lives in the same regenerated `project.pbxproj`.
  `scripts/ios-localized-plist.mjs` re-wires it; the same npm scripts run it. Miss it and every
  locale is asked in English, including the third-party-transcription and teacher-reporting
  disclosure the consent rests on.
- **The Share Extension and TentacleWidget targets.** Their sources are tracked, but `cap sync`
  regenerates the project's *targets* from the plugin list and knows nothing about either, so a
  fresh clone builds an app that is absent from the share sheet and has no widget.
  `apps/app/ios/App/ShareExtension/SETUP.md` wires both in, once per clone.

Leave the resulting file changes **uncommitted** — they're yours. Most of the regenerated paths are
**git-ignored** (in `.gitignore`), so they never show up to commit:
`ios/App/App.xcodeproj/project.pbxproj`, `ios/App/CapApp-SPM/Package.swift`,
`android/app/capacitor.build.gradle`,
`android/capacitor.settings.gradle`, `android/app/src/main/assets/capacitor.plugins.json`,
`android/app/src/main/res/xml/config.xml`, and `android/capacitor-cordova-android-plugins/`.

**One exception, and it does show up to commit:**
`ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`. It is
**tracked on purpose** — it is the lockfile for the two *remote* Swift packages Capacitor pulls
(`capacitor-swift-pm`, `ion-ios-camera`), pinned to exact revisions, and it is the only record of
which ones a build used. `cap sync` re-resolves and rewrites it, so after a routine sync it will
sit in `git status` carrying nothing but your machine's re-resolution: **revert it**
(`git checkout -- <that path>`) rather than letting `git add -A` sweep it into a feature commit.
`scripts/deploy-device.sh` already snapshots and restores it around its own sync for this reason.
Commit a change to it only when the plugin set genuinely moved and you mean to move the pins —
and then on `infra`, like any other intentional native source.

What **stays tracked** (intentional, shared native source) is `App/Info.plist`,
`AndroidManifest.xml`, app icons, and `capacitor.config.ts` — which is also the **single source of
truth for the app/bundle id (`com.tentacle.app`)**; never hardcode the id elsewhere. Because the
Xcode project (`project.pbxproj`) and the SPM manifest (`CapApp-SPM/Package.swift`) are
git-ignored, a **fresh clone has no Xcode project and no plugin list until they're
regenerated** — run `npx cap sync ios` (and if the project is absent, `npx cap add ios`) before
opening Xcode.

### Deploying to a physical device

**A device deploy is a working-tree build, not a git operation.** The build bundles whatever source
is sitting on disk in the **main checkout** (`src` → `npm run build` → `dist` → `npx cap sync ios` →
`ios/App/App/public` → `xcodebuild` → `App.app`). It reads *files*, not commits — so deploying needs
the feature's files **present in the main checkout**, e.g. `git checkout <branch> -- <files>`, build,
then revert. It must **not** commit to `main` (forbidden — features reach `main` only via your PR
merge) and it **never pushes**. Only the main checkout has a buildable, signed Xcode project, so you
cannot `xcodebuild` from a `.claude/worktrees/` checkout.

**Deploys clobber each other — coordinate.** The phone has one install slot per bundle id, so
`xcrun devicectl device install` *replaces* whatever was there: **last deploy wins**. And the build
only contains what's in the main checkout at build time (your overlaid feature + `main` + any stray
WIP) — **not** features living in other agents' worktrees. So don't deploy while another agent might
be (`ps aux | grep xcodebuild` first), and if you need several in-flight features on the device at
once, build **one** app from a tree that stacks them all. Always restore the main checkout exactly
afterwards (revert your overlay; put back any WIP that `cap sync` rewrote, e.g. `CapApp-SPM/Package.swift`).

## Worktrees

Worktrees under `.claude/worktrees/` are fine for **isolation** (parallel jobs, a clean checkout).
But the **branch you commit to must be an existing section branch from the map** — do **not** create
a new `worktree-*` / topic branch for committed work and PR from it. If you isolate in a worktree,
base it on (or reset it to) the section branch and push *that section branch*; PRs go through
the existing section branches, never a one-off branch. (Pre-existing `worktree-*` branches on the
remote predate this rule — don't add more.)

## Quick reference

```bash
git fetch --all --prune
git switch -c <section> origin/main          # new section branch
git switch <section>                         # existing section branch
git add <paths> && git commit -m "<section>: <concise change>"
git push -u origin <section>                 # push the section branch
gh pr create --base main --head <section>    # open the PR
gh pr checks <n> --watch                     # wait for CI
gh pr merge <n> --merge                      # merge once green (merge commit, no --delete-branch)
```
