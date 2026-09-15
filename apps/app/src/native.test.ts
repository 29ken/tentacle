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
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

type SemVer = [number, number, number];
type Range = "major" | "minor";

const semver = (v: string): SemVer => {
  const [a, b, c] = v.split(".").map((n) => Number.parseInt(n, 10));
  return [a, b || 0, c || 0];
};
const atLeast = (v: SemVer, floor: SemVer) =>
  v[0] !== floor[0] ? v[0] > floor[0] : v[1] !== floor[1] ? v[1] > floor[1] : v[2] >= floor[2];

/**
 * The remote Swift packages every installed Capacitor plugin asks for, with the range each
 * declares. Plugins are the packages in apps/app's dependencies that ship a Package.swift;
 * `cap sync` lists exactly those in the generated CapApp-SPM manifest, which is why the
 * plugin list and not that manifest (ignored, regenerated per machine) is read here.
 */
function pluginRequirements(): { identity: string; floor: SemVer; range: Range }[] {
  const pkg = JSON.parse(read("../package.json")) as { dependencies: Record<string, string> };
  const out: { identity: string; floor: SemVer; range: Range }[] = [];
  for (const name of Object.keys(pkg.dependencies)) {
    const manifest = new URL(`../../../node_modules/${name}/Package.swift`, import.meta.url);
    if (!existsSync(manifest)) continue;
    for (const m of readFileSync(manifest, "utf8").matchAll(
      /\.package\(url:\s*"([^"]+)",\s*(?:\.upToNext(Major|Minor)\(from:\s*"([^"]+)"\)|from:\s*"([^"]+)"|exact:\s*"([^"]+)")/g,
    )) {
      const identity = m[1].split("/").pop()!.replace(/\.git$/, "").toLowerCase();
      const version = m[3] ?? m[4] ?? m[5];
      // A bare `from:` is SPM's up-to-next-major; `exact:` pins one version, which the
      // same-major check plus the floor already expresses closely enough for a lockfile.
      const range: Range = m[2] === "Minor" ? "minor" : "major";
      out.push({ identity, floor: semver(version), range });
    }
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

/** The reason codes a privacy manifest declares for the UserDefaults category, or
 *  undefined when the category is not declared at all. */
function userDefaultsReasons(plist: string): string[] | undefined {
  const m = plist.match(
    /NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/,
  );
  if (!m) return undefined;
  return [...m[1].matchAll(/<string>([^<]+)<\/string>/g)].map((r) => r[1]);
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

describe("the Swift package lockfile", () => {
  it("pins every remote package the installed plugins pull, inside the range they ask for", () => {
    // Package.resolved is tracked on purpose: it is the only record of which revision of
    // Alamofire, the Google sign-in stack or the Facebook SDK a build linked, and the
    // device-deploy script restores it around every `cap sync` so a machine's own
    // re-resolution never leaks into a commit. That protection cuts both ways — when the
    // plugin set moves and nobody re-commits the file, the pins stop satisfying the
    // manifests, SPM discards them and re-resolves from floating ranges on every clone,
    // and the "lockfile" records a build that no longer exists. Held here against the
    // plugins actually installed, so a plugin bump that changes the resolution fails
    // until the resolved file is committed with it.
    const resolved = JSON.parse(
      read("../ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"),
    ) as { pins: { identity: string; state: { version?: string; revision: string } }[] };
    const pinned = new Map(resolved.pins.map((p) => [p.identity, p.state]));
    const requirements = pluginRequirements();
    expect(requirements.length).toBeGreaterThan(0);
    for (const { identity, floor, range } of requirements) {
      const pin = pinned.get(identity);
      expect(pin, `${identity} is required by a plugin but not pinned`).toBeDefined();
      expect(pin!.version, `${identity} is pinned to a branch, not a version`).toBeDefined();
      const v = semver(pin!.version!);
      const want = floor.join(".");
      expect(atLeast(v, floor), `${identity} ${pin!.version} is below ${want}`).toBe(true);
      expect(v[0], `${identity} ${pin!.version} crosses the major of ${want}`).toBe(floor[0]);
      if (range === "minor") {
        expect(v[1], `${identity} ${pin!.version} crosses the minor of ${want}`).toBe(floor[1]);
      }
    }
  });
});

describe("the Android test trees", () => {
  it("carry no test that asserts the Capacitor template's package name", () => {
    // `cap add android` ships an instrumented test asserting the package is
    // "com.getcapacitor.app". The app's id is com.tentacle.app, so that test fails by
    // construction the first time anyone runs connectedAndroidTest — and reads as a
    // broken app rather than the template debris it is. Nothing in the app is allowed to
    // spell the id outside capacitor.config.ts either, so the right shape for the test
    // is absence: a regenerated project that brings the file back fails here instead.
    const roots = ["../android/app/src/androidTest", "../android/app/src/test"];
    for (const root of roots) {
      const dir = new URL(root + "/", import.meta.url);
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
        if (!/\.(java|kt)$/.test(file)) continue;
        const source = readFileSync(new URL(file, dir), "utf8");
        expect(source, `${root}/${file} asserts the template id`).not.toContain(
          "com.getcapacitor.app",
        );
      }
    }
  });
});

describe("the Screen Time picker sheet", () => {
  // AppShieldPlugin.pick() presents FamilyActivityPicker as a page sheet and holds the
  // CAPPluginCall until the sheet goes away. A page sheet has two exits: the Done
  // button, which dismisses programmatically, and a swipe-down, which is an interactive
  // dismiss that reaches only the presentation controller's delegate. A call resolved on
  // one exit and not the other is a promise the Settings row awaits forever — its
  // buttons disabled until the screen is remounted, and no timeout on the JS side able
  // to settle it. There is no Swift harness here; the source is the only thing that
  // can be read, so this pins the shape: the presented controller gets a delegate, and
  // that delegate's interactive-dismiss hook answers the call.
  const SHELL = read("../ios/App/App/TentacleViewController.swift");
  const pickBody = () => {
    const start = SHELL.indexOf("@objc func pick(_ call: CAPPluginCall)");
    expect(start, "AppShieldPlugin.pick is gone").toBeGreaterThan(-1);
    return SHELL.slice(start, SHELL.indexOf("@objc func shield(", start));
  };

  it("hands the sheet a delegate that resolves the call on a swipe-down", () => {
    const body = pickBody();
    expect(body).toMatch(/presentationController\?\.delegate = (\w+)/);
    const watcherName = body.match(/presentationController\?\.delegate = (\w+)/)![1];
    const watcherType = body.match(new RegExp(`let ${watcherName} = (\\w+)\\s*[{(]`))?.[1];
    expect(watcherType, "the delegate is not built inside pick()").toBeDefined();
    const cls = SHELL.slice(SHELL.indexOf(`class ${watcherType}`));
    expect(cls).toContain("UIAdaptivePresentationControllerDelegate");
    expect(cls).toContain("func presentationControllerDidDismiss(");
    // The watcher's closure and the Done closure must both end in the same answer.
    expect(body).toMatch(new RegExp(`${watcherType}\\s*\\{[^}]*answer\\(`));
    expect(body).toMatch(/ShieldPickerView\(model: model\) \{[^}]*answer\(/);
    expect(body).toContain("call.resolve(");
  });

  it("keeps the delegate alive for as long as the sheet is up", () => {
    // UIPresentationController.delegate is weak. A watcher nothing else owns is
    // deallocated before the swipe it exists to notice, and the leak is silent: the
    // sheet still dismisses, the call still never resolves.
    const body = pickBody();
    expect(body).toMatch(/self\.\w+ = watcher/);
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

  it("gives every target that shares the App Group the App Group reason for UserDefaults", () => {
    // WidgetBridgePlugin writes the skin and the practice snapshot to
    // UserDefaults(suiteName: "group.com.tentacle.app") and the widget extension reads
    // them back: information one binary writes for another to read. Apple's CA92.1 is
    // worded for defaults "only accessible to the app itself" and excludes exactly that;
    // 1C8F.1 is the App Group reason. The entitlements file is where a target says it is
    // in the group, so every target that does must carry 1C8F.1 under UserDefaults — a
    // manifest attesting the app-private reason for shared storage is an inaccurate
    // attestation, cheap to correct now and awkward after an ITMS-91053 on a release.
    const targets = ["App", "TentacleWidget"];
    let checked = 0;
    for (const target of targets) {
      const entitlements = read(`../ios/App/${target}/${target}.entitlements`);
      if (!entitlements.includes("com.apple.security.application-groups")) continue;
      const manifest = read(`../ios/App/${target}/PrivacyInfo.xcprivacy`);
      const reasons = userDefaultsReasons(manifest);
      expect(reasons, `${target} declares no UserDefaults reasons`).toBeDefined();
      expect(reasons, `${target} shares the App Group without 1C8F.1`).toContain("1C8F.1");
      checked++;
    }
    expect(checked).toBe(2);
  });
});

describe("the localized permission prompts", () => {
  // iOS composes the microphone / camera / photo alert from the NS*UsageDescription key
  // in Info.plist, in the device's language, from <lang>.lproj/InfoPlist.strings — and in
  // English for every language that has no such file. The microphone text is the
  // disclosure the app relies on for consent: a lesson goes to a third-party transcriber,
  // and in a class the time a student is heard practising is reported to the teacher. A
  // Japanese student answering that alert in English has not been told. Every locale the
  // app itself speaks must therefore have the file, with every key the plist has and
  // nothing the plist does not, translated rather than copied.
  const INFO_PLIST = read("../ios/App/App/Info.plist");
  const usageKeys = [...INFO_PLIST.matchAll(/<key>(NS\w+UsageDescription)<\/key>\s*<string>([^<]*)<\/string>/g)]
    .map((m) => [m[1], m[2]] as const);
  const english = new Map(usageKeys);
  // Apple names the Simplified Chinese localization by script; the app's dictionary
  // does not.
  const lprojOf = (locale: string) => (locale === "zh" ? "zh-Hans" : locale);
  const locales = readdirSync(new URL("./i18n-dict/", import.meta.url))
    .filter((n) => n.endsWith(".ts"))
    .map((n) => n.slice(0, -3));

  function stringsOf(text: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const m of text.matchAll(/^"([^"]+)"\s*=\s*"((?:[^"\\]|\\.)*)";$/gm)) out.set(m[1], m[2]);
    return out;
  }

  it("covers every usage description the plist declares, in every language the app speaks", () => {
    expect(usageKeys.length).toBeGreaterThanOrEqual(5);
    expect(locales.length).toBe(8);
    for (const locale of locales) {
      const rel = `../ios/App/App/${lprojOf(locale)}.lproj/InfoPlist.strings`;
      expect(existsSync(new URL(rel, import.meta.url)), `${rel} is missing`).toBe(true);
      const strings = stringsOf(read(rel));
      expect([...strings.keys()].sort(), `${rel} keys`).toEqual([...english.keys()].sort());
      for (const [key, value] of strings) {
        expect(value.trim(), `${rel} ${key} is empty`).not.toBe("");
        expect(value, `${rel} ${key} is still the English text`).not.toBe(english.get(key));
      }
    }
  });

  it("keeps the two disclosures the consent rests on in every microphone text", () => {
    // Each translation must still say a lesson is transcribed by a third party and that
    // practice time reaches the teacher. The words differ per language, so the check is
    // that the microphone text is the longest — the disclosure is what makes it so — and
    // carries the local words for "teacher" and "third party" that the dictionaries use.
    const teacher: Record<string, RegExp> = {
      de: /Lehrer/, es: /profesor/, fr: /professeur/, it: /insegnante/,
      ja: /先生/, ko: /선생님/, ru: /учител/, zh: /教师/,
    };
    const thirdParty: Record<string, RegExp> = {
      de: /Drittanbieter/, es: /terceros/, fr: /tiers/, it: /terze parti/,
      ja: /第三者/, ko: /제3자/, ru: /сторонн/, zh: /第三方/,
    };
    for (const locale of locales) {
      const strings = stringsOf(read(`../ios/App/App/${lprojOf(locale)}.lproj/InfoPlist.strings`));
      const mic = strings.get("NSMicrophoneUsageDescription") ?? "";
      expect(mic, `${locale}: teacher`).toMatch(teacher[locale]);
      expect(mic, `${locale}: third party`).toMatch(thirdParty[locale]);
      for (const [key, value] of strings) {
        if (key !== "NSMicrophoneUsageDescription") expect(mic.length).toBeGreaterThan(value.length);
      }
    }
  });
});
