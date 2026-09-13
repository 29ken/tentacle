/**
 * Which client ids each platform needs before "Continue with Google" is offered.
 *
 * The two platforms differ: iOS signs in with the iOS client id and tolerates a missing
 * Web id, while the plugin's Android side reads the Web id alone and rejects initialize
 * without it. Offering the button on an Android build with only the iOS id set gives the
 * player a tap that always fails with the plugin's raw error and nothing to do about it.
 */
import { describe, expect, it } from "vitest";
import { googleSignInBlocker } from "./googleSignIn.ts";

const IOS = "1-ios.apps.googleusercontent.com";
const WEB = "2-web.apps.googleusercontent.com";

describe("googleSignInBlocker", () => {
  it("lets iOS run on the iOS id alone", () => {
    expect(googleSignInBlocker("ios", { ios: IOS, web: "" })).toBeNull();
    expect(googleSignInBlocker("ios", { ios: IOS, web: WEB })).toBeNull();
  });

  it("refuses every platform without the iOS id", () => {
    expect(googleSignInBlocker("ios", { ios: "", web: WEB })).toMatch(/isn't set up yet/);
    expect(googleSignInBlocker("android", { ios: "", web: WEB })).toMatch(/isn't set up yet/);
  });

  it("refuses Android without the Web id, naming what is missing", () => {
    expect(googleSignInBlocker("android", { ios: IOS, web: "" })).toMatch(/Android.*Web client id/);
    expect(googleSignInBlocker("android", { ios: IOS, web: WEB })).toBeNull();
  });
});
