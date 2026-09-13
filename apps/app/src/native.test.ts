/**
 * The native shell: the Android manifest, the Capacitor config and the iOS privacy
 * manifests.
 *
 * None of these files is exercised by anything else here. They are read by a build we
 * do not run in CI (Android), by a store submission that happens once (the privacy
 * manifests) or by native code that only exists on a device (the Capacitor config) — so
 * every mistake in them is invisible until it is expensive. Read out of the files rather
 * than asserted as constants, the same shape as csp.test.ts reading the policy out of
 * index.html: editing the file is what fails here, not restating it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import capacitorConfig from "../capacitor.config.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const MANIFEST = read("../android/app/src/main/AndroidManifest.xml");
const APP_PRIVACY = read("../ios/App/App/PrivacyInfo.xcprivacy");
const SHARE_PRIVACY = read("../ios/App/ShareExtension/PrivacyInfo.xcprivacy");
const EXTERNAL_SCORE_VIEW = read("./library/ExternalScoreView.tsx");

/** Every android.permission.* the app itself declares. A permission that is only
 *  requested — never declared — can never come back granted. An element carrying
 *  tools:node="remove" is the opposite of a declaration — it strikes the permission
 *  out of the merged manifest — so it is not counted here. */
function declaredPermissions(): Set<string> {
  const out = new Set<string>();
  for (const m of MANIFEST.matchAll(
    /<uses-permission\s+android:name="android\.permission\.([A-Z_]+)"([^>]*)>/g,
  )) {
    if (!m[2].includes('tools:node="remove"')) out.add(m[1]);
  }
  return out;
}

/** The android.permission.* names the app strikes out of the merged manifest. */
function removedPermissions(): Set<string> {
  const out = new Set<string>();
  for (const m of MANIFEST.matchAll(
    /<uses-permission\s+android:name="android\.permission\.([A-Z_]+)"[^>]*tools:node="remove"/g,
  )) {
    out.add(m[1]);
  }
  return out;
}

/** The NSPrivacyAccessedAPICategory* names a privacy manifest declares. */
function accessedApiCategories(plist: string): Set<string> {
  return new Set(
    [...plist.matchAll(/<string>NSPrivacyAccessedAPICategory([A-Za-z]+)<\/string>/g)].map(
      (m) => m[1],
    ),
  );
}

describe("Android permissions", () => {
  it("declares everything the WebView's own capture prompt asks for", () => {
    // Capacitor's BridgeWebChromeClient answers a getUserMedia request by launching
    // [MODIFY_AUDIO_SETTINGS, RECORD_AUDIO] (audio) or [CAMERA] (video) as ONE
    // multi-permission request and ANDs the results together. Miss one name and the
    // whole request is denied with no OS prompt at all, so the mic or the camera is
    // dead on every Android device with nothing for the user to fix in Settings.
    const declared = declaredPermissions();
    expect(declared).toContain("MODIFY_AUDIO_SETTINGS");
    expect(declared).toContain("RECORD_AUDIO");
    expect(declared).toContain("CAMERA");
  });

  it("does not claim exact alarms it can neither get nor use", () => {
    // Android 14+ auto-denies SCHEDULE_EXACT_ALARM outside the alarm-clock/calendar
    // categories, and nothing in the app requests the special access, so the plugin
    // falls back to setAndAllowWhileIdle regardless. Declaring it only adds a dead
    // "Alarms & reminders" settings entry and a restricted-permission declaration to
    // justify in the Play Console. Re-adding it is only meaningful together with the
    // in-app prompt that would let a user actually grant it.
    expect(declaredPermissions()).not.toContain("SCHEDULE_EXACT_ALARM");
    // Not declaring it is not the same as not shipping it. The local-notifications
    // plugin declares it in its own manifest and the Gradle manifest merger unions
    // library permissions into the app's, so for months the source manifest said
    // "no" while the built APK said "yes". The only thing this file can prove is that
    // the merge is told to strike it out — and that the plugin still makes that
    // necessary, so the directive is not mistaken for dead weight and dropped.
    expect(removedPermissions()).toContain("SCHEDULE_EXACT_ALARM");
    expect(MANIFEST).toMatch(/<manifest[^>]*xmlns:tools="http:\/\/schemas\.android\.com\/tools"/);
    const plugin = read(
      "../../../node_modules/@capacitor/local-notifications/android/src/main/AndroidManifest.xml",
    );
    expect(plugin).toContain("android.permission.SCHEDULE_EXACT_ALARM");
  });
});

describe("the Capacitor navigation allowlist", () => {
  it("grants main-frame rights to IMSLP and nothing else", () => {
    // An allowNavigation entry is not just an iframe permit: Capacitor consults it
    // before the top-level test, and the bridge is injected forMainFrameOnly — so any
    // origin listed here would hold window.Capacitor if the app ever navigated the
    // main frame to it. IMSLP is here because an iframe's first load has a nil
    // targetFrame and would otherwise be handed to Safari; nothing else has earned it.
    expect(capacitorConfig.server?.allowNavigation).toEqual(["imslp.org", "*.imslp.org"]);
  });

  it("keeps the IMSLP frame unable to reach the main frame", () => {
    // The other half of that allowlist, and the reason it stays safe: a sandboxed frame
    // with no allow-popups and no allow-top-navigation cannot put a user-editable wiki
    // page into the main frame, which is the only frame the bridge lives in. Relaxing
    // this attribute is what would turn a latent grant into a live path from wiki
    // content to native plugins, and it would look like a harmless one-word edit.
    const attrs = [...EXTERNAL_SCORE_VIEW.matchAll(/\bsandbox="([^"]*)"/g)];
    expect(attrs).toHaveLength(1);
    const tokens = attrs[0][1].split(/\s+/).filter(Boolean);
    expect(tokens).not.toContain("allow-popups");
    expect(tokens).not.toContain("allow-popups-to-escape-sandbox");
    expect(tokens).not.toContain("allow-top-navigation");
    expect(tokens).not.toContain("allow-top-navigation-by-user-activation");
  });
});

describe("the iOS privacy manifests", () => {
  it("declares the file-attribute API the App target calls", () => {
    // TentacleViewController sizes an imported file with FileManager.attributesOfItem,
    // and the statically linked Filesystem plugin reads ctime/mtime. An undeclared
    // required-reason API is an ITMS-91053 rejection at upload — i.e. discovered after
    // the release is already cut, on the one build that matters.
    expect(accessedApiCategories(APP_PRIVACY)).toContain("FileTimestamp");
    expect(APP_PRIVACY).toContain("<string>C617.1</string>");
  });

  it("agrees with the ShareExtension about that API", () => {
    // Both targets make the identical call. Two manifests disagreeing about one API is
    // exactly the shape a submission scan reads as a missing declaration.
    const app = accessedApiCategories(APP_PRIVACY);
    for (const category of accessedApiCategories(SHARE_PRIVACY)) {
      expect(app).toContain(category);
    }
  });
});
