/**
 * Stored text must be opted out of the DOM translator.
 *
 * i18n.ts rewrites any text node whose whole string is a dictionary key, and
 * several hundred keys are single ordinary words — "Violin", "Practice",
 * "Fundamentals", "Scales", "Maestro". So a class named "Violin" read as
 * "Скрипка" to a Russian-locale student while the teacher's screen said
 * "Violin", and a player called "Maestro" was listed as "大师" in a Chinese
 * teacher's gradebook. Nothing stored is harmed; the rendering lies.
 *
 * The guard is a scan of the source because there is nothing to unit-test: the
 * defect is a MISSING attribute at a render site, and any one of them can be
 * forgotten again the next time a card learns to show a name. It covers the
 * class and community surfaces that have been cleaned; the rest of the app is
 * still open (see i18n.ts's `skip`), and files join this list as they are done.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The surfaces whose stored text has been opted out. */
const GUARDED = [
  "classroom/ClassScreen.tsx",
  "classroom/ClassroomsView.tsx",
  "classroom/ClassworkTab.tsx",
  "classroom/PartTurnIn.tsx",
  "classroom/RecordTurnIn.tsx",
  "community/CommunityView.tsx",
  "community/FriendsTab.tsx",
];

/**
 * A rendered child that is nothing but a stored field — `{cls.name}`,
 * `{s.user.display_name}`, `{assignment.title}`. Deliberately narrow: these are
 * the shapes that put the whole stored string in a text node of its own, which
 * is exactly what the translator matches on.
 */
const STORED =
  /(?<!\$)\{\s*((?:[A-Za-z_$][\w$]*\.)*(?:name|title|display_name|filename|piece_title|username))\s*\}/g;

/** The element a child sits in, with newlines flattened out of the way. */
function enclosingTag(before: string): string {
  const lt = before.lastIndexOf("<");
  const gt = before.lastIndexOf(">");
  if (gt < lt) return ""; // inside a tag: this is a prop, not a rendered child
  const open = before.lastIndexOf("<", gt);
  return open >= 0 ? before.slice(open, gt + 1) : "";
}

describe("user-stored text", () => {
  it("is never left for the DOM translator to rewrite", () => {
    const bare: string[] = [];
    for (const rel of GUARDED) {
      const flat = readFileSync(SRC + rel, "utf8")
        .replace(/\s*\n\s*/g, " ")
        .replace(/=>/g, "=="); // an arrow's > is not a tag close
      for (const m of flat.matchAll(STORED)) {
        const tag = enclosingTag(flat.slice(0, m.index));
        if (!tag) continue;
        if (/^<UserText[\s>]/.test(tag) || /translate="no"/.test(tag)) continue;
        bare.push(`${rel}: {${m[1]}} in ${tag.slice(0, 60)}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it("would catch a name rendered bare", () => {
    // The scan is only worth having if it fails on the shape it is looking for.
    const sample = '<span className="class-card-name"> {cls.name} </span>';
    const m = [...sample.matchAll(STORED)][0];
    expect(m).toBeDefined();
    expect(enclosingTag(sample.slice(0, m.index))).toBe('<span className="class-card-name">');
  });

  it("leaves props and template literals alone", () => {
    const props = '<ClassAvatar name={cls.name} size={64} /> <Foo t={`${a.title}`} />';
    for (const m of props.matchAll(STORED)) {
      expect(enclosingTag(props.slice(0, m.index))).toBe("");
    }
  });
});
