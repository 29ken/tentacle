/**
 * These tests are about DATA LOSS, not about state-machine tidiness. Nothing in a scan
 * session is persisted until Save, so every assertion below is really the same
 * question asked from a different angle: after this sequence of taps, are the
 * photographs the user took still here, still in order, and still the right ones?
 *
 * The two scenarios that motivated the module get named tests: rejecting a bad 5th
 * photo used to take the first four with it, and a mis-cropped page 2 of 6 used to be
 * unfixable except by discarding all six.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  backDecision,
  decideDraft,
  beginPage,
  beginPages,
  collectPages,
  commitDraft,
  discardDraft,
  editPage,
  emptySession,
  hasUnsavedWork,
  nextPage,
  pageCount,
  removePage,
  setDraftQuad,
  splitShown,
  type NormQuad,
  type ScanPageDraft,
  type ScanSession,
} from "./scanSession.ts";

const QUAD: NormQuad = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.1 },
  { x: 0.9, y: 0.9 },
  { x: 0.1, y: 0.9 },
];

/** A distinguishable page — the data URL doubles as the identity we assert on. */
const page = (id: string): ScanPageDraft => ({
  shot: { dataUrl: `data:image/jpeg;base64,${id}`, width: 4032, height: 3024 },
  quad: QUAD,
});

/** The ids of the pages this session would save, in document order. */
const ids = (s: ScanSession): string[] =>
  collectPages(s).map((p) => p.shot.dataUrl.replace("data:image/jpeg;base64,", ""));

/** Shoot n pages the way the UI does: photo, then "Add page". */
const shootPages = (n: number): ScanSession => {
  let s = emptySession();
  for (let i = 1; i <= n; i++) s = beginPage(s, page(`p${i}`));
  return s;
};

describe("scanSession accumulation", () => {
  it("starts empty and with nothing to lose", () => {
    const s = emptySession();
    expect(pageCount(s)).toBe(0);
    expect(collectPages(s)).toEqual([]);
    expect(hasUnsavedWork(s)).toBe(false);
  });

  it("counts the draft as a page so Save is enabled on a single un-added shot", () => {
    // The common case: one photo, straight to Save, never touching "Add page".
    const s = beginPage(emptySession(), page("only"));
    expect(pageCount(s)).toBe(1);
    expect(ids(s)).toEqual(["only"]);
  });

  it("keeps pages in the order they were shot", () => {
    expect(ids(shootPages(4))).toEqual(["p1", "p2", "p3", "p4"]);
    expect(pageCount(shootPages(4))).toBe(4);
  });

  it("does not double-count a committed draft", () => {
    const s = commitDraft(shootPages(3));
    expect(pageCount(s)).toBe(3);
    expect(ids(s)).toEqual(["p1", "p2", "p3"]);
    expect(commitDraft(s)).toEqual(s); // idempotent
  });

  it("retake replaces the current shot instead of appending it", () => {
    // "Retake" means the shot under the handles was bad; keeping it would silently
    // save a page the user explicitly rejected.
    let s = shootPages(2);
    s = beginPage(s, page("retaken"), true);
    expect(ids(s)).toEqual(["p1", "retaken"]);
    expect(pageCount(s)).toBe(2);
  });
});

describe("discarding one photo without losing the others", () => {
  /** The finding: no per-photo discard existed, so Cancel was the only way to reject a
   *  bad shot — and Cancel took the whole session with it. */
  it("drops a bad 5th photo and keeps the first four", () => {
    let s = shootPages(4);
    s = beginPage(s, page("bad5th"));
    expect(pageCount(s)).toBe(5);

    s = discardDraft(s);

    expect(ids(s)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(pageCount(s)).toBe(4);
    expect(hasUnsavedWork(s)).toBe(true); // still worth confirming before Cancel
  });

  it("discarding a re-cropped page removes that page and nothing else", () => {
    let s = commitDraft(shootPages(3));
    s = editPage(s, 1);
    s = discardDraft(s);
    expect(ids(s)).toEqual(["p1", "p3"]);
  });

  it("discarding the only shot leaves an empty but valid session", () => {
    const s = discardDraft(beginPage(emptySession(), page("only")));
    expect(pageCount(s)).toBe(0);
    expect(collectPages(s)).toEqual([]);
    expect(hasUnsavedWork(s)).toBe(false); // Cancel now needs no confirmation
  });

  it("is a no-op when there is nothing under the handles", () => {
    const s = commitDraft(shootPages(2));
    expect(discardDraft(s)).toEqual(s);
  });
});

describe("re-cropping an already-added page", () => {
  /** The finding: a page was frozen the moment "Add page" was tapped — no thumbnails,
   *  no re-crop, no delete — so a mis-cropped page 2 of 6 meant re-shooting all six. */
  it("fixes a mis-cropped page 2 of 6 without disturbing the other five", () => {
    let s = commitDraft(shootPages(6));
    expect(ids(s)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);

    s = editPage(s, 1);
    expect(s.draft?.shot.dataUrl).toContain("p2");

    const fixed: NormQuad = [
      { x: 0.02, y: 0.03 },
      { x: 0.98, y: 0.04 },
      { x: 0.97, y: 0.99 },
      { x: 0.03, y: 0.98 },
    ];
    s = commitDraft(setDraftQuad(s, fixed));

    // Order preserved, count unchanged, and only page 2's corners moved.
    expect(ids(s)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(pageCount(s)).toBe(6);
    const saved = collectPages(s);
    expect(saved[1].quad).toEqual(fixed);
    expect(saved[0].quad).toEqual(QUAD);
    expect(saved[2].quad).toEqual(QUAD);
  });

  it("commits the current draft before lifting another page out, losing neither", () => {
    let s = shootPages(3); // p3 is still the draft, uncommitted
    s = editPage(s, 0);
    expect(s.draft?.shot.dataUrl).toContain("p1");
    expect(ids(s)).toEqual(["p1", "p2", "p3"]);
  });

  it("ignores an out-of-range index rather than throwing the session away", () => {
    const s = commitDraft(shootPages(2));
    expect(ids(editPage(s, 9))).toEqual(["p1", "p2"]);
    expect(ids(editPage(s, -1))).toEqual(["p1", "p2"]);
    expect(editPage(s, 9).draft).toBeNull();
  });
});

describe("removing a page from the strip", () => {
  it("removes the named page and keeps the rest in order", () => {
    const s = removePage(commitDraft(shootPages(4)), 1);
    expect(ids(s)).toEqual(["p1", "p3", "p4"]);
    expect(pageCount(s)).toBe(3);
  });

  it("shifts the draft index down when an earlier page is removed", () => {
    // Otherwise committing the draft would overwrite a DIFFERENT page than the one the
    // user is editing — a silent corruption rather than a visible loss.
    let s = commitDraft(shootPages(4));
    s = editPage(s, 2); // editing p3
    s = removePage(s, 0); // p1 goes
    expect(s.draftIndex).toBe(1);

    const fixed: NormQuad = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    s = commitDraft(setDraftQuad(s, fixed));
    expect(ids(s)).toEqual(["p2", "p3", "p4"]);
    expect(collectPages(s)[1].quad).toEqual(fixed); // p3 changed, not p2
  });

  it("clears the draft when the page being edited is the one removed", () => {
    let s = commitDraft(shootPages(3));
    s = editPage(s, 1);
    s = removePage(s, 1);
    expect(s.draft).toBeNull();
    expect(s.draftIndex).toBeNull();
    expect(ids(s)).toEqual(["p1", "p3"]);
  });

  it("leaves a later-indexed draft alone when a later page is removed", () => {
    let s = commitDraft(shootPages(4));
    s = editPage(s, 1);
    s = removePage(s, 3);
    expect(s.draftIndex).toBe(1);
    expect(ids(s)).toEqual(["p1", "p2", "p3"]);
  });

  it("ignores an out-of-range index", () => {
    const s = commitDraft(shootPages(2));
    expect(removePage(s, 5)).toEqual(s);
    expect(removePage(s, -1)).toEqual(s);
  });
});

describe("hasUnsavedWork gates the Cancel confirmation", () => {
  it("is false only when there is genuinely nothing to lose", () => {
    expect(hasUnsavedWork(emptySession())).toBe(false);
    expect(hasUnsavedWork(beginPage(emptySession(), page("a")))).toBe(true);
    expect(hasUnsavedWork(commitDraft(shootPages(3)))).toBe(true);
  });

  it("stays true while re-cropping, when pageCount alone would not flag the draft", () => {
    const s = editPage(commitDraft(shootPages(1)), 0);
    expect(s.draft).not.toBeNull();
    expect(hasUnsavedWork(s)).toBe(true);
  });
});

describe("sessions are immutable", () => {
  it("never mutates the session handed in", () => {
    const before = commitDraft(shootPages(3));
    const snapshot = JSON.stringify(before);

    removePage(before, 0);
    editPage(before, 1);
    discardDraft(before);
    beginPage(before, page("new"));
    collectPages(before).push(page("mutant"));

    expect(JSON.stringify(before)).toBe(snapshot);
  });
});

describe("the split a page was shown travels with it", () => {
  const shot = { dataUrl: "data:,", width: 10, height: 10 };
  const q = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ] as const;

  it("stamps the draft, and only the draft", () => {
    let s = beginPage(emptySession(), { shot, quad: q });
    s = decideDraft(s, 0.5);
    expect(s.draft?.gutterFrac).toBe(0.5);
    s = commitDraft(s);
    expect(s.committed[0].gutterFrac).toBe(0.5);
    // "Keep as 1 page" is a decision too — null, not undefined.
    s = decideDraft(beginPage(s, { shot, quad: q }), null);
    expect(s.draft?.gutterFrac).toBeNull();
  });

  it("leaves an undecided page undecided, so Save detects as it always did", () => {
    const s = decideDraft(beginPage(emptySession(), { shot, quad: q }), undefined);
    expect(s.draft?.gutterFrac).toBeUndefined();
    expect(decideDraft(emptySession(), 0.5).draft).toBeNull();
  });
});

/**
 * The system scanner hands over a whole book at once and the finishing stage takes the
 * pages one at a time, so all but the first wait. They used to wait in a ref beside the
 * session, where nothing but the "Next page" button knew about them: a Retake's batch
 * replaced them, discarding the first page stranded them behind a button disabled without
 * a draft, and Cancel with nothing yet committed exited on one tap over a dozen pages.
 */
describe("pages waiting for the finishing stage", () => {
  const batch = (...names: string[]) => names.map(page);

  it("counts, saves and protects the pages still waiting", () => {
    const s = beginPages(emptySession(), batch("p1", "p2", "p3"));
    expect(s.draft?.shot.dataUrl).toContain("p1");
    expect(s.queued).toHaveLength(2);
    expect(pageCount(s)).toBe(3);
    expect(ids(s)).toEqual(["p1", "p2", "p3"]);
    expect(hasUnsavedWork(s)).toBe(true);
  });

  it("brings the next page up as each one is finished with", () => {
    let s = beginPages(emptySession(), batch("p1", "p2", "p3"));
    s = nextPage(decideDraft(s, 0.5));
    expect(s.committed[0].gutterFrac).toBe(0.5);
    expect(s.draft?.shot.dataUrl).toContain("p2");
    s = nextPage(s);
    expect(s.draft?.shot.dataUrl).toContain("p3");
    expect(s.queued).toHaveLength(0);
    s = nextPage(s);
    expect(s.draft).toBeNull();
    expect(ids(s)).toEqual(["p1", "p2", "p3"]);
  });

  it("does not strand the rest when the first page is discarded", () => {
    const s = discardDraft(beginPages(emptySession(), batch("p1", "p2", "p3")));
    expect(s.draft?.shot.dataUrl).toContain("p2");
    expect(ids(s)).toEqual(["p2", "p3"]);
  });

  it("keeps the waiting pages when a Retake brings a new batch", () => {
    let s = beginPages(emptySession(), batch("p1", "p2", "p3"));
    s = beginPages(s, batch("r1", "r2"), true);
    // The retake continues from the page it replaced; the older pages follow.
    expect(ids(s)).toEqual(["r1", "r2", "p2", "p3"]);
  });

  it("puts an added batch behind the pages already waiting", () => {
    let s = beginPages(emptySession(), batch("p1", "p2"));
    s = beginPages(s, batch("a1", "a2"));
    expect(ids(s)).toEqual(["p1", "a1", "p2", "a2"]);
  });

  it("brings the next page up when the page being re-cropped is deleted", () => {
    let s = beginPages(emptySession(), batch("p1", "p2"));
    s = nextPage(s); // p1 committed, p2 on stage
    s = beginPages(s, batch("p3", "p4")); // p2 committed, p3 on stage, p4 waiting
    s = editPage(s, 0); // p3 committed; p1 back under the handles
    s = removePage(s, 0); // p1 deleted — p4 takes the stage rather than waiting for ever
    expect(s.draft?.shot.dataUrl).toContain("p4");
    expect(ids(s)).toEqual(["p2", "p3", "p4"]);
  });

  it("survives the transitions that used to forget the queue", () => {
    let s = beginPages(emptySession(), batch("p1", "p2", "p3"));
    s = editPage(s, 0); // nothing committed yet: a no-op that must keep the queue
    expect(pageCount(s)).toBe(3);
    s = commitDraft(s);
    expect(pageCount(s)).toBe(3);
    s = setDraftQuad(s, QUAD);
    expect(pageCount(s)).toBe(3);
  });
});

/**
 * One decision for every way of backing out: the ✕, the viewfinder's own button and the
 * hardware key. The hardware key used to cancel outright from a viewfinder whose button
 * read "Back", and five pages went with it, unconfirmed.
 */
describe("backDecision", () => {
  it("cancels outright only when there is nothing to lose", () => {
    expect(backDecision(false, true, emptySession(), false)).toEqual({ kind: "cancel" });
    expect(backDecision(false, false, emptySession(), false)).toEqual({ kind: "cancel" });
  });

  it("returns from the viewfinder to the pages in hand", () => {
    expect(backDecision(false, true, shootPages(2), false)).toEqual({ kind: "pages", phase: "editing" });
    expect(backDecision(false, true, commitDraft(shootPages(2)), false)).toEqual({
      kind: "pages",
      phase: "review",
    });
  });

  it("arms the confirmation first and cancels only on the second press", () => {
    expect(backDecision(false, false, shootPages(2), false)).toEqual({ kind: "arm" });
    expect(backDecision(false, false, shootPages(2), true)).toEqual({ kind: "cancel" });
  });

  it("counts pages still waiting for the stage as something to lose", () => {
    const s = discardDraft(beginPages(emptySession(), [page("p1"), page("p2")]));
    expect(backDecision(false, false, s, false)).toEqual({ kind: "arm" });
  });

  it("holds while the scan is being saved, armed or not", () => {
    // The ✕ is disabled for the whole save; a Back that still cancelled would unmount the
    // scanner under the PDF write. With the confirmation already armed that was ONE press.
    expect(backDecision(true, false, shootPages(2), true)).toEqual({ kind: "hold" });
    expect(backDecision(true, false, shootPages(2), false)).toEqual({ kind: "hold" });
    expect(backDecision(true, true, shootPages(2), false)).toEqual({ kind: "hold" });
    expect(backDecision(true, false, emptySession(), false)).toEqual({ kind: "hold" });
  });

  it("is what the scanner's hardware Back claim goes through", () => {
    // A React component cannot be rendered here, so hold the wiring by its source: the
    // claim must not hand `onCancel` straight to the key — that is the one-press loss.
    // And the decision must be told about the save: the ✕ reads `phase === "saving"` for
    // its disabled state, so the claim passes the same reading and consumes a `hold`.
    const src = readFileSync(new URL("./ScanCapture.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/useBackButton\(onCancel\)/);
    const claim = src.match(/useBackButton\(\(\) => \{[\s\S]*?\n  \}\);/)?.[0] ?? "";
    expect(claim).toMatch(/backDecision\(phase === "saving",/);
    expect(claim).toMatch(/d\.kind === "hold"\) return;/);
  });
});

/**
 * The stage never leaves the editing phase between one queued page and the next, so the
 * previous page's preview — and the fold it found — is still on screen until the next
 * page's warp finishes. A decision read off it belongs to the wrong photo.
 */
describe("splitShown", () => {
  const preview = { gutterFrac: 0.5, srcUrl: "data:,spread" };

  it("reads the fold off a preview of THIS photo", () => {
    expect(splitShown(preview, "data:,spread", true)).toBe(0.5);
    expect(splitShown(preview, "data:,spread", false)).toBeNull();
    expect(splitShown({ ...preview, gutterFrac: null }, "data:,spread", true)).toBeNull();
  });

  it("leaves the page undecided while the preview on screen is the previous page's", () => {
    expect(splitShown(preview, "data:,single", true)).toBeUndefined();
    expect(splitShown(null, "data:,single", true)).toBeUndefined();
    expect(splitShown(preview, null, true)).toBeUndefined();
  });
});
