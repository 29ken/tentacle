// The multipart uploads and blob downloads bypass requestOnce (their bodies are
// not JSON) and used a bare fetch: on a captive portal, which accepts the
// connection and never answers, "Turn in" hung until the WebView gave up and no
// strike reached the connectivity store. Pin the deadline and the accounting.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchWithDeadline } from "./community.ts";
import { useConnectivity } from "../state/useConnectivity.ts";

afterEach(() => vi.unstubAllGlobals());

describe("fetchWithDeadline", () => {
  it("aborts a fetch that never answers, and strikes twice before going offline", async () => {
    useConnectivity.getState().setOnline(true);
    let signals = 0;
    vi.stubGlobal(
      "fetch",
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal) signals++;
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    await expect(fetchWithDeadline("https://api.test/x", {}, 5)).rejects.toThrow();
    expect(signals).toBe(1);
    expect(useConnectivity.getState().online).toBe(true); // one blip is not offline
    await expect(fetchWithDeadline("https://api.test/x", {}, 5)).rejects.toThrow();
    expect(useConnectivity.getState().online).toBe(false); // two in a row is
  });

  it("is what every non-JSON classroom call goes through", () => {
    // No bare fetch may be left: the four sites are read off the source.
    const src = readFileSync(fileURLToPath(new URL("./community.ts", import.meta.url)), "utf8");
    const bare = src.split("\n").filter((l) => /\bawait fetch\(/.test(l));
    // Exactly two: requestOnce's own, and the helper's.
    expect(bare).toHaveLength(2);
  });
});
