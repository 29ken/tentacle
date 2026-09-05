/**
 * A consent link that 404s is worse than no link, so the pages the app points at
 * have to be in the folder we actually deploy. This can't check that anyone has
 * deployed it — that half is DNS and lives in docs/RELEASE.md — but it does stop
 * a rename or a typo from pointing consent at a page apps/site never had.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PRIVACY_URL, TERMS_URL } from "./legalLinks.tsx";
import { SUPPORT_URL } from "./supportNote.ts";

const LINKED = [PRIVACY_URL, TERMS_URL, SUPPORT_URL];

/** `apps/site` is the deployable folder; an extensionless path is a Pages pretty URL. */
function sitePath(url: string): string {
  const { pathname } = new URL(url);
  const file = pathname.slice(1) + (pathname.includes(".") ? "" : ".html");
  return fileURLToPath(new URL(`../../../site/${file}`, import.meta.url));
}

describe("the pages the app links to", () => {
  it("all exist in apps/site", () => {
    expect(LINKED.filter((url) => !existsSync(sitePath(url)))).toEqual([]);
  });

  it("are all on the marketing host, over https", () => {
    expect(LINKED.filter((url) => !url.startsWith("https://jointentacle.com/"))).toEqual([]);
  });
});
