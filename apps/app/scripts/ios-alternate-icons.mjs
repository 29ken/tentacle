#!/usr/bin/env node
/**
 * Teach the Xcode project about our alternate app icons.
 *
 * The Deep skin swaps the home-screen icon (see state/useTheme.ts). On iOS an
 * alternate icon has to be COMPILED IN — `setAlternateIconName` only picks from
 * a fixed list baked into the binary — and the two build settings that put an
 * extra icon set into that list live in `project.pbxproj`.
 *
 * That file is git-ignored and regenerated per machine (`npx cap sync ios`), so
 * the settings cannot simply be committed: every clone, and every sync that
 * rewrites the project, would drop them and the icon would silently stop
 * switching. Hence a script that re-applies them, run after every sync.
 *
 * Idempotent, and a no-op when the project has not been generated yet.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const pbxproj = join(here, "..", "ios", "App", "App.xcodeproj", "project.pbxproj");

/** Icon set names in Assets.xcassets, space-separated, primary excluded.
 *  NB: a name must NOT start with "AppIcon" — iOS renders a blank placeholder
 *  for alternates that share the primary set's prefix. */
const ALTERNATES = "Deep";

const ALT_KEY = "ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES";
const ALL_KEY = "ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS";
/** The App target's own icon setting. The widget targets don't carry it, which
 *  is exactly why it makes a safe anchor. */
const anchor = () => /^([ \t]*)ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;$/gm;

if (!existsSync(pbxproj)) {
  console.log("[alt-icons] no Xcode project yet — run `npx cap sync ios` first; skipping.");
  process.exit(0);
}

const source = readFileSync(pbxproj, "utf8");
const anchors = (source.match(anchor()) ?? []).length;

if (anchors === 0) {
  console.error(
    `[alt-icons] no ASSETCATALOG_COMPILER_APPICON_NAME found — '${ALTERNATES}' will NOT be built. ` +
      "Set 'Alternate App Icon Sets' and 'Include All App Icon Assets' by hand in Xcode.",
  );
  process.exit(1);
}
if (source.includes(ALT_KEY)) {
  console.log(`[alt-icons] already applied (${anchors} build config(s)).`);
  process.exit(0);
}

const patched = source.replace(
  anchor(),
  (line, indent) => `${line}\n${indent}${ALT_KEY} = "${ALTERNATES}";\n${indent}${ALL_KEY} = YES;`,
);
writeFileSync(pbxproj, patched);
console.log(
  `[alt-icons] applied ${ALT_KEY}="${ALTERNATES}" to ${anchors} build config(s). Rebuild for it to take effect.`,
);
