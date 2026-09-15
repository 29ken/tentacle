#!/usr/bin/env node
/**
 * Teach the Xcode project about the localized permission prompts.
 *
 * iOS composes the microphone / camera / photo permission alerts from the
 * NS*UsageDescription keys in Info.plist, and takes the text from
 * `<lang>.lproj/InfoPlist.strings` when the device is set to that language. Those
 * files are tracked (they are the disclosure the app relies on for consent — the
 * third-party transcription, the practice time reported to a teacher — and they
 * have to be readable by the person consenting). But a file in the tree is not in
 * the bundle: the project has to list each language under one variant group in the
 * App target's Resources phase, and that lives in `project.pbxproj`, which is
 * git-ignored and regenerated per machine (`npx cap sync ios`). So, like the
 * alternate app icon, the wiring is re-applied by a script after every sync.
 *
 * Missing it fails silently — the build succeeds, the bundle simply has no .lproj
 * folders, and every locale is asked in English.
 *
 * Idempotent (every id is derived from the language code, so a re-run finds its
 * own entries), and a no-op when the project has not been generated yet.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..", "ios", "App", "App");
const pbxproj = join(here, "..", "ios", "App", "App.xcodeproj", "project.pbxproj");

const STRINGS = "InfoPlist.strings";

/** A 24-hex object id in the project's own namespace; deterministic per name so a
 *  second run recognises the entries a first one added. */
function objectId(name) {
  return "1A18AC0E" + createHash("sha1").update(name).digest("hex").slice(0, 16).toUpperCase();
}
const GROUP_ID = objectId("variant-group");
const BUILD_FILE_ID = objectId("build-file");
const fileRefId = (lang) => objectId(`file-ref:${lang}`);

/** The languages that have an InfoPlist.strings on disk. Base is the storyboards'
 *  region, never a translation. */
export function localizedLanguages(dir = appDir) {
  return readdirSync(dir)
    .filter((n) => n.endsWith(".lproj") && n !== "Base.lproj")
    .filter((n) => existsSync(join(dir, n, STRINGS)))
    .map((n) => n.slice(0, -".lproj".length))
    .sort();
}

function insertAfter(source, anchor, text) {
  const at = source.indexOf(anchor);
  if (at < 0) throw new Error(`pbxproj anchor not found: ${anchor.trim().split("\n")[0]}`);
  const end = at + anchor.length;
  return source.slice(0, end) + text + source.slice(end);
}

/** Add `line` to the `children = (` / `files = (` / `knownRegions = (` list that
 *  follows `blockAnchor`, unless it is already there. */
function appendToList(source, blockAnchor, listKey, line) {
  const at = source.indexOf(blockAnchor);
  if (at < 0) throw new Error(`pbxproj anchor not found: ${blockAnchor.trim().split("\n")[0]}`);
  const open = source.indexOf(`${listKey} = (`, at);
  const close = source.indexOf(");", open);
  if (open < 0 || close < 0) throw new Error(`no ${listKey} list after ${blockAnchor.trim()}`);
  const body = source.slice(open, close);
  if (body.includes(line.trim())) return source;
  const lineStart = source.lastIndexOf("\n", close) + 1;
  return source.slice(0, lineStart) + `\t\t\t\t${line}\n` + source.slice(lineStart);
}

/**
 * The project text with every language's InfoPlist.strings wired into the App
 * target: one PBXFileReference per language, one PBXVariantGroup holding them, a
 * PBXBuildFile for the group in the App target's Resources phase, the group as a
 * child of the App folder, and each language in knownRegions (Xcode's own list of
 * the project's localizations — it is what makes the language show in the
 * Localizations table, and what the build uses to decide which .lproj to emit).
 */
export function patch(source, langs) {
  if (langs.length === 0) return source;
  let out = source;

  for (const lang of langs) {
    const id = fileRefId(lang);
    if (out.includes(id)) continue;
    out = insertAfter(
      out,
      "/* Begin PBXFileReference section */\n",
      `\t\t${id} /* ${lang} */ = {isa = PBXFileReference; lastKnownFileType = text.plist.strings; name = "${lang}"; path = "${lang}.lproj/${STRINGS}"; sourceTree = "<group>"; };\n`,
    );
  }

  if (!out.includes(GROUP_ID)) {
    const children = langs.map((l) => `\t\t\t\t${fileRefId(l)} /* ${l} */,`).join("\n");
    const group =
      `\t\t${GROUP_ID} /* ${STRINGS} */ = {\n` +
      `\t\t\tisa = PBXVariantGroup;\n` +
      `\t\t\tchildren = (\n${children}\n\t\t\t);\n` +
      `\t\t\tname = ${STRINGS};\n` +
      `\t\t\tsourceTree = "<group>";\n` +
      `\t\t};\n`;
    if (out.includes("/* Begin PBXVariantGroup section */\n")) {
      out = insertAfter(out, "/* Begin PBXVariantGroup section */\n", group);
    } else {
      out = insertAfter(
        out,
        "/* End PBXResourcesBuildPhase section */\n",
        `\n/* Begin PBXVariantGroup section */\n${group}/* End PBXVariantGroup section */\n`,
      );
    }
    out = insertAfter(
      out,
      "/* Begin PBXBuildFile section */\n",
      `\t\t${BUILD_FILE_ID} /* ${STRINGS} in Resources */ = {isa = PBXBuildFile; fileRef = ${GROUP_ID} /* ${STRINGS} */; };\n`,
    );
  } else {
    // A language added since the group was wired: join the existing group.
    for (const lang of langs) {
      out = appendToList(out, `${GROUP_ID} /* ${STRINGS} */ = {`, "children", `${fileRefId(lang)} /* ${lang} */,`);
    }
  }

  // The App folder group is the one whose path is App — the widget's group has an
  // Info.plist child too, so the file name is no anchor. Locate the group by its
  // `path = App;` line and walk back to its `children = (`.
  const appGroupPath = out.indexOf("\t\t\tpath = App;\n");
  if (appGroupPath < 0) throw new Error("pbxproj has no group with path = App");
  const appGroupStart = out.lastIndexOf("isa = PBXGroup;", appGroupPath);
  out = appendToList(out, out.slice(appGroupStart, appGroupPath), "children", `${GROUP_ID} /* ${STRINGS} */,`);

  // The App target's Resources phase is the one that already carries the
  // storyboards; the widget's is empty.
  const resourcesAnchor = "/* Main.storyboard in Resources */,";
  const phaseAt = out.indexOf(resourcesAnchor);
  if (phaseAt < 0) throw new Error("pbxproj has no Resources phase carrying Main.storyboard");
  const phaseStart = out.lastIndexOf("isa = PBXResourcesBuildPhase;", phaseAt);
  out = appendToList(out, out.slice(phaseStart, phaseAt), "files", `${BUILD_FILE_ID} /* ${STRINGS} in Resources */,`);

  for (const lang of langs) {
    // pbxproj quotes a value only when it has to — `en` is bare, `zh-Hans` is not.
    const region = /^[A-Za-z0-9]+$/.test(lang) ? lang : `"${lang}"`;
    out = appendToList(out, "isa = PBXProject;", "knownRegions", `${region},`);
  }
  return out;
}

function main() {
  if (!existsSync(pbxproj)) {
    console.log("[localized-plist] no Xcode project yet — run `npx cap sync ios` first; skipping.");
    return 0;
  }
  const langs = localizedLanguages();
  if (langs.length === 0) {
    console.error(`[localized-plist] no <lang>.lproj/${STRINGS} under ${appDir} — nothing to wire.`);
    return 1;
  }
  const source = readFileSync(pbxproj, "utf8");
  const patched = patch(source, langs);
  if (patched === source) {
    console.log(`[localized-plist] already applied (${langs.join(", ")}).`);
    return 0;
  }
  writeFileSync(pbxproj, patched);
  console.log(`[localized-plist] wired ${STRINGS} for ${langs.join(", ")}. Rebuild for it to take effect.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main());
}
