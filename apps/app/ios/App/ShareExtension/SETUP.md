# Share Extension — one-time Xcode setup

This folder holds the **source** for the "Tentacle" PDF share target (the one that puts
Tentacle in the share sheet's **top row**, next to AirDrop / GoodNotes / Gmail). Like
`TentacleWidget/`, the source is tracked, but the Xcode **target** that references it is
per-machine (the `project.pbxproj` is git-ignored). So each clone wires the target in once.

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

## 2. App Group (already registered — just tick it)

`group.com.tentacle.app` already exists on the account (the widget uses it). On the
**ShareExtension** target: `Signing & Capabilities ▸ + App Groups`, tick
`group.com.tentacle.app`. Confirm the **App** target still has the same group ticked.

## 3. Signing

Set the ShareExtension target's **Team** to the same one as App, and let Xcode manage its
provisioning profile. Its bundle id must be the App's with a suffix, e.g.
`com.skur88.tentacles.ShareExtension` (Xcode proposes this automatically).

## 4. Build & verify

`npm run build && npx cap sync ios`, then Run. The `deploy-device.sh` script also works —
the extension ships as part of the App target once embedded.

To test: open a PDF in Safari/Files/Chrome ▸ Share ▸ **Tentacle** should now be in the **top
icon row**. Because a share extension usually can't foreground its host, the import lands
when you next open/resume Tentacle (the app drains the drop-box on launch + resume). The PDF
opens in the Library reader.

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
