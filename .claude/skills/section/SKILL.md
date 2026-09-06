---
name: section
description: Use at the START of any code change in the Tentacle app to pick the correct section branch and run the section-branch git routine (fetch / switch / pre-work check / small commits / push / open + merge the PR). Encodes the file-area→branch map from CLAUDE.md so it doesn't have to be re-read each session.
---

# Tentacle section-branch workflow

Tentacle keeps **one long-lived branch per app section**. Feature work goes on that branch — never straight to `main`, and never on a new `worktree-*`/topic branch.

## 1. Pick the branch from the files you're touching

| If you're editing…                                                          | Section / branch |
|-----------------------------------------------------------------------------|------------------|
| `apps/app/src/{library,omr}/`                                                | `library`        |
| `apps/app/src/account/` (profile pic, account/data sync)                     | `account-security` |
| `apps/app/src/{community,classroom}/`                                        | `community`      |
| `apps/app/src/{karaoke,live,compare,scoring,audio}/`                         | `karaoke`        |
| `apps/app/src/ui/`, `styles.css`, `state/useTheme.ts`, `onboarding/`, skins  | `ui-theme`       |
| `apps/app/src/{tuner,pitch}/`                                                | `tuner`          |
| `apps/app/src/metronome/`                                                    | `metronome`      |
| `apps/app/src/{practice,scales,quests,history}/`                             | `practice`       |
| `apps/app/src/{studio,lessons}/`, `state/useStudio*`, `apps/server/app/lessons/` | `studio`     |
| `apps/app/src/home/`                                                         | `home`           |
| `apps/app/src/settings/`                                                     | `settings`       |
| `apps/app/src/analytics/`, `apps/server/app/analytics/`                      | `analytics`      |
| `apps/server/app/student/` (Student Model core + `/student/*` API)           | `student-model`  |
| Intentional native source (Info.plist, manifest, icons), deps/tooling, CI, docs | `infra`       |

- Branch name = **bare section name**. UI uses **`ui-theme`** (not `ui` — it collides with the `ui/*` remote namespace).
- A change spanning two sections → **split into per-branch commits**. Never mix two sections in one commit.
- The map above is a summary. **[`CLAUDE.md`](../../../CLAUDE.md) § "Section → branch map" is the authority** — read it if a file doesn't obviously belong to a row here.

## 2. Start / stay in sync
```bash
git fetch --all --prune
git switch <section>                 # existing branch (local or origin)
# build on what's already applied:
git log --oneline main..<section>             # commits on the branch not yet on main
git log --oneline origin/<section>..<section> # local commits not yet pushed
```
After a PR merges, refresh and replay:
```bash
git switch main && git pull --ff-only
git switch <section> && git rebase main        # or: git merge main
```

## 3. Commit — small, imperative, ~50 chars, optional `section:` scope
```bash
git commit -m "ui: add gradient skin"
git commit -m "community: fix feed pagination"
```

## 4. Push, then open and merge the PR yourself

`gh` **is** authenticated (as `29ken`). Don't stop at a pushed branch.

```bash
git push -u origin <section>      # never force-push a shared branch
gh pr create --base main --head <section>
gh pr checks <n> --watch          # wait for CI
gh pr merge <n> --merge           # merge commit only, once green
```

**Only merge green** — never `--admin`, never `--squash`/`--rebase`, never `--delete-branch` (section branches are long-lived). If Ken said he wants to look at something first, leave that PR open. Full rules: **[`CLAUDE.md`](../../../CLAUDE.md) § "How work reaches `main`"**.

A server/`infra/aws/` change also needs a one-line entry in `apps/server/PENDING_DEPLOYS.md`'s Queue — merging does not deploy.

## Never commit (the git guardrail hook also hard-blocks these)
- `apps/server/_community/community.db` — runtime db; only on an intentional reseed.
- Per-machine Xcode/cap-sync churn: `App.xcodeproj/project.pbxproj`, `CapApp-SPM/Package.swift`, `capacitor.build.gradle`, `capacitor.settings.gradle`, `capacitor.plugins.json`, `capacitor-cordova-android-plugins/`. These regenerate from `package.json` + plugins; keep them local per clone.
- Root `*.patch` files and build output.
