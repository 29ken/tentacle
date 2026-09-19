import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../../api/marks.ts", () => ({
  MarksConflict: class MarksConflict extends Error {
    constructor(
      readonly doc: string | null,
      readonly rev: number,
    ) {
      super("marks changed on another device");
      this.name = "MarksConflict";
    }
  },
  MarksUpgradeRequired: class MarksUpgradeRequired extends Error {
    constructor(readonly detail: string) {
      super(detail);
      this.name = "MarksUpgradeRequired";
    }
  },
  fetchMarks: vi.fn(),
  // The factory is hoisted above every top-level binding, so the default lives inline.
  pushMarks: vi.fn(async (_scoreId: string, _doc: string, rev: number): Promise<number | false> => rev),
}));

/** What the server answers a push with when nothing was there: the revision it was handed. */
const echoRev = async (_scoreId: string, _doc: string, rev: number): Promise<number | false> => rev;

import { MarksConflict, MarksUpgradeRequired, fetchMarks, pushMarks } from "../../api/marks.ts";
import { clearNotices, peekNotices } from "../../ui/notices.ts";
import { serializeDoc } from "./markDoc.ts";
import { isPending, notePending } from "./markPending.ts";
import { createMarkSync } from "./markSync.ts";
import { marksUpgradeRequired, resetMarksUpgradeRequired } from "./markUpgrade.ts";
import type { Mark, MarkDoc, StampMark } from "./types.ts";

const stamp = (id: string, at: number): StampMark => ({
  kind: "stamp",
  symbol: "bowDown",
  id,
  at,
  layer: "student",
  anchor: { kind: "note", measure: 1, staff: 0, noteIndex: 0, dx: 0, dy: 0 },
});

const doc = (scoreId: string, marks: Mark[], rev = 0): MarkDoc => ({ scoreId, marks, rev });

/** A sync wired to a plain variable instead of the store — the deps are the whole seam. */
const harness = (initial: MarkDoc, owner: string | null = null) => {
  let live = initial;
  let openId: string | null = initial.scoreId;
  const sync = createMarkSync({
    merge: (fn) => {
      live = fn(live);
    },
    current: () => live,
    openScoreId: () => openId,
    owner: () => owner,
    // Long enough that no upload timer fires inside a test: these are about the READ lane.
    delayMs: 10 * 60 * 1000,
  });
  return {
    sync,
    current: () => live,
    moveTo: (id: string | null) => (openId = id),
    signIn: (who: string | null) => (owner = who),
  };
};

const remoteBody = (d: MarkDoc) => ({
  score_id: d.scoreId,
  doc: serializeDoc(d),
  rev: d.rev,
  updated_at: "2026-08-24T00:00:00Z",
});

const ids = (d: MarkDoc): string[] => d.marks.map((m) => m.id).sort();
/** What a `fetchMarks` call resolves to — so a deferred mock is typed, not cast. */
type Remote = Awaited<ReturnType<typeof fetchMarks>>;
const mocked = vi.mocked(fetchMarks);

const pushed = vi.mocked(pushMarks);

beforeEach(() => {
  mocked.mockReset();
  pushed.mockClear();
});

describe("pull", () => {
  it("folds the account's marks into the open document", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("b", 200)])));
    const h = harness(doc("s1", [stamp("a", 100)]));
    await h.sync.pull("s1");
    expect(ids(h.current())).toEqual(["a", "b"]);
  });

  it("discards a response that lands after the reader moved on", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("b", 200)])));
    const h = harness(doc("s1", [stamp("a", 100)]));
    h.moveTo("s2");
    await h.sync.pull("s1");
    expect(ids(h.current())).toEqual(["a"]);
  });
});

describe("pull de-duplication", () => {
  it("serves a burst for the SAME score from one request", async () => {
    // A foreground can deliver `visibilitychange` more than once; every one of them refreshes.
    let release!: (v: Remote) => void;
    mocked.mockImplementation(() => new Promise<Remote>((res) => (release = res)));
    const h = harness(doc("s1", [stamp("a", 100)]));
    const all = Promise.all([h.sync.pull("s1"), h.sync.pull("s1"), h.sync.pull("s1")]);
    expect(mocked).toHaveBeenCalledTimes(1);
    release(remoteBody(doc("s1", [stamp("b", 200)])));
    await all;
    expect(ids(h.current())).toEqual(["a", "b"]);
  });

  it("does not fold a DIFFERENT score into the one in flight", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", []));
    await Promise.all([h.sync.pull("s1"), h.sync.pull("s2")]);
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it("fetches again on the next refresh once the first has settled", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", []));
    await h.sync.pull("s1");
    await h.sync.pull("s1");
    expect(mocked).toHaveBeenCalledTimes(2);
  });

  it("clears the guard even when the request rejects", async () => {
    mocked.mockRejectedValueOnce(new Error("offline"));
    const h = harness(doc("s1", []));
    await expect(h.sync.pull("s1")).rejects.toThrow("offline");
    mocked.mockResolvedValue(null);
    await h.sync.pull("s1");
    expect(mocked).toHaveBeenCalledTimes(2);
  });
});

describe("a change of account mid-flight", () => {
  // The shared-iPad case: student A's fetch is still out when A signs out and B signs in on
  // the same open score. Nothing A's account holds may reach B's document or B's account.

  it("discards a pull that lands after the account changed", async () => {
    let release!: (v: Remote) => void;
    mocked.mockImplementation(() => new Promise<Remote>((res) => (release = res)));
    const h = harness(doc("s1", [stamp("b-own", 100)]), "b");
    const inFlight = h.sync.pull("s1");
    h.signIn("a");
    release(remoteBody(doc("s1", [stamp("b-remote", 200)])));
    await inFlight;
    expect(ids(h.current())).toEqual(["b-own"]);
  });

  it("does not hand the next account the previous one's in-flight fetch", async () => {
    const releases: Array<(v: Remote) => void> = [];
    mocked.mockImplementation(() => new Promise<Remote>((res) => releases.push(res)));
    const h = harness(doc("s1", []), "a");
    const first = h.sync.pull("s1");
    h.signIn("b");
    const second = h.sync.pull("s1"); // the re-open under B must fetch B's copy, not share A's
    expect(mocked).toHaveBeenCalledTimes(2);
    releases[0](remoteBody(doc("s1", [stamp("a-remote", 100)])));
    releases[1](remoteBody(doc("s1", [stamp("b-remote", 200)])));
    await Promise.all([first, second]);
    expect(ids(h.current())).toEqual(["b-remote"]);
  });

  it("drops a queued upload instead of sending it under the next account", async () => {
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    h.sync.queue(h.current());
    h.sync.drop();
    await h.sync.flush();
    expect(pushed).not.toHaveBeenCalled();
  });

  it("skips an upload queued by an account that has since signed out", async () => {
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    h.sync.queue(h.current());
    h.signIn(null);
    await h.sync.flush();
    expect(pushed).not.toHaveBeenCalled();
  });

  it("still uploads for the account that queued it", async () => {
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    h.sync.queue(h.current());
    await h.sync.flush();
    expect(pushed).toHaveBeenCalledTimes(1);
  });
});

/**
 * The account holding nothing for a score is exactly when the device's copy is the only
 * one there is — drawn offline, or by a push that never landed. That case used to be the
 * early return, so it was the one case that never uploaded: the document waited for an
 * edit that might never come, and sign-out (which wipes the device's copy) then took it.
 */
describe("a score the account has never seen", () => {
  it("pushes the local document when the remote row is empty", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [])));
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    await h.sync.pull("s1");
    await h.sync.flush();
    expect(pushed).toHaveBeenCalledTimes(1);
  });

  it("pushes it when there is no remote row at all", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    await h.sync.pull("s1");
    await h.sync.flush();
    expect(pushed).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the device has nothing either", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", []), "a");
    await h.sync.pull("s1");
    await h.sync.flush();
    expect(pushed).not.toHaveBeenCalled();
  });

  it("does not push into an account that is no longer signed in", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", [stamp("a", 100)]), "a");
    const done = h.sync.pull("s1");
    h.signIn("b");
    await done;
    await h.sync.flush();
    expect(pushed).not.toHaveBeenCalled();
  });
});

/**
 * The unsynced marker is the only thing standing between a document the account never took
 * and the sign-out purge, and a push that succeeds proves the account holds THAT revision —
 * not the one the player drew while it was in the air. The reader is annotated continuously,
 * so an edit landing inside an upload's flight is the normal case, not a corner: its
 * `notePending` early-returns (the score is already listed), and clearing the marker for the
 * whole score on the older push's success left everything drawn since with no protection at
 * all. The next push failing — out of wifi, a 503 from an unconfigured marks db — is exactly
 * when that matters, and an upload failure deliberately raises no `saveFailed`.
 */
describe("the unsynced marker across an in-flight push", () => {
  /** markPending writes through the global `localStorage`; there is none in a node run. */
  const memoryLocalStorage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryLocalStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    pushed.mockReset();
    pushed.mockImplementation(echoRev);
  });

  it("keeps the score listed when a newer edit was queued mid-flight", async () => {
    let release!: (stored: number | false) => void;
    pushed.mockImplementation(() => new Promise<number | false>((res) => (release = res)));
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");

    h.sync.queue(doc("s1", [stamp("a", 100)], 4)); // the debounce fires: rev 4 goes up
    const inFlight = h.sync.flush();
    // The saver chains the write behind a microtask, so wait until the request is genuinely
    // in the air before drawing the next stroke — the whole point is that it lands mid-flight.
    await vi.waitFor(() => expect(pushed).toHaveBeenCalledTimes(1));
    h.sync.queue(doc("s1", [stamp("a", 100), stamp("b", 200)], 5)); // a stroke, mid-flight

    release(1);
    await inFlight;

    expect(isPending("anna", "s1")).toBe(true);
  });

  it("clears it once the newest queued revision is acknowledged", async () => {
    pushed.mockImplementation(echoRev);
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    h.sync.queue(doc("s1", [stamp("a", 100)], 4));
    await h.sync.flush();
    h.sync.queue(doc("s1", [stamp("a", 100), stamp("b", 200)], 5));
    await h.sync.flush();

    expect(isPending("anna", "s1")).toBe(false);
  });

  it("keeps it when the push itself fails", async () => {
    pushed.mockImplementation(async () => false); // offline / 413 / 503
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    h.sync.queue(doc("s1", [stamp("a", 100)], 4));
    await h.sync.flush();

    expect(isPending("anna", "s1")).toBe(true);
  });

  /**
   * The marker is also what gets an offline document up on the NEXT open. A relaunch has
   * emptied the in-memory queue, and the pull that open fires finds the account's copy a
   * subset of this device's — so the merge is a no-op and, before, nothing was pushed: the
   * strokes waited for the player to edit that same piece on that same device again.
   */
  it("pushes an unsynced document on open even when the pull brings nothing new", async () => {
    pushed.mockImplementation(echoRev);
    const stale = doc("s1", [stamp("a", 100)], 4); // what the account still holds
    mocked.mockResolvedValue(remoteBody(stale));
    const h = harness(doc("s1", [stamp("a", 100), stamp("b", 200)], 6), "anna");
    notePending("anna", "s1"); // the offline push never landed; the relaunch forgot the queue

    await h.sync.pull("s1");
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    expect(pushed.mock.calls[0][1]).toBe(serializeDoc(h.current())); // the whole local document
    expect(isPending("anna", "s1")).toBe(false);
  });

  it("still sends nothing on a no-op pull for a document the account has taken", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("a", 100)], 4)));
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    await h.sync.pull("s1");
    await h.sync.flush();

    expect(pushed).not.toHaveBeenCalled();
  });
});

/**
 * A push is guarded on what the ACCOUNT last showed this device, never on how much this
 * device has drawn. `doc.rev` counts local mutations — one sweep of the eraser is dozens
 * of them — so the device with the most unmerged work always holds the biggest number,
 * and a server ordering writes by it accepted an offline phone's document over the three
 * marks a shared iPad had pushed, with a 200 and nothing to merge. The revision the pull
 * returned is what has to travel with the write.
 */
describe("the revision a push is guarded on", () => {
  beforeEach(() => {
    pushed.mockReset();
    pushed.mockImplementation(echoRev);
  });

  it("sends the revision the account showed us, not the local counter", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("remote", 200)], 100)));
    const h = harness(doc("s1", [stamp("local", 100)], 140), "anna");
    await h.sync.pull("s1");
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    expect(pushed.mock.calls[0][3]).toBe(100);
  });

  it("sends null when the account holds nothing, which is not the same as no guard", async () => {
    mocked.mockResolvedValue(null);
    const h = harness(doc("s1", [stamp("a", 100)], 7), "anna");
    await h.sync.pull("s1");
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    expect(pushed.mock.calls[0][3]).toBeNull();
  });

  /**
   * A push for a score no pull has answered for used to go out with NO guard, which put it
   * on the server's compatibility path — the ordering by `doc.rev` the guard exists to
   * replace. The open's pull is not awaited and a flush on backgrounding skips the debounce,
   * so "open, stamp, switch apps" on slow wifi overwrote the other device's marks with none
   * of the machinery above in play.
   */
  it("claims the account holds nothing for a score it has never heard back about", async () => {
    const h = harness(doc("s1", [stamp("a", 100)], 3), "anna");
    h.sync.queue(h.current()); // an edit before any pull ever resolved
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    // `null`, not `undefined`: only an insert may apply, and if the account does hold
    // something the 409 brings it back to merge — the path the next test covers.
    expect(pushed.mock.calls[0][3]).toBeNull();
  });

  it("waits for the pull already in the air rather than guessing", async () => {
    let release!: (v: Remote) => void;
    mocked.mockImplementation(() => new Promise<Remote>((res) => (release = res)));
    const h = harness(doc("s1", [stamp("a", 100)], 3), "anna");
    const pull = h.sync.pull("s1");
    h.sync.queue(h.current()); // stamped while the open's fetch is still out
    const flushed = h.sync.flush();
    await Promise.resolve();
    expect(pushed).not.toHaveBeenCalled(); // held until the account answers

    release(remoteBody(doc("s1", [stamp("remote", 200)], 42)));
    await pull;
    await flushed;
    expect(pushed).toHaveBeenCalled();
    expect(pushed.mock.calls[0][3]).toBe(42);
  });

  it("keeps the guard across a rename of the account", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("remote", 200)], 17)));
    const h = harness(doc("s1", [stamp("local", 100)], 3), "anna");
    await h.sync.pull("s1");

    h.sync.rename("anna", "anna-smith");
    h.signIn("anna-smith");
    h.sync.queue(h.current());
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    expect(pushed.mock.calls[0][3]).not.toBeNull();
  });

  it("spells the revision-key separator as an escape, so the source stays text", () => {
    // The rename walks each key up to the separator, and the first cut at that wrote the
    // separator as a literal control character. It behaved, and it made the file binary:
    // grep prints nothing for it and ripgrep answers "binary file matches", so every
    // source scan — the dialog-copy guard, the i18n walk, a reviewer's search — quietly
    // skipped this module. Only an escape may name it.
    const src = readFileSync(new URL("./markSync.ts", import.meta.url), "utf8");
    // eslint-disable-next-line no-control-regex
    expect(src).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  });

  it("moves the guard forward to the revision the account SAYS it stored", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [stamp("remote", 200)], 4)));
    const h = harness(doc("s1", [stamp("local", 100)], 9), "anna");
    await h.sync.pull("s1");
    // The account moves its revision past whatever the write replaced, so what it stored
    // is not the number this device sent — and another device's write can share THAT.
    pushed.mockImplementationOnce(async () => 77);
    await h.sync.flush();
    const firstBase = pushed.mock.calls[0][3];

    h.sync.queue(doc("s1", [stamp("local", 100), stamp("later", 300)], 12));
    await h.sync.flush();

    expect(firstBase).toBe(4);
    // The second push is guarded on what the account holds, not on this device's count.
    expect(pushed.mock.calls[1][3]).toBe(77);
  });

  it("retries a conflict against the revision that beat it", async () => {
    mocked.mockResolvedValue(remoteBody(doc("s1", [], 2)));
    const h = harness(doc("s1", [stamp("mine", 100)], 40), "anna");
    await h.sync.pull("s1");

    pushed.mockReset();
    pushed.mockImplementationOnce(async () => {
      throw new MarksConflict(serializeDoc(doc("s1", [stamp("theirs", 200)], 5)), 5);
    });
    pushed.mockImplementation(echoRev);
    h.sync.queue(h.current());
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(2);
    expect(pushed.mock.calls[1][3]).toBe(5);
    // …and the retry carries BOTH devices' marks, which is the whole point of the 409.
    expect(ids(h.current())).toEqual(["mine", "theirs"]);
  });
});

describe("the server refusing this build (426)", () => {
  /** markPending writes through the global `localStorage`; there is none in a node run. */
  const memoryLocalStorage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };
  const SENTENCE = "update Tentacle to keep your markings in sync";
  const refuse = async (): Promise<number | false> => {
    throw new MarksUpgradeRequired(SENTENCE);
  };

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryLocalStorage());
    resetMarksUpgradeRequired();
    clearNotices();
    pushed.mockImplementation(refuse);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetMarksUpgradeRequired();
    clearNotices();
    pushed.mockReset();
    pushed.mockImplementation(echoRev);
  });

  it("shows the server's sentence once and keeps the document listed as unsynced", async () => {
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    h.sync.queue(doc("s1", [stamp("a", 100)], 4));
    await h.sync.flush();

    expect(peekNotices().map((n) => n.text)).toEqual([SENTENCE]);
    // The badge is the honest state: the account never took this document.
    expect(isPending("anna", "s1")).toBe(true);
    expect(marksUpgradeRequired()).toBe(true);
  });

  it("does not push again this launch — one 426 is every 426", async () => {
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    h.sync.queue(doc("s1", [stamp("a", 100)], 4));
    await h.sync.flush();
    expect(pushed).toHaveBeenCalledTimes(1);

    // Every later stroke, on this score or another, and every exit-path flush: no request.
    h.sync.queue(doc("s1", [stamp("a", 100), stamp("b", 200)], 5));
    await h.sync.flush();
    h.moveTo("s2");
    h.sync.queue(doc("s2", [stamp("c", 300)], 1));
    await h.sync.flush();
    await h.sync.flush();

    expect(pushed).toHaveBeenCalledTimes(1);
    expect(peekNotices()).toHaveLength(1);
    expect(isPending("anna", "s1")).toBe(true);
    expect(isPending("anna", "s2")).toBe(true);
  });

  it("stays quiet while the server still accepts pushes", async () => {
    pushed.mockImplementation(echoRev);
    const h = harness(doc("s1", [stamp("a", 100)], 4), "anna");
    h.sync.queue(doc("s1", [stamp("a", 100)], 4));
    await h.sync.flush();
    expect(peekNotices()).toHaveLength(0);
    expect(marksUpgradeRequired()).toBe(false);
  });
});
