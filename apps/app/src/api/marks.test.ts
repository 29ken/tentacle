import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn() }));

import { getToken } from "../state/secureToken.ts";
import { MARKS_UPGRADE_DETAIL, MarksConflict, MarksUpgradeRequired, pushMarks } from "./marks.ts";

const mockedGetToken = vi.mocked(getToken);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("pushMarks and the server's answers", () => {
  it("returns the stored revision on a 200", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ rev: 7 }), { status: 200 }));
    expect(await pushMarks("s1", "{}", 3, null)).toBe(7);
  });

  it("throws the conflict with the document that beat us on a 409", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ detail: { doc: "{theirs}", rev: 9 } }), { status: 409 }),
    );
    const err = await pushMarks("s1", "{}", 3, 2).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarksConflict);
    expect((err as MarksConflict).doc).toBe("{theirs}");
  });

  /**
   * A 426 is the server closing the compatibility path to this build. It must NOT be the
   * soft `false`: that answer means "try again later", and every later try gets the same
   * 426 — the lane needs to know to stop, and the player needs to read the sentence.
   */
  it("throws MarksUpgradeRequired carrying the server's sentence on a 426", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ detail: "update Tentacle to keep your markings in sync" }), {
          status: 426,
        }),
    );
    const err = await pushMarks("s1", "{}", 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarksUpgradeRequired);
    expect((err as MarksUpgradeRequired).detail).toBe("update Tentacle to keep your markings in sync");
  });

  it("falls back to its own copy of the sentence when the 426 body is unreadable", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal("fetch", async () => new Response("<html>upgrade</html>", { status: 426 }));
    const err = await pushMarks("s1", "{}", 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarksUpgradeRequired);
    expect((err as MarksUpgradeRequired).detail).toBe(MARKS_UPGRADE_DETAIL);
  });

  it("still reads every other failure as soft", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    expect(await pushMarks("s1", "{}", 3, null)).toBe(false);
  });
});
