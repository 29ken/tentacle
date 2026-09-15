# Share Extension (and TentacleWidget) — one-time Xcode setup

This folder holds the **source** for the "Tentacle" PDF share target (the one that puts
Tentacle in the share sheet's **top row**, next to AirDrop / GoodNotes / Gmail). Like
`TentacleWidget/`, the source is tracked, but the Xcode **target** that references it is
per-machine (the `project.pbxproj` is git-ignored). So each clone wires the target in once.

**Nothing tells you when this is missing.** `npx cap sync ios` regenerates the project from
the plugin list and knows about neither target, so a fresh clone builds and runs perfectly
with Tentacle absent from the share sheet and no widget in the gallery. `useSharedImport`
finds an empty drop-box forever. If you are chasing either symptom, this file is the answer —
and §5 covers the widget, whose steps are the same shape.

The heavy lifting is already done in code — `ShareViewController.swift`, `Info.plist`,
`ShareExtension.entitlements`, plus the app-side `SharedImportPlugin` (at the bottom of
`App/TentacleViewController.swift`, so it needs no pbxproj change) and the JS in
`state/useSharedImport.ts`. These steps just connect them and set signing.

## 1. Add the target

`File ▸ New ▸ Target… ▸ Share Extension`. Name it **ShareExtension**, embed in the **App**
target. Xcode generates a stub `ShareViewController.swift` + `Info.plist` + storyboard —
**delete the generated files** (move to trash) and instead **Add Files to "App"…** the three
files already in `ios/App/ShareExtension/` (`ShareViewController.swift`, `Info.plist`,
`ShareExtension.entitlements`), added to the **ShareExtension** target only.

- Build Settings ▸ **Info.plist File** → `App/ShareExtension/Info.plist`
- Build Settings ▸ **Code Signing Entitlements** → `App/ShareExtension/ShareExtension.entitlements`
- Delete the auto-generated `MainInterface.storyboard` and remove
  `NSExtensionMainStoryboard` if the template added it — this extension is code-only
  (its `Info.plist` sets `NSExtensionPrincipalClass` instead).

## 2. App Group — and the free-team wall

On the **ShareExtension** target: `Signing & Capabilities ▸ + App Groups`, tick
`group.com.tentacle.app`. The **App** and **TentacleWidget** targets declare the same group
in their tracked `.entitlements` files.

**A free personal team cannot sign App Groups.** This was tried on device: the build fails
with *"provisioning profile … doesn't include the App Groups capability"* on every target
that declares it, and stripping just that key builds fine. So on a free team a local device
build must remove **`com.apple.security.application-groups` from all of the entitlements
files, plus `aps-environment` from `App/App.entitlements`** (push is the same paid wall),
and the widget is then permanently dead — 0 days, no quests, the beige `.classic` fallback,
because the App Group is the only channel it has to the app. That is expected; don't
re-diagnose it. The entitlements stay committed because they are what a paid account needs.

## 3. Signing

Set the ShareExtension target's **Team** to the same one as App, and let Xcode manage its
provisioning profile. Its bundle id must be the App's with a suffix, e.g.
`com.skur88.tentacles.ShareExtension` (Xcode proposes this automatically).

## 4. Build & verify

`npm run build && npx cap sync ios && node scripts/ios-alternate-icons.mjs && node scripts/ios-localized-plist.mjs`,
then Run — or just `npm run sync`, which is those four. (Neither script is optional: `cap
sync` drops the alternate-app-icon build settings and the Deep skin then silently keeps the
default icon, and it drops the localized `InfoPlist.strings` from the Resources phase so
every permission alert silently comes up in English.) The `deploy-device.sh` script also works — the extension ships as part of
the App target once embedded.

To test: open a PDF in Safari/Files/Chrome ▸ Share ▸ **Tentacle** should now be in the **top
icon row**. Because a share extension usually can't foreground its host, the import lands
when you next open/resume Tentacle (the app drains the drop-box on launch + resume). The PDF
opens in the Library reader.

## 5. The other per-clone target: TentacleWidget

Same problem, same shape: `ios/App/TentacleWidget/` holds tracked source
(`TentacleWidget.swift`, `Info.plist`, `TentacleWidget.entitlements`,
`PrivacyInfo.xcprivacy`) and no target references it on a clone that regenerated its
project. These settings are what a wired-up clone has:

`File ▸ New ▸ Target… ▸ Widget Extension`, named **TentacleWidget** (Xcode names the
product `TentacleWidgetExtension`), embedded in **App**. Delete the generated sources and
**Add Files to "App"…** the four tracked ones, to the **TentacleWidget** target only. Then:

- Build Settings ▸ **Info.plist File** → `TentacleWidget/Info.plist`, with
  **Generate Info.plist File = Yes** (the tracked plist carries only the
  `NSExtensionPointIdentifier`; Xcode supplies the rest)
- Build Settings ▸ **Code Signing Entitlements** → `TentacleWidget/TentacleWidget.entitlements`
- **Skip Install = Yes**, and the App target's *Embed Foundation Extensions* phase carries
  `TentacleWidgetExtension.appex`
- Bundle id = the App's with `.TentacleWidget` appended; same Team; App Group as in §2
- Deployment target 15.0, matching App

**One more thing the App target needs.** `App/WidgetBridgePlugin.swift` is the app-side half
— it writes the practice snapshot and the chosen skin into the App Group — and unlike
`SharedImportPlugin` it is its own file, so it has to be a member of the **App** target's
*Compile Sources*. `App/TentacleViewController.swift` is in the same position. A project
regenerated from the Capacitor template will not have added either; check both before
concluding the widget or the share sheet is at fault.

## How it fits together

```
Share sheet (top row)  ─▶  ShareViewController
                              writes PDF ▶ App Group container /SharedImports/
                              (best-effort) opens tentacle-share://import
App launch / resume    ─▶  SharedImportPlugin.consume()
                              moves files ▶ Documents/Inbox, returns file:// URLs
                           useSharedImport ▶ captureBytes ▶ Library + reader
```

Nothing here is device-verified yet — the first on-device run is the real test. Most likely
rough edge: whether `Filesystem.readFile` reads the Inbox URL the plugin returns (same
assumption the existing audio-share path makes).
