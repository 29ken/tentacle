/**
 * What a scan sweep decides to send.
 *
 * The two rules here are quietly load-bearing. Sending smallest-first means a library of
 * ordinary parts is never stuck behind one enormous scan, so an interrupted sweep has
 * delivered as many pieces as it could rather than as few. And holding back anything over
 * the threshold is what keeps a sixty-page import from starting a long upload on a
 * school's wifi without being asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// The scope manager captures localStorage when its module loads, so the fake has to exist
// before any import below runs — hence hoisted. It is what lets the parking be driven for
// real: the rows land under the account's scoped key.
const { storage } = vi.hoisted(() => {
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { storage };
});
vi.mock("../../api/scans.ts", () => ({
  listScans: vi.fn(async () => null),
  uploadScan: vi.fn(async () => "ok"),
  deleteScan: vi.fn(async () => true),
  fetchScan: vi.fn(async () => null),
  discardFetched: vi.fn(async () => undefined),
}));
vi.mock("./shelfPieces.ts", () => ({ notePiece: vi.fn(), pieceManifest: () => ({ pieces: {} }) }));

import { listScans } from "../../api/scans.ts";
import { accountScope } from "../../state/accountScope.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { parkedScans, useImports, type SavedImport } from "../../state/useImports.ts";
import {
  AUTO_UPLOAD_MAX,
  accountHasScan,
  knownScans,
  parkUnsentScans,
  planSweep,
  sweepScans,
  unsentScans,
} from "./scanSync.ts";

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

describe("what the account is known to hold is one session's knowledge", () => {
  const index = (...ids: string[]) => ({
    scans: ids.map((scan_id) => ({ scan_id, bytes: MB, created_at: "2026-09-01T00:00:00Z" })),
    used_bytes: 0,
    quota_bytes: 0,
  });

  beforeEach(() => {
    storage.clear();
    vi.mocked(listScans).mockReset();
    useCommunityAuth.setState({ token: null, user: null });
    accountScope.switchTo(null);
    useImports.setState({ list: [] });
  });

  it("is forgotten when the token changes, so the next account starts from 'not sent'", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    useImports.setState({ list: [scan("a", MB)] });
    vi.mocked(listScans).mockResolvedValueOnce(index("a"));
    await sweepScans();
    expect(accountHasScan("a")).toBe(true);
    expect([...knownScans()]).toEqual(["a"]);
    // The first account leaves; the next one imports the same part (same id — it is the
    // hash of the file). Nothing the new account holds has been asked about yet.
    useCommunityAuth.setState({ token: "gus-token" });
    expect(accountHasScan("a")).toBe(false);
    expect(knownScans().size).toBe(0);
    expect([...unsentScans([scan("a", MB)], knownScans())]).toEqual(["a"]);
  });

  it("parks the next account's copy of a scan the last account uploaded", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    useImports.setState({ list: [scan("a", MB)] });
    vi.mocked(listScans).mockResolvedValueOnce(index("a"));
    await sweepScans();
    // The next account, with no sweep landed yet, leaves with the same part on the device.
    useCommunityAuth.setState({ token: "gus-token" });
    accountScope.switchTo("gus");
    useImports.setState({ list: [scan("a", MB)] });
    expect(parkUnsentScans()).toBe(true);
    expect(parkedScans("gus").map((d) => d.id)).toEqual(["a"]);
    expect(useImports.getState().list).toEqual([]);
  });

  it("answers for what already waits under the name, not only for this call", () => {
    useCommunityAuth.setState({ token: "ken-token" });
    accountScope.switchTo("ken");
    storage.setItem("tentacle.imports.held::u:ken", JSON.stringify([scan("old", MB)]));
    useImports.setState({ list: [] });
    expect(parkUnsentScans()).toBe(true);
    accountScope.switchTo("gus");
    expect(parkUnsentScans()).toBe(false);
  });

  it("discards an index that arrives after the session it was asked for has ended", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    let answer!: (v: ReturnType<typeof index>) => void;
    vi.mocked(listScans).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const sweep = sweepScans();
    useCommunityAuth.setState({ token: "gus-token" });
    answer(index("a"));
    await sweep;
    expect(accountHasScan("a")).toBe(false);
  });
});
