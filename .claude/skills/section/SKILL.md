---
name: section
description: Use at the START of any code change in the Tentacle app to pick the correct section branch and run the section-branch git routine (fetch / switch / pre-work check / small commits / push — never merge to main). Encodes the file-area→branch map and rules from CLAUDE.md so they don't have to be re-read each session.
---

# Tentacle section-branch workflow

Tentacle keeps **one long-lived branch per app section**. Feature work goes on that branch — never straight to `main`. You push; the **user** opens and merges PRs on GitHub. (`gh` is not authenticated — use plain `git push`.)

## 1. Pick the branch from the files you're touching

| If you're editing…                                                  | Section / branch |
|---------------------------------------------------------------------|------------------|
| `apps/app/src/library/`                                             | `library`        |
| `apps/app/src/account/` (profile pic, account/data sync)            | `profile`        |
| `apps/app/src/community/`, `apps/server/_community/`                | `community`      |
| `apps/app/src/{karaoke,live,compare,scoring}/`                      | `karaoke`        |
| `apps/app/src/ui/`, `styles.css`, `state/useTheme.ts`, skins        | `ui-theme`       |
| `apps/app/src/{tuner,pitch}/`                                       | `tuner`          |
| `apps/app/src/metronome/`                                           | `metronome`      |
| `apps/app/src/{practice,scales,quests,history}/`                    | `practice`       |
| `apps/app/src/home/`                                                | `home`           |
| `apps/app/src/settings/`                                            | `settings`       |
| `apps/server/app/student/` (Student Model core + `/student/*` API)  | `student-model`  |
| Intentional native source (Info.plist, manifest, icons), deps/tooling | `infra`        |

- Branch name = **bare section name**. UI uses **`ui-theme`** (not `ui` — it collides with the `ui/*` remote namespace).
- A change spanning two sections → **split into per-branch commits**. Never mix two sections in one commit.

## 2. Start / stay in sync
```bash
git fetch --all --prune
git switch <section>                 # existing branch (local or origin)…
git switch -c <section> origin/main  # …or create from main if it doesn't exist yet
# build on what's already applied:
git log --oneline main..<section>             # commits on the branch not yet on main
git log --oneline origin/<section>..<section> # local commits not yet pushed
```
After the user merges a PR, refresh and replay:
```bash
git switch main && git pull --ff-only
git switch <section> && git rebase main        # or: git merge main
```

## 3. Commit — small, imperative, ~50 chars, optional `section:` scope
```bash
git commit -m "ui: add gradient skin"
git commit -m "community: fix feed pagination"
```

## 4. Push — never merge to main yourself
```bash
git push -u origin <section>      # never force-push a shared branch
```
**End of day:** push every section branch with commits not yet on `main`, then report each branch + its commit summaries so the user can open the PRs.

## Never commit (the git guardrail hook also hard-blocks these)
- `apps/server/_community/community.db` — runtime db; only on an intentional reseed.
- Per-machine Xcode/cap-sync churn: `App.xcodeproj/project.pbxproj`, `capacitor.build.gradle`, `capacitor.settings.gradle`, `capacitor.plugins.json`, `capacitor-cordova-android-plugins/`. These regenerate from `package.json` + plugins; keep them local per clone.
- Root `*.patch` files and build output.
