# Release checklist

Things deliberately left in their development state, which must change for a store
build. Each line says what, why, and where. Tick them in the release PR.

- [ ] **ATS — drop `NSAllowsLocalNetworking`** (`apps/app/ios/App/App/Info.plist`).
      It lets the app talk plain HTTP to the practice server on Ken's Mac during
      development. A release build has no local server to reach, and on school Wi‑Fi
      the exception weakens transport security for nothing. Remove the key for the
      release build — or make it Debug-only with an `INFOPLIST_PREPROCESS` /
      xcconfig setting, which lives in the per-machine Xcode project and so cannot be
      committed here (see CLAUDE.md § Native iOS). Decided 2026-08-27 (audit pass 2).
- [ ] **Entitlements** — on the free team a device build strips `aps-environment` and
      `com.apple.security.application-groups` before signing; a paid team keeps them.
      Verify lock-screen push and the home-screen widget on a TestFlight build.
- [ ] **APNs server config** — `TENTACLE_APNS_*` in SSM and on the task
      (`apps/server/DEPLOY.md` § Push notifications). Without it the inbox works but
      lock-screen push is a silent no-op.
- [ ] **Server queue drained** — every entry in `apps/server/PENDING_DEPLOYS.md` is
      live and `GET /v1/health` reports the `sha` of `main`.
- [ ] **CORS** — `TENTACLE_CORS_ORIGINS` on the ECS task lists only the app's origins
      (the code fails closed to `capacitor://localhost` etc. if unset).
- [ ] **`/support` page exists** at the URL the in-app funding note links to — it opens
      in Safari today to a page that has not been created.
- [ ] **Privacy** — App Store privacy labels and the school DPA (open items from the
      2026-08-26 audit) are done.
