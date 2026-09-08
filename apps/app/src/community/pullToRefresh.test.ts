/**
 * PullToRefresh's one contract, checked at the call sites.
 *
 * The component re-wires its native touch listeners whenever `onRefresh` changes
 * identity, and the gesture's state (`startY`, `active`, `armed`) lives in that
 * effect — so a re-render landing mid-drag re-runs it with `active` false, the
 * release is ignored, and `onEnd` returns before it can put the pull back. The
 * content stays pinned at its dragged-down offset with the spinner gap open
 * until the next touch. A bare arrow function passed as `onRefresh` is a new
 * identity on EVERY render, which makes that one fetch resolving away from a
 * pull. There is no component harness here, so the guard is a scan.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) sources(path, out);
    else if (/\.tsx$/.test(e.name) && !e.name.includes(".test.")) out.push(path);
  }
  return out;
}

/**
 * Whether `name` is stable across renders in this file: a cached resource's own
 * `refresh` (useCachedResource memoizes it), or a local const built by
 * useCallback.
 */
function isStable(name: string, src: string): boolean {
  if (/^[A-Za-z_$][\w$]*\.refresh$/.test(name)) return true;
  const decl = new RegExp(`const ${name.replace(/\$/g, "\\$")}\\s*=\\s*useCallback\\(`);
  if (decl.test(src)) return true;
  // Destructured straight off a hook: `const { refresh } = useCachedResource(...)`.
  return new RegExp(`const \\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*use[A-Z]`).test(src);
}

describe("every PullToRefresh", () => {
  it("is given a callback that keeps its identity", () => {
    const unstable: string[] = [];
    for (const path of sources(SRC)) {
      const src = readFileSync(path, "utf8");
      if (path.endsWith(join("ui", "PullToRefresh.tsx"))) continue; // the component itself
      const flat = src.replace(/\s*\n\s*/g, " ");
      for (const m of flat.matchAll(/<PullToRefresh\s+onRefresh=\{([^}]+)\}/g)) {
        const arg = m[1].trim();
        if (!isStable(arg, src)) unstable.push(`${path.slice(SRC.length)}: onRefresh={${arg}}`);
      }
    }
    expect(unstable).toEqual([]);
  });

  it("would catch a bare arrow, and accept the memoized forms", () => {
    // The scan is only worth having if it fails on the shape it looks for.
    expect(isStable("() => Promise.all([board.refresh()])", "")).toBe(false);
    expect(isStable("refresh", "const refresh = () => Promise.all([]);")).toBe(false);
    expect(isStable("refresh", "const refresh = useCallback(() => x, []);")).toBe(true);
    expect(isStable("classes.refresh", "")).toBe(true);
    expect(isStable("refresh", "const { data, refresh } = useCachedResource(k, f);")).toBe(true);
  });
});
