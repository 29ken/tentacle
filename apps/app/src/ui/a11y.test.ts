/**
 * Three things a screen reader needs that nothing else in the build checks.
 *
 * Each is invisible from a passing run and from the screen itself: the app looks
 * right, and only someone using it without sight finds out. So they are counted
 * out of the source instead.
 *
 * Two shapes of assertion per rule. The screens this section owns must be CLEAN —
 * those are the ones this can fix. The rest of the app gets a CEILING that may
 * only fall: a section fixing one of its own is green without touching this file
 * (which it could not do anyway — one section per branch), while a new one added
 * anywhere goes red. Lower the ceiling as they go.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(dir = SRC, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) sources(path, out);
    else if (e.name.endsWith(".tsx") && !e.name.includes(".test.")) out.push(path);
  }
  return out;
}

const rel = (path: string) => path.slice(SRC.length);
/** JSX tags are written across several lines; every scan here wants them whole. */
const flat = (src: string) => src.replace(/\s*\n\s*/g, " ");
/** The subset of an already-relative list that lives under one of `dirs`. */
const under = (paths: string[], ...dirs: string[]) =>
  paths.filter((p) => dirs.some((d) => p.startsWith(d)));

/** Files rendering an error line that says nothing out loud. */
function silentErrors(): string[] {
  const out: string[] = [];
  for (const path of sources()) {
    for (const tag of flat(readFileSync(path, "utf8")).matchAll(
      /<p[^>]*className="form-error"[^>]*>/g,
    )) {
      if (!tag[0].includes("role=")) out.push(rel(path));
    }
  }
  return out;
}

describe("a refused submit is announced", () => {
  /**
   * The submit button's label flips back from "…" to what it said before and an
   * error line appears somewhere above it. With no live region nothing is spoken
   * at all, so what a blind user gets is silence — indistinguishable from a tap
   * that missed, which is answered by tapping again. The wrong class code, the
   * taken username and the too-large file all re-submit for ever.
   */
  it("on every form this section owns", () => {
    expect(under(silentErrors(), "ui/", "onboarding/")).toEqual([]);
  });

  it("and the rest of the app is not getting worse", () => {
    // ui/FormError.tsx carries the role once; the remaining renders are the ones
    // still writing the <p> by hand, in other sections' screens.
    expect(silentErrors().length).toBeLessThanOrEqual(20);
  });
});

/**
 * Whole JSX tags — `>` inside a `{…}` prop and all.
 *
 * `<select([^>]*)>` stops at the first `>`, which in this codebase is almost
 * always the one in `onChange={(e) => …}`: every attribute written after the
 * handler is then invisible to the scan, so a labelled control reads as nameless
 * and a section can go red by moving an attribute. Count the braces instead.
 */
function tags(src: string, name: string): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  for (const m of src.matchAll(new RegExp(`<${name}\\b`, "g"))) {
    let depth = 0;
    for (let i = m.index; i < src.length; i++) {
      const c = src[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        out.push({ at: m.index, text: src.slice(m.index, i + 1) });
        break;
      }
    }
  }
  return out;
}

/** Inside a `<label>` that has not closed yet — which names the control itself. */
function insideLabel(src: string, at: number): boolean {
  const before = src.slice(0, at);
  return (before.match(/<label\b/g) ?? []).length > (before.match(/<\/label>/g) ?? []).length;
}

/** Files with a <select> or a date field that announces only its own type. */
function namelessControls(): string[] {
  const out: string[] = [];
  for (const path of sources()) {
    // The shared wrappers spread their caller's props, including the label.
    if (rel(path) === "ui/Select.tsx" || rel(path) === "ui/MultiSelect.tsx") continue;
    const src = flat(readFileSync(path, "utf8"));
    // The app's own <Select> replaced the native one almost everywhere, and it is no
    // better named: without an aria-label its trigger announces as its current
    // value ("English, pop-up button") and its portalled listbox has no name at
    // all — `title` only demotes to a hint. Scanning for `<select` alone missed
    // every one of them by case.
    for (const name of ["select", "Select", "MultiSelect", "input"]) {
      for (const tag of tags(src, name)) {
        // A placeholder names a text field; a date field has none to give.
        if (name === "input" && !tag.text.includes('type="date"')) continue;
        if (/aria-label|aria-labelledby/.test(tag.text)) continue;
        // An `id` names nothing on its own — only a <label for> pointing at it
        // does, which in this codebase is written `htmlFor`.
        const id = /\sid="([^"]+)"/.exec(tag.text);
        if (id && src.includes(`htmlFor="${id[1]}"`)) continue;
        if (insideLabel(src, tag.at)) continue;
        out.push(rel(path));
      }
    }
  }
  return out;
}

describe("a control says what it is for", () => {
  /**
   * A <select> and an <input type="date"> have no placeholder to fall back on, so
   * with no label they announce as "pop-up button" and "date picker" and nothing
   * else. Two adjacent date pickers — the start and the end of a blackout — are
   * then indistinguishable, and filling them the wrong way round produces an
   * invalid range in silence.
   */
  it("on every screen this section owns", () => {
    expect(under(namelessControls(), "ui/", "onboarding/", "student/", "skins/")).toEqual([]);
  });

  it("and so is the rest of the app", () => {
    // No ceiling on this one: with the schedule editor's two date pickers and the
    // seven Settings <Select>s named, every one of these controls in the app carries
    // a name — by aria-label, by a <label for>, or by the <label> it sits inside —
    // so the honest guard is that it stays that way rather than a number to sit on.
    expect(namelessControls()).toEqual([]);
  });
});

/**
 * Files with a modal dialog and no focus trap anywhere in them.
 *
 * Per FILE, not per dialog: nothing in the source says which trap belongs to
 * which dialog, so a file holding two of them counts as covered once either one
 * calls the hook. The ceiling is therefore a floor on the work — every file in it
 * has at least one dialog the keyboard walks out of, and a file leaving it may
 * still owe a second trap.
 */
function untrappedDialogs(): string[] {
  return sources()
    .filter((path) => {
      const src = readFileSync(path, "utf8");
      // The hook has to be CALLED — an import left behind by a deleted call would
      // otherwise satisfy this, which is exactly how the check would rot.
      return /role=\{?["']dialog["']\}?/.test(src) && !/\buse(ModalDialog|FocusTrap)\(/.test(src);
    })
    .map(rel)
    // A floating, draggable DEV panel: deliberately NOT modal (no aria-modal), so
    // trapping the keyboard inside it would be the bug rather than the fix.
    .filter((p) => p !== "ui/PreviewPanel.tsx");
}

/**
 * Files that portal a surface into the body without declaring what it is.
 *
 * A portalled overlay covers the screen visually and nothing else: to a screen
 * reader it is more content at the end of the document, and the covered screen is
 * still there to swipe into. Every other guard here starts from `role="dialog"`, so
 * a surface that declares no role at all is invisible to them — four full-screen
 * overlays sat in exactly that gap. Per file, like `untrappedDialogs`: a file that
 * portals anything must declare a role somewhere — or declare, with `aria-hidden`,
 * that it is decoration something else speaks for (the welcome-back card, whose
 * greeting the announcer has already said) — or spread a `…DialogAttrs()` helper,
 * which is how a surface that is mounted while hidden (the stage) carries the role
 * only while it is actually showing.
 */
function undeclaredPortals(): string[] {
  return sources()
    .filter((path) => {
      const src = readFileSync(path, "utf8");
      return (
        /createPortal\(/.test(src) &&
        !/role=\{?["'](dialog|alertdialog|status|listbox|menu|tooltip)["']\}?/.test(src) &&
        !/aria-hidden=\{?["']?true["']?\}?/.test(src) &&
        !/\{\.\.\.\w*[dD]ialogAttrs\(/.test(src)
      );
    })
    .map(rel);
}

describe("a portalled surface says what it is", () => {
  it("everywhere in the app", () => {
    expect(undeclaredPortals()).toEqual([]);
  });
});

describe("a modal dialog owns the keyboard", () => {
  /**
   * `aria-modal` tells a screen reader the rest of the page is inert; it does
   * nothing whatever to the Tab ring. Without the trap, focus stays on the
   * control that opened the dialog — behind an opaque scrim — and Tab walks
   * forward through every control of the screen underneath, where the focus ring
   * is invisible and the next Return presses a button nobody can see.
   */
  it("on every dialog this section owns", () => {
    expect(under(untrappedDialogs(), "ui/", "onboarding/", "skins/")).toEqual([]);
  });

  it("and the rest of the app is not getting worse", () => {
    expect(untrappedDialogs().length).toBeLessThanOrEqual(23);
  });
});

/**
 * Files writing a radiogroup or a tablist by hand.
 *
 * The role is a promise: "radio button, 1 of 3" tells a screen-reader user the
 * arrow keys walk the group and Tab leaves it, and a row of buttons that
 * declares the role and then answers Right with nothing reads as a broken
 * control, not a plain one. ui/Segmented.tsx keeps that promise once — roving
 * tabindex, arrows, Home/End, disabled skipped — and is the only file that may
 * spell the role out. Per file, like the dialog scan.
 */
function handRolledGroups(): string[] {
  return sources()
    .filter((path) => {
      // A lowercase tag is a DOM element carrying the role itself; `<Segmented
      // role="tablist">` is the component being asked for one, which is the fix.
      const src = flat(readFileSync(path, "utf8"));
      return /<[a-z][\w-]*\s[^<>]*role=\{?["'](radiogroup|tablist)["']\}?/.test(src);
    })
    .map(rel)
    .filter((p) => p !== "ui/Segmented.tsx");
}

describe("a radiogroup or tablist answers the arrow keys", () => {
  it("on every screen this section owns", () => {
    expect(under(handRolledGroups(), "ui/", "onboarding/", "skins/")).toEqual([]);
  });

  it("and the rest of the app is not getting worse", () => {
    // Every product screen is on <Segmented> now — Settings, the account tabs
    // and history, the scan finish pickers and the practice wheel all moved. The
    // one file still writing the role by hand is the dev harness, which ships
    // to nobody; a second entry here is a new hand-rolled group somewhere in the
    // app, and this is where it turns red.
    expect(handRolledGroups()).toEqual(["dev/studioHarness.tsx"]);
  });
});

/**
 * Files carrying a live region of their own.
 *
 * A live region announces CHANGES to a node already in the tree. A banner that
 * returns null until it has something to say and then mounts `role="status"`
 * with its text inside — every banner in the app, until the announcer — is the
 * case a screen reader skips, and iOS VoiceOver skips most reliably. The app has
 * one permanent, visually hidden region (ui/LiveAnnouncer.tsx) that banners write
 * into through ui/announcer.ts; a role on a banner as well is at best redundant
 * and at worst spoken twice. Per file, like the dialog scan: a file may hold a
 * region that never unmounts, so this is a floor on the work, not a verdict.
 */
function ownLiveRegions(): string[] {
  return sources()
    .filter((path) => /aria-live=|role=\{?["']status["']\}?/.test(readFileSync(path, "utf8")))
    .map(rel);
}

/**
 * The surfaces that gave up a region of their own and speak through the announcer
 * instead. Losing the region was the easy half: a banner with neither a role nor
 * an announce() is quieter than it was before any of this, and the scan above
 * would count that as progress. So each of these has to be seen calling
 * announce() — the wiring itself, since no harness here mounts a component.
 */
const SPEAKS = [
  "ui/OfflineBar.tsx",
  "ui/LockPrompt.tsx",
  "onboarding/SoundCheck.tsx",
  "onboarding/WelcomeBack.tsx",
  "skins/SkinHome.tsx",
  "skins/deep/HatcheryRun.tsx",
  "skins/deep/InkyCustomize.tsx",
];

describe("a banner is heard", () => {
  it("through the one region this section keeps mounted", () => {
    // The announcer must be in the tree from the first render to the last: main.tsx
    // mounts it at the root, beside the notice bar it speaks for.
    const main = readFileSync(join(SRC, "main.tsx"), "utf8");
    expect(main).toMatch(/<LiveAnnouncer \/>/);
    expect(under(ownLiveRegions(), "ui/", "onboarding/", "skins/")).toEqual(["ui/LiveAnnouncer.tsx"]);
  });

  it("because every surface that gave up its own region writes into it", () => {
    const silent = SPEAKS.filter((f) => {
      const src = readFileSync(join(SRC, f), "utf8");
      return !/import \{[^}]*\bannounce\b[^}]*\} from "[^"]*announcer\.ts"/.test(src) || !/\bannounce\(/.test(src);
    });
    expect(silent, "lost their live region and never call announce()").toEqual([]);
    // The notice bar speaks from its queue rather than the component (announcer.test.ts).
    expect(readFileSync(join(SRC, "ui/notices.ts"), "utf8")).toMatch(/\bannounce\(/);
  });

  it("and the rest of the app is not growing regions of its own", () => {
    // The toaster, the studio away bar, the library's consent hold and the rest
    // still mount theirs filled; each belongs to another section. Lower the
    // ceiling as they move to announce().
    expect(ownLiveRegions().filter((p) => !p.startsWith("ui/")).length).toBeLessThanOrEqual(19);
  });
});
