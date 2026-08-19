import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeReaderSession,
  describeCrash,
  diagnose,
  estimatedPixelBytes,
  markReaderCrumb,
  markReaderVisibility,
  openReaderSession,
  type ReaderBreadcrumb,
  type ReaderSession,
} from "./readerForensics.ts";

const crumb = (over: Partial<ReaderBreadcrumb> = {}): ReaderBreadcrumb => ({
  importId: "imp1",
  title: "Bach BWV 1001",
  page: 12,
  pages: 40,
  painted: 30,
  rendered: 3,
  rasters: 30,
  pagePx: 828_000,
  perScreen: 1,
  at: 1_000,
  ...over,
});

const session = (over: Partial<ReaderSession> = {}): ReaderSession => ({
  v: 1,
  started: 500,
  hidden: false,
  crumb: crumb(),
  ...over,
});

describe("diagnose", () => {
  it("reports a session that was still on screen — the renderer died where it stood", () => {
    const crash = diagnose(session({ hidden: false }), 2_000);
    expect(crash).not.toBeNull();
    expect(crash?.at).toBe(2_000);
    expect(crash?.session.crumb.page).toBe(12);
  });

  it("stays quiet when the app had been backgrounded", () => {
    // iOS terminates backgrounded apps as a matter of course; that is not a crash.
    expect(diagnose(session({ hidden: true }), 2_000)).toBeNull();
  });

  it("stays quiet when there is no previous session", () => {
    expect(diagnose(null, 2_000)).toBeNull();
  });

  it("ignores a marker from an older schema rather than mis-reading it", () => {
    expect(diagnose({ ...session(), v: 2 } as unknown as ReaderSession, 2_000)).toBeNull();
  });
});

describe("estimatedPixelBytes", () => {
  it("counts every painted page at 4 bytes a pixel", () => {
    expect(estimatedPixelBytes(crumb({ painted: 10, pagePx: 1_000 }))).toBe(40_000);
  });

  it("never goes negative on a malformed breadcrumb", () => {
    expect(estimatedPixelBytes(crumb({ painted: -5, pagePx: 1_000 }))).toBe(0);
  });

  it("puts a full raster cache of fitted pages in the hundreds of megabytes", () => {
    // 64 attached pages at the phone's fitted size is the bet `imgAttachTargets` makes.
    const mb = estimatedPixelBytes(crumb({ painted: 64, pagePx: 828_000 })) / (1024 * 1024);
    expect(mb).toBeGreaterThan(190);
  });
});

describe("describeCrash", () => {
  it("names the page, the document and the memory it was holding", () => {
    const line = describeCrash({ at: 2_000, session: session() });
    expect(line).toContain("page 12 of 40");
    expect(line).toContain("Bach BWV 1001");
    expect(line).toContain("30 rendered pages");
    expect(line).toContain("not an app crash");
  });
});

/** A tiny in-memory localStorage — vitest's node env has none of its own. */
function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("the live marker", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memStorage());
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reports nothing on a first ever open", () => {
    expect(openReaderSession(crumb())).toBeNull();
  });

  it("reports the previous session when the reader is reopened after a kill", () => {
    openReaderSession(crumb({ page: 7 }));
    markReaderCrumb(crumb({ page: 33, at: 1_500 })); // flipped on, then the renderer died

    const crash = openReaderSession(crumb({ page: 1, at: 9_000 }));
    expect(crash?.session.crumb.page).toBe(33);
    expect(crash?.at).toBe(9_000);
  });

  it("reports nothing when the reader was closed properly", () => {
    openReaderSession(crumb());
    closeReaderSession();
    expect(openReaderSession(crumb({ at: 9_000 }))).toBeNull();
  });

  it("reports nothing when the app was backgrounded before it went away", () => {
    openReaderSession(crumb());
    markReaderVisibility(true);
    expect(openReaderSession(crumb({ at: 9_000 }))).toBeNull();
  });

  it("reports again once the app comes back to the foreground and then dies", () => {
    openReaderSession(crumb());
    markReaderVisibility(true);
    markReaderVisibility(false);
    expect(openReaderSession(crumb({ at: 9_000 }))).not.toBeNull();
  });

  it("keeps the breadcrumb across a visibility change", () => {
    openReaderSession(crumb({ page: 2 }));
    markReaderCrumb(crumb({ page: 44, at: 1_200 }));
    markReaderVisibility(true);
    markReaderVisibility(false);
    expect(openReaderSession(crumb({ at: 9_000 }))?.session.crumb.page).toBe(44);
  });

  it("survives a corrupt marker rather than throwing into the reader's mount", () => {
    localStorage.setItem("tentacle.reader.session.v1", "{not json");
    expect(() => openReaderSession(crumb())).not.toThrow();
  });
});
