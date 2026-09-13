/**
 * What a scan sweep decides to send.
 *
 * The two rules here are quietly load-bearing. Sending smallest-first means a library of
 * ordinary parts is never stuck behind one enormous scan, so an interrupted sweep has
 * delivered as many pieces as it could rather than as few. And holding back anything over
 * the threshold is what keeps a sixty-page import from starting a long upload on a
 * school's wifi without being asked.
 */
import { describe, expect, it } from "vitest";
import type { SavedImport } from "../../state/useImports.ts";
import { AUTO_UPLOAD_MAX, planSweep, unsentScans } from "./scanSync.ts";

const scan = (id: string, byteSize: number): SavedImport => ({
  id,
  kind: "pdf",
  title: id,
  source: "imslp",
  byteSize,
  pageCount: 4,
  intrinsicW: 595,
  intrinsicH: 842,
  addedAt: 1,
});

const MB = 1024 * 1024;

describe("planSweep", () => {
  it("sends only what the account is missing", () => {
    const here = [scan("a", MB), scan("b", MB), scan("c", MB)];
    const { queue } = planSweep(here, new Set(["b"]));
    expect(queue.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("sends nothing when the account already has it all", () => {
    const here = [scan("a", MB), scan("b", MB)];
    expect(planSweep(here, new Set(["a", "b"])).queue).toEqual([]);
  });

  it("sends smallest first", () => {
    const here = [scan("big", 20 * MB), scan("small", MB), scan("mid", 5 * MB)];
    const { queue } = planSweep(here, new Set());
    expect(queue.map((s) => s.id)).toEqual(["small", "mid", "big"]);
  });

  it("holds back anything over the threshold, and names it", () => {
    const here = [scan("ok", MB), scan("huge", AUTO_UPLOAD_MAX + 1)];
    const { queue, oversize } = planSweep(here, new Set());
    expect(queue.map((s) => s.id)).toEqual(["ok"]);
    expect(oversize).toEqual(["huge"]);
  });

  it("treats a scan exactly at the threshold as sendable", () => {
    const { queue, oversize } = planSweep([scan("edge", AUTO_UPLOAD_MAX)], new Set());
    expect(queue.map((s) => s.id)).toEqual(["edge"]);
    expect(oversize).toEqual([]);
  });

  it("never reports something the account already has as oversize", () => {
    // Otherwise a big scan that HAS been sent would nag to be sent for ever.
    const here = [scan("huge", AUTO_UPLOAD_MAX + 1)];
    expect(planSweep(here, new Set(["huge"])).oversize).toEqual([]);
  });

  it("is a no-op on an empty library", () => {
    expect(planSweep([], new Set())).toEqual({ queue: [], oversize: [] });
  });
});

describe("unsentScans", () => {
  it("names every scan the account is not known to hold, the oversize ones included", () => {
    // A sign-out is deciding what it may destroy: an oversize scan the player never chose
    // to send is still one only this device holds.
    const here = [scan("a", MB), scan("huge", AUTO_UPLOAD_MAX + 1), scan("c", MB)];
    expect([...unsentScans(here, new Set(["c"]))].sort()).toEqual(["a", "huge"]);
  });

  it("names everything when no sweep has asked the account yet", () => {
    expect([...unsentScans([scan("a", MB)], new Set())]).toEqual(["a"]);
  });
});
