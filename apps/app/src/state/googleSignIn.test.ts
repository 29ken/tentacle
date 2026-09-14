/**
 * Which client ids each platform needs before "Continue with Google" is offered.
 *
 * The two platforms differ: iOS signs in with the iOS client id and tolerates a missing
 * Web id, while the plugin's Android side reads the Web id alone and rejects initialize
 * without it. Offering the button on an Android build with only the iOS id set gives the
 * player a tap that always fails with the plugin's raw error and nothing to do about it.
 */
import { describe, expect, it } from "vitest";
import de from "../i18n-dict/de.ts";
import es from "../i18n-dict/es.ts";
import fr from "../i18n-dict/fr.ts";
import it_ from "../i18n-dict/it.ts";
import ja from "../i18n-dict/ja.ts";
import ko from "../i18n-dict/ko.ts";
import ru from "../i18n-dict/ru.ts";
import zh from "../i18n-dict/zh.ts";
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

  it("gives every refusal in all eight languages", () => {
    // The refusal reaches the Welcome screen as the exact text of an Error, which the
    // live translator looks up word for word — and i18nDict.test.ts scans JSX literals
    // only, so a string born in this module is invisible to it. A missing or reworded
    // entry ships the notice in English to the other eight locales, silently.
    const refusals = new Set(
      [
        googleSignInBlocker("ios", { ios: "", web: "" }),
        googleSignInBlocker("android", { ios: "", web: "" }),
        googleSignInBlocker("android", { ios: IOS, web: "" }),
      ].filter((s): s is string => s !== null),
    );
    expect(refusals.size).toBe(2);
    for (const [locale, dict] of Object.entries({ de, es, fr, it: it_, ja, ko, ru, zh })) {
      for (const text of refusals) {
        expect(Object.hasOwn(dict, text), `${locale} has no entry for: ${text}`).toBe(true);
      }
    }
  });
});
