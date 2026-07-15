import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn() }));

import { getToken } from "../state/secureToken.ts";
import { deleteImport, importScore, listImports } from "./imports.ts";

const mockedGetToken = vi.mocked(getToken);
const file = () => new File(["<score-partwise/>"], "sonata.musicxml");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("score import", () => {
  it("posts the file as multipart with the bearer token", async () => {
    mockedGetToken.mockResolvedValue("tok");
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([String(url), init]);
      return new Response(JSON.stringify({ ext_id: "abc", source: "user" }), { status: 200 });
    });

    const score = await importScore(file(), { title: "Sonata" });
    expect(score.ext_id).toBe("abc");

    const [url, init] = calls[0]!;
    expect(url).toMatch(/\/library\/import$/);
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    // FormData, NOT JSON — and no hand-set Content-Type, or the multipart boundary
    // is lost and the server can't parse the body.
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect((init?.body as FormData).get("title")).toBe("Sonata");
  });

  it("surfaces the server's message — they're written to be shown to the user", async () => {
    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ detail: "that doesn't look like MusicXML" }), { status: 400 }),
    );
    await expect(importScore(file())).rejects.toThrow(/doesn't look like MusicXML/);
  });

  it("refuses to import signed out, rather than firing a doomed request", async () => {
    mockedGetToken.mockResolvedValue(null as unknown as string);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(importScore(file())).rejects.toThrow(/Sign in/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists nothing (rather than throwing) when signed out or offline", async () => {
    mockedGetToken.mockResolvedValue(null as unknown as string);
    expect(await listImports()).toEqual([]);

    mockedGetToken.mockResolvedValue("tok");
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await listImports()).toEqual([]); // the Library still works without it
  });

  it("url-encodes the id on delete", async () => {
    mockedGetToken.mockResolvedValue("tok");
    let seen = "";
    vi.stubGlobal("fetch", async (url: string) => {
      seen = String(url);
      return new Response("{}", { status: 200 });
    });
    expect(await deleteImport("a/b")).toBe(true);
    expect(seen).toMatch(/\/library\/imports\/a%2Fb$/);
  });
});
