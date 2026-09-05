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
- [ ] **Marketing site published** — `apps/site/` (index, privacy.html, terms.html,
      support.html) is written, but the folder has never been deployed: the zone is on
      Cloudflare and `api.jointentacle.com` resolves, yet the apex and `www` carry no
      A/AAAA record, so every jointentacle.com page fails at the DNS lookup (checked
      again 2026-09-05 — `dig +short jointentacle.com A` returns nothing). Three
      things are dead until it is: the in-app funding note's `/support` link, the
      Terms/Privacy links under the three consent checkboxes, and the Privacy Policy +
      Support URLs App Store Connect is given. Fix: publish the folder and attach the
      apex + `www` custom domains — `apps/site/DEPLOY.md` steps 1–2, which run against
      Ken's Cloudflare account and cannot be done from the repo — then confirm
      `/privacy.html`, `/terms.html`, `/support.html` and the pretty `/support` the app
      links to all return 200.
- [ ] **Legal copy reviewed** — privacy.html, terms.html and support.html each still
      carry a visible "TEMPLATE — replace with reviewed legal copy before launch"
      banner, and privacy.html's own text concedes that deletion does not reach the
      transcription/AI processors (Gladia, Gemini/Claude) until there is a
      data-processing agreement with each. The sign-up form, the birth-year step after
      a Google sign-in and the retro age gate all now link to these pages, so whatever
      stands there is what a user — or a child — agreed to.
- [ ] **Privacy** — App Store privacy labels and the school DPA (open items from the
      2026-08-26 audit) are done.
