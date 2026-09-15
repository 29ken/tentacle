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
  "classroom/Feedback.tsx",
  "classroom/GradesTab.tsx",
  "classroom/HomeworkTurnIn.tsx",
  "classroom/MyGradesTab.tsx",
  "classroom/PartTurnIn.tsx",
  "classroom/PeopleTab.tsx",
  "classroom/PiecePicker.tsx",
  "classroom/RecordTurnIn.tsx",
  "classroom/StreamTab.tsx",
  "classroom/StudentDetail.tsx",
  "classroom/shared.tsx",
  "community/CommunityView.tsx",
  "community/FeedView.tsx",
  "community/FriendsTab.tsx",
  "community/LiveStudios.tsx",
  "community/ProfileView.tsx",
];

/**
 * A rendered child that is nothing but a stored field — `{cls.name}`,
 * `{s.user.display_name}`, `{assignment.title}`. Deliberately narrow: these are
 * the shapes that put the whole stored string in a text node of its own, which
 * is exactly what the translator matches on.
 */
const STORED =
  /(?<!\$)\{\s*((?:[A-Za-z_$][\w$]*\.)*(?:name|title|display_name|filename|piece_title|username))\s*\}/g;

/**
 * Children the regex matches that are the APP's copy, not the player's, and so
 * must keep translating: the note names and scale types of the scale picker, the
 * "Followers"/"Following" heading, the instrument chips a picker filled, and the
 * titles of achievement badges. Each is named with its file so a new stored field
 * that happens to share the name is still caught elsewhere.
 */
const APP_COPY = new Set([
  "classroom/PiecePicker.tsx: {r.name}",
  "classroom/PiecePicker.tsx: {t.name}",
  "community/ProfileView.tsx: {title}",
  "community/ProfileView.tsx: {name}",
  "community/ProfileView.tsx: {a.title}",
]);

/** The element a child sits in, with newlines flattened out of the way. */
function enclosingTag(before: string): string {
  const lt = before.lastIndexOf("<");
  const gt = before.lastIndexOf(">");
  if (gt < lt) return ""; // inside a tag: this is a prop, not a rendered child
  const open = before.lastIndexOf("<", gt);
  return open >= 0 ? before.slice(open, gt + 1) : "";
}

/**
 * Is this `{title}` a placeholder inside a tf("… {title} …") template string?
 * Decided by the quotes, not by proximity: a tf( anywhere earlier in the element
 * is not enough, because `{tf("Sends to {title}.", …)} {s.user.display_name}`
 * puts a stored name after a tf call in the same element, and that name is
 * exactly what this scan exists to catch. Inside the template, the string the
 * call opened is still open — its quote character has appeared an odd number
 * of times since tf(. Only that character is counted, so an apostrophe in the
 * template's English ("isn't", "you're") does not close it.
 */
export function insideTfTemplate(before: string): boolean {
  const call = before.lastIndexOf("tf(");
  if (call < 0) return false;
  const since = before.slice(call + 3).trimStart();
  const quote = since[0];
  if (quote !== '"' && quote !== "'" && quote !== "`") return false;
  return (since.split(quote).length - 1) % 2 === 1;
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
        if (APP_COPY.has(`${rel}: {${m[1]}}`)) continue;
        // A `{title}` inside a tf("… {title} …") template is a placeholder in app
        // copy, filled after translation — not a stored field rendered bare.
        if (insideTfTemplate(flat.slice(0, m.index))) continue;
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

  it("does not let a tf() call earlier in the element hide a bare name", () => {
    // The placeholder in the template is app copy; the stored name after the
    // call is not, and it sits in the same element, after the same "tf(".
    const probe = '<span>{tf("Sends it to {title}. You\'re done.", { title: t })} {s.user.display_name}</span>';
    const [inside, after] = [...probe.matchAll(STORED)];
    expect(inside[1]).toBe("title");
    expect(insideTfTemplate(probe.slice(0, inside.index))).toBe(true);
    expect(after[1]).toBe("s.user.display_name");
    expect(insideTfTemplate(probe.slice(0, after.index))).toBe(false);
  });

  it("leaves props and template literals alone", () => {
    const props = '<ClassAvatar name={cls.name} size={64} /> <Foo t={`${a.title}`} />';
    for (const m of props.matchAll(STORED)) {
      expect(enclosingTag(props.slice(0, m.index))).toBe("");
    }
  });
});
