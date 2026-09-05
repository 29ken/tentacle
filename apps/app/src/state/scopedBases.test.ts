/**
 * Every base key a store scopes with `scopedKey()` must also be listed in
 * SCOPED_BASES — that list is what the sign-out purge, account deletion, the
 * rename and first-run adoption iterate. A store that scopes its key but skips
 * the list gets none of those: its per-account bucket sits in localStorage after
 * sign-out, naming the account that used the device, and a rename orphans it.
 *
 * This keeps being missed one store at a time (see the tentacle.lessons.v1 and
 * tentacle.deep.gacha.v1 notes in accountScope.ts, and the three keys added
 * beside them), and nothing about a missing entry is visible at the call site —
 * so the check is a scan of the source rather than a test of one store.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SCOPED_BASES } from "./accountScope.ts";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(e.name) || e.name.includes(".test.")) return [];
    // The manager itself declares the list; markScope builds key FAMILIES with
    // scopeSuffix (one key per document), which by design cannot sit in it.
    return e.name === "accountScope.ts" ? [] : [path];
  });
}

/** The base key(s) an argument to scopedKey() stands for: a literal, a `const`
 *  holding one or an array of them, or a `for (const k of THOSE)` binding. */
function resolve(arg: string, src: string, depth = 0): string[] {
  const literal = arg.match(/^["'`](.+)["'`]$/);
  if (literal) return [literal[1]];
  if (depth > 2 || !/^[A-Za-z_$][\w$]*$/.test(arg)) return [];
  const decl = src.match(new RegExp(`const ${arg}\\s*(?:=|of)\\s*([^;\\n]+)`));
  if (!decl) return [];
  const strings = [...decl[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
  return strings.length > 0 ? strings : resolve(decl[1].trim(), src, depth + 1);
}

/** base key -> the file that scopes with it. */
function scopedBasesInSource(): Map<string, string> {
  const found = new Map<string, string>();
  for (const path of sources(SRC)) {
    const src = readFileSync(path, "utf8");
    for (const m of src.matchAll(/\bscopedKey\(\s*([^),]+?)\s*\)/g)) {
      for (const base of resolve(m[1], src)) found.set(base, path.slice(SRC.length));
    }
  }
  return found;
}

describe("SCOPED_BASES", () => {
  it("lists every base key the app actually scopes", () => {
    const unlisted = [...scopedBasesInSource()]
      .filter(([base]) => !(SCOPED_BASES as readonly string[]).includes(base))
      .map(([base, file]) => `${base} (${file})`);
    expect(unlisted).toEqual([]);
  });

  it("finds the call sites at all — a scan that matches nothing proves nothing", () => {
    const found = scopedBasesInSource();
    expect(found.size).toBeGreaterThan(20);
    expect(found.has("tentacle.history.v1")).toBe(true);
    // The three this test was written for: scoped at the call site, unlisted, so
    // never purged on sign-out, never moved on rename.
    expect(found.has("tentacle.practice.dailyTargetMin")).toBe(true);
    expect(found.has("tentacle.support.v1")).toBe(true);
    expect(found.has("tentacle.deep.cheered")).toBe(true);
  });
});
