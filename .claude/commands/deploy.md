---
description: Build ONE app with ALL in-flight features stacked and install it on the iPhone (no clobber)
argument-hint: "[--dry-run | --main]"
allowed-tools: Bash
---

Deploy the Tentacle app to the connected iPhone by stacking **every** in-flight feature into a single
build, so no agent's build clobbers another's. (One phone has one install slot per bundle id, so a
single-feature deploy just *replaces* whatever was there — see "Deploying to a physical device" in CLAUDE.md.)

Do exactly this — do **not** hand-roll a manual overlay / single-feature deploy:

1. Run the canonical deploy script from the repo, **with the sandbox disabled** (it needs real device
   + code-signing access), passing through any argument the user gave:

       "$CLAUDE_PROJECT_DIR/apps/app/scripts/deploy-device.sh" $ARGUMENTS

   It discovers all `origin/<section>` branches ahead of `origin/main`, overlays their web-app files
   (3-way merging any file two branches both touch), preserves + includes the local uncommitted WIP,
   builds one app, installs + launches it, and restores the checkout exactly. It refuses to run if
   another `xcodebuild` is already running.

2. No arguments → full stack. `--dry-run` previews what would be stacked without building; `--main`
   builds clean from `origin/main` only.

3. Report which branches were stacked and the build / install / launch result. If launch failed
   because the phone is locked, say so and offer to re-run (the build is already installed).

If the script is missing (fresh clone before the infra PR is merged), say so and offer to restore it
— do not improvise a different deploy.
