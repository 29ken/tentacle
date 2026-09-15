/**
 * The per-locale dictionaries must keep up with the JSX.
 *
 * i18n-dict/<locale>.ts is an exact-match table keyed by the English string the
 * DOM translator finds in a rendered text node or a text-bearing attribute. Add a
 * screen and its strings simply do not appear in it — nothing imports the
 * dictionary from the screen, so nothing breaks, and the screen quietly stays
 * English in all nine languages. That is how the eight dictionaries came to be
 * hundreds of strings behind the app.
 *
 * So: parse every .tsx under src/, collect the strings the translator will look
 * up, and require every locale to have an entry. The rule is deliberately narrow
 * — literals written directly in JSX, plus the ones a screen sets into state and
 * renders whole, which is where the translator's exact-match lookup is
 * guaranteed to land. Strings assembled at runtime, and the label tables in
 * plain .ts modules, are not checked here; a dictionary entry for one of those
 * is welcome but not enforced, which is why this file never fails on an entry
 * that no longer appears in the JSX.
 *
 * It does keep count of entries that appear NOWHERE — not in the JSX, not in any
 * .ts module, not in the server's Python — because those only ever grow: a string
 * renamed at its call site gets a new entry and keeps the old one, and after a
 * year the eight lazy chunks each carried a hundred dead lines a translator could
 * not tell from live ones. Opt in with I18N_ORPHANS=1 to see the list as a failing
 * diff and prune it; the default run stays quiet, since the cost is bytes and
 * confusion, never a wrong screen.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import de from "./i18n-dict/de.ts";
import es from "./i18n-dict/es.ts";
import fr from "./i18n-dict/fr.ts";
import it_ from "./i18n-dict/it.ts";
import ja from "./i18n-dict/ja.ts";
import ko from "./i18n-dict/ko.ts";
import ru from "./i18n-dict/ru.ts";
import zh from "./i18n-dict/zh.ts";

const DICTS: Record<string, Record<string, string>> = { de, es, fr, it: it_, ja, ko, ru, zh };

/**
 * Stays English on purpose, so it needs no entry.
 *
 * Units and note names must not be translated at all (i18n.ts leans on exactly
 * that: "A4" and "Hz" are never keys, so a tuner readout passes through). The
 * rest are glyph button labels, brand names, sample data, and a scale query the
 * parser only accepts in English. Adding a string here is a decision that it
 * reads the same in every language — not a way to skip translating it.
 */
const KEEP_ENGLISH = new Set([
  // NOTE: the account-deletion confirmation token ("DELETE") is NOT listed here.
  // It is typed by the user and compared literally, so translating it made account
  // deletion impossible in all eight non-English locales — the prompt asked for 削除
  // and the gate still wanted DELETE. It is now marked `translate="no"` at the call
  // site in settings/SettingsView.tsx, which takes it out of this scan entirely.
  // If those markers are ever removed, this test will demand a dictionary entry for
  // it again — and that is the moment to remember why it must not have one.
  "A4",
  "A=",
  "(m",
  "BPM",
  "BPM ·",
  "bpm",
  "Hz",
  "d",
  "h",
  "hr",
  "i",
  "m",
  "min",
  "ms",
  "s",
  "mm.",
  "p.",
  "dB over gate) ·",
  "s · level",
  "poco rit.",
  "g harmonic minor 2 oct",
  "python -m app.library.ingest",
  "python -m app.library.ingest_thesession",
  "Tentacle",
  "Inky",
  "Anna K",
  "Sonata No. 1",
]);

/** Attributes the translator rewrites (ATTRS in i18n.ts). */
const ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);

/** Elements whose text the translator skips (`skip` in i18n.ts). */
const SKIP_TAGS = new Set(["script", "style", "textarea", "noscript"]);

/**
 * The entities React decodes before the text ever reaches a text node. Only the
 * ones the app actually writes; an unknown entity is left alone, which at worst
 * asks for an entry nobody needs.
 */
const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  times: "×",
  middot: "·",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  deg: "°",
  bull: "•",
  plusmn: "±",
  laquo: "«",
  raquo: "»",
};

function decode(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const hex = ent[1] === "x" || ent[1] === "X";
      return String.fromCodePoint(parseInt(hex ? ent.slice(2) : ent.slice(1), hex ? 16 : 10));
    }
    return Object.hasOwn(ENTITIES, ent) ? ENTITIES[ent] : whole;
  });
}

/** Exactly what doText/doAttrs look up: entities resolved, whitespace collapsed. */
function key(raw: string): string {
  return decode(raw).replace(/\s+/g, " ").trim();
}

/**
 * A JS string escape, resolved the way the engine resolves it before the text is
 * ever rendered. The JSX scan reads literals through the TypeScript AST, which
 * hands back the decoded value; the orphan corpus below is raw source text, so a
 * message written as "\u2014" reached it as six characters. That is how the
 * prune once took the live http-refusal error out of every dictionary: its dash
 * is written that way in api/client.ts, the substring check could not find the
 * key, and the string went English in all eight locales.
 */
function unescapeJs(s: string): string {
  return s
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Skipped by the translator, so not required in the dictionaries. */
function translatable(k: string): boolean {
  return k !== "" && /[A-Za-z]/.test(k);
}

/** Every .tsx under src/, tests excluded. */
function screens(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "i18n-dict") screens(path, out);
    } else if ((name.endsWith(".tsx") || name.endsWith(".ts")) && !name.includes(".test.")) {
      // .ts too: a label table in a plain module calls tf() as well, and that call
      // is the only thing the visitor can find there (no JSX in a .ts file).
      out.push(path);
    }
  }
  return out;
}

/** True inside <svg>, <script>, a contentEditable, or an opted-out subtree. */
function inSkippedSubtree(node: ts.Node, src: ts.SourceFile): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    const opening = ts.isJsxElement(n)
      ? n.openingElement
      : ts.isJsxSelfClosingElement(n)
        ? n
        : undefined;
    if (!opening) continue;
    const tag = opening.tagName.getText(src);
    if (tag === "svg" || SKIP_TAGS.has(tag)) return true;
    for (const attr of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attr)) continue;
      const name = attr.name.getText(src);
      const init = attr.initializer;
      const value = init && ts.isStringLiteral(init) ? init.text : "";
      if (name === "translate" && value === "no") return true;
      if (name === "className" && value.split(/\s+/).includes("notranslate")) return true;
      if (name === "contentEditable") return true;
    }
  }
  return false;
}

/**
 * The string literals an expression can evaluate to, whole.
 *
 * `{cond ? "Ask to join" : "Create"}` renders one of two complete text nodes, and
 * `aria-label={open ? "Close" : "Open"}` one of two complete attribute values, so
 * each arm is exactly what the translator looks up — but for a long time only a
 * bare `{"literal"}` was collected, and two hundred strings that lived behind a
 * ternary stayed English in every locale while this test stayed green. Descend
 * through the operators that pass a value through unchanged (the conditional, the
 * `||` / `??` fallbacks, parentheses); a `+`, a call, or a template with holes
 * produces a string the translator will not find as a key, so those stop the walk.
 */
function literalLeaves(e: ts.Expression): (ts.StringLiteral | ts.NoSubstitutionTemplateLiteral)[] {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e];
  if (ts.isParenthesizedExpression(e)) return literalLeaves(e.expression);
  if (ts.isConditionalExpression(e)) return [...literalLeaves(e.whenTrue), ...literalLeaves(e.whenFalse)];
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    // `a || "fallback"` and `a ?? "fallback"` render either side whole; in
    // `{ok && "Saved"}` only the right side is ever text — the left is the test.
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...literalLeaves(e.left), ...literalLeaves(e.right)];
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return literalLeaves(e.right);
  }
  return [];
}

/** Every string the DOM translator is guaranteed to look up, with where it came from. */
function rendered(): Map<string, string[]> {
  const root = new URL(".", import.meta.url).pathname;
  const found = new Map<string, string[]>();
  const add = (raw: string, file: string, node: ts.Node, src: ts.SourceFile) => {
    const k = key(raw);
    if (!translatable(k)) return;
    const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
    const where = `${file.slice(root.length)}:${line}`;
    const seen = found.get(k);
    if (seen) seen.push(where);
    else found.set(k, [where]);
  };
  for (const file of screens(root)) {
    const src = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) {
        if (!inSkippedSubtree(node, src)) add(node.text, file, node, src);
      } else if (ts.isJsxAttribute(node) && ATTRS.has(node.name.getText(src))) {
        const init = node.initializer;
        if (init && !inSkippedSubtree(node, src)) {
          if (ts.isStringLiteral(init)) add(init.text, file, node, src);
          else if (ts.isJsxExpression(init) && init.expression) {
            for (const lit of literalLeaves(init.expression)) add(lit.text, file, node, src);
          }
        }
      } else if (
        ts.isJsxExpression(node) &&
        node.parent &&
        (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
      ) {
        // {"a literal"} as a child renders as its own text node — and so does each
        // arm of {busy ? "Sending…" : "Turn in"}, which is what literalLeaves walks.
        if (node.expression && !inSkippedSubtree(node, src)) {
          for (const lit of literalLeaves(node.expression)) add(lit.text, file, node, src);
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "tf" &&
        node.arguments.length >= 1
      ) {
        // tf("Delete {name}", …) — the TEMPLATE is the key (i18n.ts). Both the module
        // function and the `const tf = useTf()` binding are called `tf` on purpose.
        const a = node.arguments[0];
        if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) {
          add(a.text, file, node, src);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
    // A message set through state and rendered as `{error}` is a text node too;
    // the walk above cannot see it because the literal sits in a call.
    for (const [literal, node] of stateMessages(src)) add(literal, file, node, src);
  }
  return found;
}

/**
 * The identifiers an expression can render whole, walking the same operators
 * literalLeaves does: `{error}`, `{error ?? hint}`, `{busy && error}` each put the
 * value on screen as its own text node, while `{phase === "idle" && …}` only
 * compares it.
 */
function renderedNames(e: ts.Expression): string[] {
  if (ts.isIdentifier(e)) return [e.text];
  if (ts.isParenthesizedExpression(e)) return renderedNames(e.expression);
  if (ts.isConditionalExpression(e)) return [...renderedNames(e.whenTrue), ...renderedNames(e.whenFalse)];
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...renderedNames(e.left), ...renderedNames(e.right)];
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return renderedNames(e.right);
  }
  return [];
}

/**
 * The messages a screen sets into state and later renders whole.
 *
 * `setLoadError("This part has no playable notes (rests only).")` on one side of
 * a component and `{loadError}` on the other: the string reaches the DOM as its
 * own text node and the translator looks it up exactly as it would a literal
 * written in the JSX — but the JSX scan never sees it, since the literal is a
 * call argument and the child is an identifier. That is how the rests-only
 * message went English in every locale when its wording changed, and how the
 * prune, finding nothing that rendered the old wording, was right to drop the
 * entry. So pair each `const [value, setValue] = useState(…)` with its setter:
 * a whole literal handed to the setter, in a file where the value renders whole
 * as a child, is a key the dictionaries have to carry.
 */
function stateMessages(src: ts.SourceFile): Map<string, ts.Node> {
  const setters = new Map<string, string>();
  const find = (n: ts.Node): void => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isArrayBindingPattern(n.name) &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      ts.isIdentifier(n.initializer.expression) &&
      n.initializer.expression.text === "useState"
    ) {
      const [value, setter] = n.name.elements;
      if (
        value &&
        setter &&
        ts.isBindingElement(value) &&
        ts.isBindingElement(setter) &&
        ts.isIdentifier(value.name) &&
        ts.isIdentifier(setter.name)
      ) {
        setters.set(setter.name.text, value.name.text);
      }
    }
    ts.forEachChild(n, find);
  };
  find(src);
  const out = new Map<string, ts.Node>();
  if (!setters.size) return out;
  const shown = new Set<string>();
  const set: { literal: string; node: ts.Node; value: string }[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isJsxExpression(n) &&
      n.expression &&
      n.parent &&
      (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent)) &&
      !inSkippedSubtree(n, src)
    ) {
      for (const name of renderedNames(n.expression)) shown.add(name);
    } else if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      setters.has(n.expression.text) &&
      n.arguments.length === 1
    ) {
      const value = setters.get(n.expression.text)!;
      for (const lit of literalLeaves(n.arguments[0])) set.push({ literal: lit.text, node: n, value });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  for (const { literal, node, value } of set) {
    if (shown.has(value) && !out.has(literal)) out.set(literal, node);
  }
  return out;
}

describe("literalLeaves", () => {
  const leaves = (code: string) => {
    const src = ts.createSourceFile("x.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const out: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isJsxExpression(n) && n.expression) out.push(...literalLeaves(n.expression).map((l) => l.text));
      ts.forEachChild(n, visit);
    };
    visit(src);
    return out;
  };

  it("sees every arm a conditional or fallback can render whole", () => {
    // Each of these renders as one complete text node, so each is a key the
    // translator will look up — and each was invisible to this scan for months.
    expect(leaves(`<b>{busy ? "Sending…" : mode === "join" ? "Ask to join" : "Create"}</b>`)).toEqual([
      "Sending…",
      "Ask to join",
      "Create",
    ]);
    expect(leaves(`<b>{name || "Someone"}</b>`)).toEqual(["Someone"]);
    expect(leaves(`<b>{label ?? ("Untitled")}</b>`)).toEqual(["Untitled"]);
    expect(leaves(`<b>{ok && "Saved"}</b>`)).toEqual(["Saved"]);
    expect(leaves(`<i aria-label={open ? "Close" : "Open"} />`)).toEqual(["Close", "Open"]);
  });

  it("stops at anything that builds a string the translator will not find", () => {
    expect(leaves("<b>{`${n} takes`}</b>")).toEqual([]);
    expect(leaves(`<b>{"Delete " + name}</b>`)).toEqual([]);
    expect(leaves(`<b>{label(kind)}</b>`)).toEqual([]);
  });
});

/**
 * `n === 1 ? "" : "s"` — a plural spliced onto a word as its own fragment.
 *
 * Written straight into JSX (`{n} take{n === 1 ? "" : "s"}`) it renders THREE text
 * nodes, and the middle one, "s", is a key no dictionary can carry: the translator
 * turned "take" into テイク and left the s where it was, so the account tab read
 * "3 テイクs". Written inside a template (`${n} take${…}`) it renders ONE node, "3
 * takes", which no exact-match key will ever equal either — the count has to go
 * through tf("{n} takes", { n }) for a locale to put its number where it belongs.
 * The scan only ever asked for the fragments to be translated, which is exactly how
 * the splices survived it, so the pattern is counted out of the source directly.
 */
function splicedPlurals(): { node: string[]; template: string[] } {
  const root = new URL(".", import.meta.url).pathname;
  const node: string[] = [];
  const template: string[] = [];
  const arm = (e: ts.Expression): string | null =>
    ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text : null;
  const isSplice = (e: ts.Node): e is ts.ConditionalExpression => {
    if (!ts.isConditionalExpression(e)) return false;
    const arms = [arm(e.whenTrue), arm(e.whenFalse)];
    return arms.includes("") && (arms.includes("s") || arms.includes("es"));
  };
  for (const file of screens(root)) {
    if (!file.endsWith(".tsx")) continue;
    const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (n: ts.Node): void => {
      if (isSplice(n)) {
        const line = src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
        const where = `${file.slice(root.length)}:${line}`;
        // Directly under a JsxExpression the "s" is its own text node; anywhere
        // else (a template span, a concatenation) it is part of a built string.
        (ts.isJsxExpression(n.parent) ? node : template).push(where);
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return { node, template };
}

/**
 * A count whose unit is styled apart from its number.
 *
 * The streak readouts paint the number big in the streak hue and the unit small
 * and grey in an <em> beside it — the styling hangs off the em, so the two cannot
 * be one tf() phrase: "3 days" inside the em shrank the number to unit size and
 * lost the hero its headline, and the same phrase outside the em would lose the
 * unit its styling. What keeps such a readout translatable instead is that every
 * text node is a whole dictionary word — the number on its own, which is never
 * looked up, then an em whose every arm is a bare unit. Read that shape out of
 * the spans with the given class that hold an em (the class is shared with the
 * plain figures around it, which have no unit): the expressions that are their
 * direct children (the count), and the words the em can render (the unit).
 */
function styledCount(file: string, className: string): { count: string[]; units: string[] } {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const count: string[] = [];
  const units: string[] = [];
  const hasClass = (el: ts.JsxElement) =>
    el.openingElement.attributes.properties.some(
      (a) =>
        ts.isJsxAttribute(a) &&
        a.name.getText(src) === "className" &&
        a.initializer !== undefined &&
        ts.isStringLiteral(a.initializer) &&
        a.initializer.text === className,
    );
  const isEm = (n: ts.JsxChild): n is ts.JsxElement =>
    ts.isJsxElement(n) && n.openingElement.tagName.getText(src) === "em";
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) && hasClass(n) && n.children.some(isEm)) {
      for (const child of n.children) {
        // A JsxExpression with no expression is a comment; the ones that carry
        // one are the text nodes the count renders as.
        if (ts.isJsxExpression(child) && child.expression) count.push(child.expression.getText(src));
        if (isEm(child)) {
          for (const inner of child.children) {
            if (ts.isJsxText(inner)) {
              if (key(inner.text)) units.push(key(inner.text));
            } else if (ts.isJsxExpression(inner) && inner.expression) {
              units.push(...literalLeaves(inner.expression).map((l) => key(l.text)));
            }
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return { count, units };
}

describe("the streak readouts", () => {
  const root = new URL(".", import.meta.url).pathname;

  for (const [file, className] of [
    ["quests/widgets.tsx", "streak-count"],
    ["quests/QuestsView.tsx", "widget-big"],
  ]) {
    it(`${file} keeps the number outside the em and a whole word inside it`, () => {
      const { count, units } = styledCount(join(root, file), className);
      // The count is the bare streak, its own text node at headline size; the em
      // renders one whole word per arm, each a key every dictionary carries — a
      // spliced "s" would show up here as an empty arm and an "s".
      expect(count).toEqual(["streak"]);
      expect(units).toEqual(["day", "days"]);
      for (const locale of Object.keys(DICTS)) {
        for (const unit of units) expect(DICTS[locale], `${locale}: ${unit}`).toHaveProperty(unit);
      }
    });
  }
});

describe("a count and its unit are one phrase", () => {
  const found = splicedPlurals();

  it("never renders a plural \"s\" as a text node of its own", () => {
    // The home streak widget, the piece rows, the page organizer's header and the
    // rest each did this once; every one now says the whole word or the whole
    // count through tf(), and this is what keeps them that way — the fragment
    // keys ("take", "run", "day") are still in the dictionaries, so the coverage
    // test alone would let a splice back in.
    expect(found.node).toEqual([]);
  });

  it("builds no count+unit string in the screens this section owns", () => {
    expect(found.template.filter((w) => /^(ui|onboarding|skins|quests)\//.test(w))).toEqual([]);
  });

  it("and the rest of the app is not growing new ones", () => {
    // Other sections' screens still assemble "3 takes" in a template, which no
    // dictionary key can match; lower the ceiling as each moves to tf(). It sits
    // exactly on today's count on purpose: with slack in it, a screen that had
    // moved to tf() could slide back to a template and still fit under it, so
    // the number has to move in the same change as the screen, either way.
    expect(found.template.length).toBeLessThanOrEqual(15);
  });
});

describe("stateMessages", () => {
  const messages = (code: string) => {
    const src = ts.createSourceFile("x.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return [...stateMessages(src).keys()];
  };

  it("finds a message set into state and rendered as its own text node", () => {
    // The rests-only load error, in the shape live/PlayAlong.tsx gives it: the
    // literal is a setter argument, the text node an identifier, and the JSX walk
    // sees neither.
    expect(
      messages(`
        const [loadError, setLoadError] = useState<string | null>(null);
        useEffect(() => { if (bad) setLoadError("This part has no playable notes (rests only)."); });
        return <p>{loadError}</p>;
      `),
    ).toEqual(["This part has no playable notes (rests only)."]);
    expect(
      messages(`
        const [err, setErr] = useState<string | null>(null);
        const go = () => setErr(offline ? "You're offline." : "Couldn't save.");
        return <p>{busy && (err ?? hint)}</p>;
      `),
    ).toEqual(["You're offline.", "Couldn't save."]);
  });

  it("leaves a state value that is only ever compared, or built at runtime", () => {
    // "idle" is a phase, not a message: nothing renders it. And a message the
    // setter assembles is no more a key here than it would be in the JSX.
    expect(
      messages(`
        const [phase, setPhase] = useState("idle");
        setPhase("idle");
        return <p>{phase === "idle" && "Ready"}</p>;
      `),
    ).toEqual([]);
    expect(
      messages(`
        const [err, setErr] = useState<string | null>(null);
        setErr("Couldn't open " + name);
        return <p>{err}</p>;
      `),
    ).toEqual([]);
  });
});

describe("unescapeJs", () => {
  it("reads a message the way the engine will render it", () => {
    // The dash that hid a live key from the orphan scan, in both escape forms.
    expect(unescapeJs("over an unencrypted (http) connection \\u2014 set")).toBe(
      "over an unencrypted (http) connection — set",
    );
    expect(unescapeJs("\\u{1F3B6} play")).toBe("🎶 play");
  });
});

describe("locale dictionaries cover the JSX", () => {
  const found = rendered();
  const strings = [...found].filter(([k]) => !KEEP_ENGLISH.has(k));

  it("finds the strings to check", () => {
    // A parser or path change that quietly stopped finding anything would make
    // every assertion below pass on an empty set.
    expect(strings.length).toBeGreaterThan(1000);
  });

  for (const locale of Object.keys(DICTS)) {
    it(`${locale} has an entry for every string rendered in JSX`, () => {
      const dict = DICTS[locale];
      const missing = strings
        .filter(([k]) => !Object.hasOwn(dict, k))
        .map(([k, where]) => `${JSON.stringify(k)} (${where[0]})`);
      // Translate the string in all eight dictionaries, or — if it genuinely
      // reads the same in every language — add it to KEEP_ENGLISH above.
      expect(missing).toEqual([]);
    });
  }

  it("keeps the same key set in every locale", () => {
    // They are generated together and drift together; a one-locale edit is a bug.
    const [first, ...rest] = Object.keys(DICTS);
    const expected = Object.keys(DICTS[first]).sort();
    for (const locale of rest) {
      expect({ locale, keys: Object.keys(DICTS[locale]).sort() }).toEqual({ locale, keys: expected });
    }
  });

  it("never keeps a string English by simply leaving it out", () => {
    // KEEP_ENGLISH is the opt-out, and it only means anything if the strings on
    // it are actually still rendered somewhere.
    expect([...KEEP_ENGLISH].filter((k) => !found.has(k))).toEqual([]);
  });

  it.runIf(process.env.I18N_ORPHANS)("carries no entry that nothing anywhere renders", () => {
    // A key must be a whole rendered text: something in the client, or a message
    // the server sends that the client shows verbatim, has to contain it. The
    // corpora are normalised the way keys are — entities decoded, whitespace
    // collapsed — so a sentence wrapped across JSX lines still counts as present.
    // The JSX strings collected above are checked by construction; this is for
    // the rest: label tables, tf() templates, server copy.
    const corpus = (dir: string, ext: RegExp) => {
      const out: string[] = [];
      const walk = (d: string) => {
        for (const name of readdirSync(d)) {
          const path = join(d, name);
          if (statSync(path).isDirectory()) {
            if (name !== "i18n-dict" && name !== "node_modules") walk(path);
          } else if (ext.test(name) && !name.includes(".test.")) out.push(readFileSync(path, "utf8"));
        }
      };
      walk(dir);
      return key(unescapeJs(out.join("\n")));
    };
    const root = new URL(".", import.meta.url).pathname;
    const text = corpus(root, /\.tsx?$/) + "\n" + corpus(join(root, "../../server/app"), /\.py$/);
    const orphans = Object.keys(DICTS.ja).filter((k) => !found.has(k) && !text.includes(k));
    expect(orphans).toEqual([]);
  });

  it("keeps every {placeholder} of a template in every translation", () => {
    // A translation that drops "{name}" renders "Delete" with nothing to delete;
    // one that invents a placeholder renders it literally. Reordering is fine —
    // that is the point of a template.
    const holes = (t: string) => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const bad: string[] = [];
    for (const [k] of strings) {
      const want = holes(k);
      if (!want.length) continue;
      for (const locale of Object.keys(DICTS)) {
        const v = DICTS[locale][k];
        if (v !== undefined && JSON.stringify(holes(v)) !== JSON.stringify(want)) {
          bad.push(`${locale}: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
