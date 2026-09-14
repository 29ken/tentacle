---
name: ios-run
description: Use to build, sync, and launch the Tentacle Capacitor iOS app on a device or simulator (e.g. "run the app", "build for iOS", "see this change in the real app"). Encodes the npm build + cap sync ios + devicectl launch sequence and the App-scheme (not widget) gotcha.
---

# Run the Tentacle iOS app (Capacitor)

```bash
# from repo root
npm install                              # first time / after dependency changes
cd apps/app
npm run build && npx cap sync ios        # build web assets + copy them into the native project
node scripts/ios-alternate-icons.mjs     # cap sync drops the alternate-icon build settings…
node scripts/ios-localized-plist.mjs     # …and the translated permission prompts; put both back
```

(`npm run ios` is those four plus `cap open ios`.) Neither script is optional, and skipping one
does not fail the build: without the first the Deep skin silently keeps the default icon,
without the second every microphone/camera alert comes up in English — including the
third-party-transcription and teacher-reporting disclosure the consent rests on.

Then launch the **App** scheme. Xcode defaults to the **widget** scheme, which fails with an `_XCWidgetKind` error — pick **App** explicitly.

- **Xcode:** open `apps/app/ios/App/App.xcodeproj` → set *your* signing team → select the **App** scheme → Run.
- **CLI (most reliable), device unlocked:**
  ```bash
  xcrun devicectl list devices                                   # find the device id
  xcrun devicectl device process launch --device <id> com.tentacle.app
  ```
  Bundle id is `com.tentacle.app`.

## Don't commit the churn
`cap sync` regenerates `App.xcodeproj/project.pbxproj` and the Android `capacitor.*` files — these are **per-machine, local-only**. Leave them uncommitted (the git guardrail hook blocks them anyway), and set your signing team locally without committing signing state.

## Verifying UI / CSS changes
A green build does **not** prove a visual change looks right (e.g. shadows clipping). Confirm skin/CSS work visually with the Playwright / system-Chrome screenshot harness before declaring it done.
