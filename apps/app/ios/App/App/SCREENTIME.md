# App shield (Screen Time) — one-time account + Xcode setup

`AppShieldPlugin` (at the bottom of `App/TentacleViewController.swift`) is the Opal-style
half of the studio shield: the player picks apps once, and every studio session puts a
system block screen behind them. It is written, registered and type-checked against the
iOS SDK, and it is **inert until this setup is done** — `authorize` fails, `status`
reports `authorized: false`, and the JS layer never offers the feature. Nothing breaks on
a build without it.

The code needs no `project.pbxproj` change (the plugin lives in an already-compiled file,
like `PracticeLockPlugin` — see `ShareExtension/SETUP.md` for why that matters). These
steps are all account and signing.

## What it does and doesn't do

- **Does:** shields chosen apps, whole categories, and web domains (so Instagram-in-Safari
  is covered too) for the length of a studio session.
- **Doesn't:** remove anything from the Home Screen. The icons stay exactly where they
  are and tapping one shows the block screen. **No iOS API can hide another app's icon**
  — that is why Settings → Practice also explains the Focus route, which is the only way
  the icons themselves disappear.
- **Never learns which apps.** `FamilyActivityPicker` returns opaque tokens, so the app
  can show "12 blocked" and can never show "Instagram". Apple's design; also a good
  consent story, and worth saying out loud in any App Store review notes.

## 1. Paid Apple Developer Program membership — the actual gate

Signing today is a **free personal team** ("Ken K", `WLV4NK3M9A`, 7-day profiles), which
cannot sign Family Controls any more than it can sign push or App Groups. The $99/yr
membership is what unlocks it — and the same purchase unblocks real APNs push and the App
Group the widget and share extension want (see `free-team-cant-sign-push`).

## 2. Turn on the capability — no Apple approval needed to develop

Xcode ▸ **App** target ▸ Signing & Capabilities ▸ **+ Capability** ▸ **Family Controls**.
That adds `com.apple.developer.family-controls` to `App/App.entitlements` and to the
provisioning profile.

**The development entitlement works locally without approval** — as soon as the capability
is on and the profile is re-minted, the picker and the shield work on your own device.
Approval (step 3) is only needed to *distribute*.

Once added, `App.entitlements` should hold:

```xml
<key>com.apple.developer.family-controls</key>
<true/>
```

Leave it in the tracked file. Note the existing deploy dance: a free-team build has to
strip `aps-environment` first; a paid-team build no longer needs that, so once the
membership is live, revisit the strip step in the deploy routine rather than carrying it
forever.

## 3. Request the distribution entitlement (only when shipping)

Form: <https://developer.apple.com/contact/request/family-controls-distribution>, signed in
as the account holder. Apple reviews it by hand — commonly a few business days, sometimes a
couple of weeks — so submit early and keep testing on the development entitlement meanwhile.

Request it **per bundle id**, and **separately for every Screen Time app extension** you
ever ship (Shield Configuration, Shield Action, Device Activity Monitor/Report). Today
Tentacle ships none of those, so it is one request for `com.tentacle.app`.

What the form wants: the bundle id, and a plain description of the use case. What is true
here, and what Apple is looking for, is roughly:

> Tentacle is a practice app for string players. When a student starts a practice session,
> the app shields the apps that student chose themselves, and lifts the shield when the
> session ends. The selection is made with FamilyActivityPicker and never leaves the
> device; the app receives only opaque tokens and never learns which apps were chosen. No
> usage data is collected, and nothing is used for advertising or profiling.

Apple declines requests where Screen Time isn't core to the app's purpose, or where the
data would feed profiling or ads. Neither applies.

## 4. Verify

1. Settings → Practice → the app-shield row appears (the JS only shows it once
   `status()` reports `available` **and** `authorized`).
2. Tap through the consent prompt, then **Choose apps** → the system picker opens →
   pick Instagram (or anything) → Done → the row shows the count.
3. Start a studio session, press Home, tap the blocked app → the system block screen.
4. Leave the session → the app opens normally again.

## The lockout hazard — know this before testing

A shield **outlives the process that set it**. If the app is killed mid-session, the phone
stays shielded with nothing left to lift it. Two answers are in place:

- `AppShieldPlugin.load()` clears the shield on every cold launch, so relaunching Tentacle
  always releases it; the session then re-applies it.
- Failing that, iOS's own escape hatch: revoke Screen Time access for Tentacle in
  Settings, or delete the app.

Nothing here can lock a device permanently, but a tester who force-quits and walks away
can be shielded until they open the app again. Worth saying in the UI before the first
shield goes up.

## Deliberately not built yet

- **ShieldConfiguration / ShieldAction extensions** — the branded block screen and its
  "back to practice" button. Each is a new Xcode target (hand-added, `project.pbxproj` is
  git-ignored), needs an App Group to share the selection, and needs its **own** entitlement
  request. Until then the block screen is Apple's default.
- **DeviceActivity schedules** — server-free timed shielding, e.g. "shield for the next 30
  minutes" independent of the app being alive. This would also close the killed-mid-session
  gap properly.
