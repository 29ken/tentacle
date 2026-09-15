/**
 * Shared-device races in the Community tab. On a class iPad accounts follow
 * each other minutes apart, so a result or a request that belongs to the
 * previous account must not land on the next.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isForCurrentSession, notificationTargetAction } from "./sessionRace.ts";

// There is no component harness here, so the wiring is read off the source:
// the decisions above are only worth having if CommunityView consults them.
const VIEW = readFileSync(
  fileURLToPath(new URL("./CommunityView.tsx", import.meta.url)),
  "utf8",
).replace(/\s*\n\s*/g, " ");

describe("CommunityView", () => {
  it("checks the token before applying or striking on a revalidation", () => {
    const me = /community\s*\.me\(token\)(.*?)\}, \[token\]\);/.exec(VIEW);
    expect(me).not.toBeNull();
    const then = /\.then\(\(p\) => \{(.*?)\}\)/.exec(me![1]);
    const katch = /\.catch\(\(e: unknown\) => \{(.*?)\}\);/.exec(me![1]);
    expect(then![1]).toMatch(/if \(!stillMine\(\)\) return;/);
    expect(katch![1]).toMatch(/if \(!stillMine\(\)\) return;/);
    expect(VIEW).toMatch(/stillMine = \(\) => isForCurrentSession\(token/);
  });

  it("consumes a notification target whether or not anyone is signed in", () => {
    const effect = /notificationTargetAction\(openTarget, token\)(.*?)\}, \[openTarget, token\]\);/.exec(VIEW);
    expect(effect).not.toBeNull();
    // onTargetOpened runs outside the "open" branch, so a drop consumes too.
    expect(effect![1]).toMatch(/\} onTargetOpened\?\.\(\);/);
  });
});

describe("a session revalidation that resolves late", () => {
  it("is applied only while its token is still the one signed in", () => {
    expect(isForCurrentSession("tok-a", "tok-a")).toBe(true);
    // A signed out, nobody in yet.
    expect(isForCurrentSession("tok-a", null)).toBe(false);
    // B signed in while A's request hung: A's profile must not become B's rename.
    expect(isForCurrentSession("tok-a", "tok-b")).toBe(false);
  });
});

describe("a notification target", () => {
  it("opens for the account it arrived under", () => {
    expect(notificationTargetAction({ kind: "class", classId: 3 }, "tok-a")).toBe("open");
  });

  it("is dropped, not queued, when nobody is signed in", () => {
    // Left in place it would fire for whoever signs in next.
    expect(notificationTargetAction({ kind: "class", classId: 3 }, null)).toBe("drop");
  });

  it("does nothing when there is no target", () => {
    expect(notificationTargetAction(null, "tok-a")).toBe("none");
    expect(notificationTargetAction(undefined, null)).toBe("none");
  });
});
