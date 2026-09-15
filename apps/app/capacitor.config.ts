import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor wraps the built web app (apps/app/dist) as native iOS + Android apps
 * from this single TypeScript/React codebase.
 *
 *   npm run sync             # build dist/, copy web + native deps into ios/ and
 *                            # android/, and put back what the sync drops from the
 *                            # Xcode project (the alternate icon, the translated
 *                            # permission prompts) — a bare `npx cap sync` loses both
 *                            # and still builds
 *   npx cap open ios         # open the Xcode project
 *   npx cap open android     # open the Android Studio project
 *
 * Live reload during development (loads the Vite dev server on a device on the
 * same Wi-Fi): set server.url to your machine's LAN IP and run `npm run dev`.
 */
const config: CapacitorConfig = {
  appId: "com.tentacle.app",
  appName: "Tentacle",
  webDir: "dist",
  ios: {
    // Let our M3 top app bar own the area under the status bar.
    contentInset: "never",
  },
  server: {
    // The Library reads IMSLP scans in a frame inside the app (library/ExternalScoreView).
    // Without this, Capacitor treats imslp.org as "somewhere else" and hands the navigation
    // to Safari — throwing the player out of the app to look at a score they opened in it.
    //
    // It is tempting to delete this on the grounds that Capacitor allows SUBFRAME
    // navigations unconditionally, so an iframe should not need an allowlist entry. It
    // does. WebViewDelegationHandler computes `toplevelNavigation` as
    // `targetFrame == nil || targetFrame.isMainFrame`, and WKWebView passes a nil
    // targetFrame for a frame that does not exist yet — which is every iframe's FIRST
    // load. So without the entry the reader's opening navigation is indistinguishable
    // from a top-level one, takes the cancel-and-UIApplication.open branch, and lands in
    // Safari. That is the symptom above, and it is why the entry stays.
    //
    // What the entry costs, so the next person weighing it knows: the allowlist is
    // consulted before that top-level test, so it also grants imslp.org real MAIN-FRAME
    // navigation rights, and Capacitor injects the bridge forMainFrameOnly — a main-frame
    // page on a user-editable wiki would therefore hold window.Capacitor. Nothing in the
    // app can drive the main frame there today (no window.open, no location.href
    // assignment anywhere in src, and LibraryDetail routes IMSLP to the native capture
    // plugin), and the reader's iframe is sandboxed WITHOUT allow-popups and WITHOUT
    // allow-top-navigation. Those two facts are what keep this latent rather than live,
    // which makes that sandbox attribute load-bearing security rather than tidiness —
    // src/native.test.ts pins it so it cannot be relaxed by accident.
    allowNavigation: ["imslp.org", "*.imslp.org"],
  },
  // Live reload: server: { url: "http://192.168.1.x:5173", cleartext: true },
  plugins: {
    LocalNotifications: {
      smallIcon: "ic_stat_tentacle",
      iconColor: "#b58a4a",
    },
  },
};

export default config;
