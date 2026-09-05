# Deploying the Tentacle marketing site (jointentacle.com)

This is a **static** site — plain HTML, no build step, no framework. The whole folder
(`index.html`, `privacy.html`, `terms.html`, `support.html`, `favicon.png`) is the
deployable artifact. Host: **Cloudflare Pages** (the domain is already on Cloudflare).

## 1. Publish to Cloudflare Pages

**CLI (fastest):**

```bash
# one-time: authenticate wrangler against your Cloudflare account
npx wrangler login
# deploy the folder as a Pages project (creates it the first time)
npx wrangler pages deploy apps/site --project-name tentacle-site
```

This gives you a `https://tentacle-site.pages.dev` preview URL immediately.

**Dashboard (equivalent):** Cloudflare → Workers & Pages → Create → Pages → connect this
repo (or drag-and-drop the `apps/site` folder). Build command: *none*. Output directory:
`apps/site` (or `/` if you point the project at the subfolder).

## 2. Attach the custom domain

Pages project → **Custom domains** → add `jointentacle.com` and `www.jointentacle.com`.
Because the domain's DNS is already on Cloudflare, it wires the CNAME/records
automatically and provisions TLS — no manual DNS entry needed.

## 3. Support email — Cloudflare Email Routing

The legal/support pages point at **support@jointentacle.com**. Set it up (free):
Cloudflare → your domain → **Email → Email Routing** → enable, then add a routing rule
`support@jointentacle.com → <your real inbox>`. Cloudflare adds the MX/SPF records.

## 4. Use these URLs in App Store Connect

Apple requires public links for App Store review:

- **Privacy Policy URL:** `https://jointentacle.com/privacy.html`
- **Support URL:** `https://jointentacle.com/support.html`

The app links straight at these paths too — privacy.html and terms.html from the
consent checkboxes (`apps/app/src/ui/legalLinks.tsx`) and `/support` from the funding
note — so don't rename the files without changing those.

## Still open before a real public launch

- **Nothing here is deployed yet.** As of 2026-09-05 the apex and `www` carry no
  A/AAAA record (`dig +short jointentacle.com A` returns nothing) while
  `api.jointentacle.com` resolves fine, so steps 1–2 above have never been run and
  every link the app and the App Store listing make to this site is a dead lookup.
- **Legal copy is still template text** — each of privacy/terms/support carries a visible
  "TEMPLATE — replace with reviewed legal copy before launch" banner. Replace with
  reviewed copy (the placeholders — email, date — are now filled in, but the body is
  illustrative, not legal advice).
- **"Download the app" CTA** (`index.html`, hero + CTA band) points at `#` — it has no
  destination until the app is on the App Store / TestFlight. Wire it once you have a
  store or TestFlight URL.
