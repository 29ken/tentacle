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

/** Files with a <select> or a date field that announces only its own type. */
function namelessControls(): string[] {
  const out: string[] = [];
  for (const path of sources()) {
    // The shared wrapper spreads its caller's props, including the label.
    if (rel(path) === "ui/Select.tsx") continue;
    for (const tag of flat(readFileSync(path, "utf8")).matchAll(/<(select|input)\b([^>]*?)>/g)) {
      const attrs = tag[2];
      if (tag[1] === "input" && !attrs.includes('type="date"')) continue; // a placeholder names those
      if (!/aria-label|aria-labelledby|\sid=/.test(attrs)) out.push(rel(path));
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

  it("and the rest of the app is not getting worse", () => {
    expect(namelessControls().length).toBeLessThanOrEqual(7);
  });
});

/** Files with a modal dialog that never takes the keyboard. */
function untrappedDialogs(): string[] {
  return sources()
    .filter((path) => {
      const src = readFileSync(path, "utf8");
      // The hook has to be CALLED — an import left behind by a deleted call would
      // otherwise satisfy this, which is exactly how the check would rot.
      return src.includes('role="dialog"') && !/\buse(ModalDialog|FocusTrap)\(/.test(src);
    })
    .map(rel)
    // A floating, draggable DEV panel: deliberately NOT modal (no aria-modal), so
    // trapping the keyboard inside it would be the bug rather than the fix.
    .filter((p) => p !== "ui/PreviewPanel.tsx");
}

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
