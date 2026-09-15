/**
 * The pbxproj patch that puts the translated permission prompts in the bundle.
 *
 * The project file is git-ignored and regenerated per machine, so the only thing the
 * repo can test is the patch itself, against a project shaped the way `cap add ios`
 * ships it. A real build of the patched project (the App scheme, iOS Simulator) was
 * run once when this landed and produced an App.app with every <lang>.lproj; this test
 * keeps the patch producing the same structure.
 */
import { describe, expect, it } from "vitest";
import { localizedLanguages, patch } from "./ios-localized-plist.mjs";

// The parts of the Capacitor template's project.pbxproj the patch anchors on, plus a
// second target (the widget) whose group also has an Info.plist and whose Resources
// phase is empty — the two things a naive anchor would hit instead of the App's.
const TEMPLATE = `// !$*UTF8*$!
{
	objects = {

/* Begin PBXBuildFile section */
		504EC30D1FED79650016851F /* Main.storyboard in Resources */ = {isa = PBXBuildFile; fileRef = 504EC30B1FED79650016851F /* Main.storyboard */; };
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		504EC30C1FED79650016851F /* Base */ = {isa = PBXFileReference; lastKnownFileType = file.storyboard; name = Base; path = Base.lproj/Main.storyboard; sourceTree = "<group>"; };
		504EC3131FED79650016851F /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
		FAB1E5C0DE00000000000005 /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXGroup section */
		504EC3061FED79650016851F /* App */ = {
			isa = PBXGroup;
			children = (
				504EC30B1FED79650016851F /* Main.storyboard */,
				504EC3131FED79650016851F /* Info.plist */,
			);
			path = App;
			sourceTree = "<group>";
		};
		FAB1E5C0DE00000000000021 /* TentacleWidget */ = {
			isa = PBXGroup;
			children = (
				FAB1E5C0DE00000000000005 /* Info.plist */,
			);
			path = TentacleWidget;
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXProject section */
		504EC2FC1FED79650016851F /* Project object */ = {
			isa = PBXProject;
			developmentRegion = en;
			knownRegions = (
				en,
				Base,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		504EC3021FED79650016851F /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				504EC30D1FED79650016851F /* Main.storyboard in Resources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
		FAB1E5C0DE00000000000033 /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXVariantGroup section */
		504EC30B1FED79650016851F /* Main.storyboard */ = {
			isa = PBXVariantGroup;
			children = (
				504EC30C1FED79650016851F /* Base */,
			);
			name = Main.storyboard;
			sourceTree = "<group>";
		};
/* End PBXVariantGroup section */
	};
}
`;

/** The object ids referenced inside `listKey = ( … );` of the block that follows `anchor`. */
function listAfter(text, anchor, listKey) {
  const at = text.indexOf(anchor);
  const open = text.indexOf(`${listKey} = (`, at);
  const close = text.indexOf(");", open);
  return text
    .slice(open, close)
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);
}

describe("ios-localized-plist", () => {
  const langs = ["de", "ja", "zh-Hans"];
  const patched = patch(TEMPLATE, langs);

  it("finds the languages that have a strings file on disk, and not Base", () => {
    const found = localizedLanguages();
    expect(found).toContain("ja");
    expect(found).toContain("zh-Hans");
    expect(found).not.toContain("Base");
  });

  it("puts one variant group of every language into the App target's Resources phase", () => {
    // A file reference per language, under one InfoPlist.strings variant group — the
    // shape Xcode itself writes for a localized resource.
    const group = patched.match(/(\w{24}) \/\* InfoPlist\.strings \*\/ = \{\s*isa = PBXVariantGroup;/);
    expect(group).not.toBeNull();
    const groupId = group[1];
    const children = listAfter(patched, `${groupId} /* InfoPlist.strings */ = {`, "children");
    expect(children.map((c) => c.replace(/^\w{24} \/\* (.*) \*\/,$/, "$1"))).toEqual(langs);
    for (const lang of langs) {
      expect(patched).toContain(`path = "${lang}.lproj/InfoPlist.strings"`);
    }
    // The build file names the group, and it sits in the App target's phase — the one
    // that carries the storyboard — not the widget's empty one.
    const buildFile = patched.match(/(\w{24}) \/\* InfoPlist\.strings in Resources \*\/ = \{isa = PBXBuildFile; fileRef = (\w{24})/);
    expect(buildFile[2]).toBe(groupId);
    const appPhase = listAfter(patched, "504EC3021FED79650016851F /* Resources */ = {", "files");
    expect(appPhase).toContain(`${buildFile[1]} /* InfoPlist.strings in Resources */,`);
    const widgetPhase = listAfter(patched, "FAB1E5C0DE00000000000033 /* Resources */ = {", "files");
    expect(widgetPhase).toEqual([]);
  });

  it("files the group under the App folder, not the widget's", () => {
    const appGroup = listAfter(patched, "504EC3061FED79650016851F /* App */ = {", "children");
    expect(appGroup.some((c) => c.endsWith("/* InfoPlist.strings */,"))).toBe(true);
    const widgetGroup = listAfter(patched, "FAB1E5C0DE00000000000021 /* TentacleWidget */ = {", "children");
    expect(widgetGroup.some((c) => c.endsWith("/* InfoPlist.strings */,"))).toBe(false);
  });

  it("registers each language as a known region, quoting only what pbxproj must", () => {
    const regions = listAfter(patched, "isa = PBXProject;", "knownRegions");
    expect(regions).toEqual(["en,", "Base,", "de,", "ja,", '"zh-Hans",']);
  });

  it("is idempotent, and picks up a language added after the first wiring", () => {
    expect(patch(patched, langs)).toBe(patched);
    const later = patch(patched, [...langs, "ko"]);
    expect(later).not.toBe(patched);
    expect(patch(later, [...langs, "ko"])).toBe(later);
    const regions = listAfter(later, "isa = PBXProject;", "knownRegions");
    expect(regions).toContain("ko,");
    const group = later.match(/(\w{24}) \/\* InfoPlist\.strings \*\/ = \{\s*isa = PBXVariantGroup;/)[1];
    const children = listAfter(later, `${group} /* InfoPlist.strings */ = {`, "children");
    expect(children.some((c) => c.endsWith("/* ko */,"))).toBe(true);
    // Still exactly one group and one build file.
    expect(later.match(/isa = PBXVariantGroup;/g)).toHaveLength(2);
    expect(later.match(/InfoPlist\.strings in Resources \*\/ = \{isa = PBXBuildFile/g)).toHaveLength(1);
  });

  it("refuses a project with no App group rather than wiring the wrong target", () => {
    expect(() => patch(TEMPLATE.replace("path = App;", "path = Elsewhere;"), langs)).toThrow(/path = App/);
  });
});
