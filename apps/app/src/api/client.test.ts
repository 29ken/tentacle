import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { authToken, guardCleartext, isCleartextBase, setApiBaseUrl } from "./client.ts";

describe("isCleartextBase", () => {
  it("treats https as encrypted", () => {
    expect(isCleartextBase("https://tentacle.app")).toBe(false);
  });
  it("exempts localhost / loopback", () => {
    expect(isCleartextBase("http://localhost:8000")).toBe(false);
    expect(isCleartextBase("http://127.0.0.1:8000")).toBe(false);
  });
  it("exempts LAN / RFC1918 / link-local / mDNS / tailscale", () => {
    for (const u of [
      "http://192.168.1.5:8000",
      "http://10.0.0.5",
      "http://172.16.0.1",
      "http://172.31.255.1",
      "http://169.254.1.1",
      "http://studio.local",
      "http://100.101.102.103",
    ]) {
      expect(isCleartextBase(u)).toBe(false);
    }
  });
  it("flags http to a public host as cleartext", () => {
    expect(isCleartextBase("http://api.tentacle.app")).toBe(true);
    expect(isCleartextBase("http://203.0.113.7:8000")).toBe(true);
    expect(isCleartextBase("http://172.32.0.1")).toBe(true); // just outside RFC1918
  });
  it("is safe on garbage input", () => {
    expect(isCleartextBase("not a url")).toBe(false);
  });
});

/** vitest's node env has no localStorage; the base-URL override lives there. */
function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

describe("guardCleartext / authToken — the credential boundary", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memStorage());
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is a no-op on the default https base and on a local http base", () => {
    expect(() => guardCleartext()).not.toThrow();
    setApiBaseUrl("http://192.168.1.20:8000");
    expect(() => guardCleartext()).not.toThrow();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("refuses a remote http base in a production build", () => {
    setApiBaseUrl("http://203.0.113.7:8000");
    vi.stubEnv("PROD", true);
    expect(() => guardCleartext()).toThrow(/unencrypted/);
  });

  it("only warns in dev (the local-dev escape hatch), and only once", () => {
    setApiBaseUrl("http://203.0.113.7:8000");
    vi.stubEnv("PROD", false);
    expect(() => guardCleartext()).not.toThrow();
    guardCleartext();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("authToken hands back the stored token, and runs the guard only when there is one", async () => {
    vi.stubEnv("PROD", true);
    setApiBaseUrl("http://203.0.113.7:8000");
    // Signed out: nothing to leak, nothing to refuse — a public read must still work.
    await expect(authToken()).resolves.toBeNull();
    localStorage.setItem("tentacle.token", "secret");
    await expect(authToken()).rejects.toThrow(/unencrypted/);
    setApiBaseUrl("https://api.example.test/v1");
    await expect(authToken()).resolves.toBe("secret");
  });
});
