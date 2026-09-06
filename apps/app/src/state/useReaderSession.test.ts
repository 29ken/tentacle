import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfDoc } from "../library/pdfjs.ts";
import {
  getReaderEntry,
  putReaderDoc,
  releaseReaderDoc,
  useReaderSession,
} from "./useReaderSession.ts";

/** A stand-in for a decoded PdfDoc — we only ever touch `loadingTask.destroy`. */
const fakeDoc = (): { doc: PdfDoc; destroy: ReturnType<typeof vi.fn> } => {
  const destroy = vi.fn();
  return { doc: { loadingTask: { destroy } } as unknown as PdfDoc, destroy };
};

const scan = (id: string) => ({ id }) as unknown as Parameters<
  ReturnType<typeof useReaderSession.getState>["openReader"]
>[0];

beforeEach(() => {
  // Leave no scan open between cases; closing also releases whatever doc it held.
  useReaderSession.getState().closeReader();
  for (const id of ["a", "b", "c", "d"]) releaseReaderDoc(id);
});

describe("closing a scan", () => {
  it("hands back the decoded doc but KEEPS the page snapshots", () => {
    const { doc, destroy } = fakeDoc();
    const entry = putReaderDoc("a", doc, 15);
    entry.rasters.set(3, new Blob());
    entry.rasterOrder.push(3);
    entry.layoutKey = "portrait";

    useReaderSession.getState().openReader(scan("a"));
    useReaderSession.getState().closeReader();

    // The expensive half is gone — that is the memory that led to the OOM.
    expect(destroy).toHaveBeenCalledTimes(1);
    // The cheap half survives, which is what makes reopening instant instead of blank.
    const after = getReaderEntry("a");
    expect(after?.docReleased).toBe(true);
    expect(after?.rasters.get(3)).toBeInstanceOf(Blob);
    expect(after?.layoutKey).toBe("portrait");
  });

  it("re-decoding the same scan carries its snapshots across", () => {
    const first = fakeDoc();
    const entry = putReaderDoc("a", first.doc, 15);
    entry.rasters.set(7, new Blob());
    entry.rasterOrder.push(7);
    entry.layoutKey = "portrait";
    useReaderSession.getState().openReader(scan("a"));
    useReaderSession.getState().closeReader();

    // Reopening decodes a NEW doc for the same import.
    const second = fakeDoc();
    const reopened = putReaderDoc("a", second.doc, 15);

    expect(reopened.docReleased).toBe(false);
    expect(reopened.doc).toBe(second.doc);
    // The pages drawn before the close are still there — no re-render, no blank.
    expect(reopened.rasters.get(7)).toBeInstanceOf(Blob);
    expect(reopened.rasterOrder).toEqual([7]);
    expect(reopened.layoutKey).toBe("portrait");
    // Re-decoding must NOT destroy the doc it was just handed.
    expect(second.destroy).not.toHaveBeenCalled();
  });
});

describe("switching to a different scan", () => {
  it("drops the previous scan entirely — snapshots included", () => {
    const a = fakeDoc();
    const entryA = putReaderDoc("a", a.doc, 15);
    entryA.rasters.set(1, new Blob());
    useReaderSession.getState().openReader(scan("a"));

    useReaderSession.getState().openReader(scan("b"));

    // Keeping every browsed scan's pixels would grow without bound across a session.
    expect(a.destroy).toHaveBeenCalledTimes(1);
    expect(getReaderEntry("a")).toBeUndefined();
  });
});

describe("closed scans holding snapshots", () => {
  it("keeps only the last couple, so a browsing session can't stack them up", () => {
    const docs = ["a", "b", "c", "d"].map((id) => {
      const d = fakeDoc();
      putReaderDoc(id, d.doc, 3).rasters.set(1, new Blob());
      // Each one is opened and closed in turn, the way dipping through a shelf goes.
      useReaderSession.getState().openReader(scan(id));
      useReaderSession.getState().closeReader();
      return d;
    });

    // The two most recently closed still paint instantly on reopen…
    expect(getReaderEntry("c")?.rasters.get(1)).toBeInstanceOf(Blob);
    expect(getReaderEntry("d")?.rasters.get(1)).toBeInstanceOf(Blob);
    // …the older ones gave their pixels back.
    expect(getReaderEntry("a")).toBeUndefined();
    expect(getReaderEntry("b")).toBeUndefined();
    // Every doc was handed back on its own close; retiring must not destroy twice.
    for (const d of docs) expect(d.destroy).toHaveBeenCalledTimes(1);
  });

  it("closing the same scan twice does not evict the other one", () => {
    for (const id of ["a", "b"]) {
      putReaderDoc(id, fakeDoc().doc, 3).rasters.set(1, new Blob());
      useReaderSession.getState().openReader(scan(id));
      useReaderSession.getState().closeReader();
    }
    useReaderSession.getState().openReader(scan("b"));
    useReaderSession.getState().closeReader();

    expect(getReaderEntry("a")?.rasters.get(1)).toBeInstanceOf(Blob);
    expect(getReaderEntry("b")?.rasters.get(1)).toBeInstanceOf(Blob);
  });
});
