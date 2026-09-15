import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  IN_WEBVIEW_HOSTS,
  WEBVIEW_UPDATE_URL,
  androidWebViewMajor,
  canFrameThirdParty,
  frameShowsPdf,
  leavesTheApp,
} from "./frameSafety.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const OLD = "Mozilla/5.0 (Linux; Android 8.1.0; Nexus 5X Build/OPM7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/87.0.4280.141 Mobile Safari/537.36";
const NEW = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

describe("canFrameThirdParty", () => {
  it("refuses the frame on the Android WebViews that use the legacy bridge", () => {
    // 80–87 inject androidBridge into every frame, IMSLP's included (audit b3#129).
    expect(androidWebViewMajor(OLD)).toBe(87);
    expect(canFrameThirdParty("android", OLD)).toBe(false);
    expect(canFrameThirdParty("android", NEW)).toBe(true);
  });

  it("fails closed on an Android WebView with no version at all", () => {
    expect(canFrameThirdParty("android", "Mozilla/5.0 (Linux; Android 9) Something/1.0")).toBe(false);
  });

  it("leaves iOS and the web alone — their bridge never reaches a cross-origin frame", () => {
    expect(androidWebViewMajor(IOS)).toBeNull();
    expect(canFrameThirdParty("ios", IOS)).toBe(true);
    expect(canFrameThirdParty("web", NEW)).toBe(true);
  });
});

describe("leavesTheApp", () => {
  it("mirrors capacitor.config.ts, which is the list Capacitor actually consults", () => {
    const config = read("../../capacitor.config.ts");
    const m = /allowNavigation:\s*\[([^\]]*)\]/.exec(config);
    expect(m).not.toBeNull();
    const listed = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect(listed).toEqual([...IN_WEBVIEW_HOSTS]);
  });

  it("keeps an allow-listed host inside the WebView, subdomains included", () => {
    // Bridge.launchIntent returns false for these, so the anchor loads in the app's own
    // main frame — bridge attached — rather than in a browser.
    expect(leavesTheApp("https://imslp.org/wiki/Some_Work")).toBe(false);
    expect(leavesTheApp("https://ks15.imslp.org/files/x.pdf")).toBe(false);
    expect(leavesTheApp("https://IMSLP.org/")).toBe(false);
    expect(leavesTheApp("data:text/html,hi")).toBe(false);
    expect(leavesTheApp("not a url")).toBe(false);
  });

  it("hands any other host to the system browser", () => {
    expect(leavesTheApp("https://example.com/")).toBe(true);
    expect(leavesTheApp("https://notimslp.org/")).toBe(true);
    expect(leavesTheApp(WEBVIEW_UPDATE_URL)).toBe(true);
  });
});

describe("the legacy-bridge notice", () => {
  const src = read("./ExternalScoreView.tsx");

  it("never links to the page it refused to frame", () => {
    // On the WebViews this notice is shown to, an anchor to imslp.org is a same-WebView
    // navigation: the wiki page would land in the app's main frame with the legacy
    // bridge live in it. The address is copied, never linked.
    expect(src).not.toMatch(/href=\{url\}/);
    for (const m of src.matchAll(/href=\{([A-Za-z_]+)\}/g)) {
      expect(m[1]).toBe("WEBVIEW_UPDATE_URL");
    }
    for (const m of src.matchAll(/href="([^"]+)"/g)) {
      expect(leavesTheApp(m[1])).toBe(true);
    }
  });

  it("links only to hosts Capacitor opens outside the app", () => {
    expect(leavesTheApp(WEBVIEW_UPDATE_URL)).toBe(true);
  });
});

describe("frameShowsPdf", () => {
  it("knows the Android frame stops at the disclaimer", () => {
    // No PDF viewer in the WebView, and Capacitor's proxy relabels the file text/html anyway.
    expect(frameShowsPdf("android")).toBe(false);
    expect(frameShowsPdf("ios")).toBe(true);
    expect(frameShowsPdf("web")).toBe(true);
  });

  it("so the framed reader carries the address out by copy on Android", () => {
    // The disclaimer → file flow dead-ends in the Android frame; without a way to take the
    // address to a browser the player can never reach the score. Copied, never linked (above).
    const src = read("./ExternalScoreView.tsx");
    expect(src).toMatch(/frameShowsPdf\(/);
    // The hand-off renders inside the SAFE branch (the frame's), not only the legacy notice's.
    const framed = src.slice(src.indexOf("<iframe") - 1200, src.indexOf("<iframe"));
    expect(framed).toMatch(/onClick=\{copyLink\}/);
  });
});
