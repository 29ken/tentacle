import { describe, expect, it } from "vitest";
import { androidWebViewMajor, canFrameThirdParty } from "./frameSafety.ts";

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
