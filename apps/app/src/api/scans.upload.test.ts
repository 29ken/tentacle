/**
 * What a scan upload's answer means to the caller.
 *
 * The reader's "Send to your account" row reports the outcome in a sentence, so each
 * status the server can answer with has to come back as the reason it is: a consent
 * refusal is not a dead network, and a store that is down is not a file that is too big.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/secureToken.ts", () => ({ getToken: vi.fn(async () => "tok") }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Cache: "CACHE" }, Filesystem: {} }));

import { libraryHold, resetLibraryHold } from "../library/syncHold.ts";
import { uploadScan } from "./scans.ts";

const answer = (status: number, body = "", headers: Record<string, string> = {}) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers })));

const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

describe("uploadScan", () => {
  beforeEach(() => resetLibraryHold());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetLibraryHold();
  });

  it("answers 'consent' to the consent refusal, and records the hold", async () => {
    answer(403, "", { "X-Consent-Required": "parental_consent_required" });
    expect(await uploadScan("s", bytes)).toBe("consent");
    expect(libraryHold()).toBe("parental_consent_required");
  });

  it("does not mistake a bare 403 for a hold", async () => {
    answer(403);
    expect(await uploadScan("s", bytes)).toBe("failed");
    expect(libraryHold()).toBeNull();
  });

  it("tells a store that is down from a file the account cannot take", async () => {
    answer(503);
    expect(await uploadScan("s", bytes)).toBe("unavailable");
    answer(413, "not enough space");
    expect(await uploadScan("s", bytes)).toBe("quota");
    answer(413, "too large");
    expect(await uploadScan("s", bytes)).toBe("too-big");
    answer(200);
    expect(await uploadScan("s", bytes)).toBe("ok");
  });
});
