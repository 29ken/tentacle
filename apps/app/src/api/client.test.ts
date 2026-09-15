import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  apiBaseUrl,
  apiErrorMessage,
  authToken,
  defaultApiBaseUrl,
  guardCleartext,
  isAllowedApiBase,
  isCleartextBase,
  setApiBaseUrl,
} from "./client.ts";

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

  it("does not read a DOMAIN starting with private-range digits as LAN", () => {
    // The ranges were prefix-matched against the raw hostname, so every one of
    // these — all registerable — disabled the guard on the one path it protects:
    // a base URL someone was talked into pasting into Settings.
    for (const u of [
      "http://10.example.com",
      "http://192.168.example.com",
      "http://172.16.example.com",
      "http://169.254.example.com",
      "http://100.64.example.com",
      "http://127.0.0.1.example.com",
    ]) {
      expect(isCleartextBase(u)).toBe(true);
    }
  });

  it("still exempts the whole loopback block and octet-exact ranges", () => {
    expect(isCleartextBase("http://127.0.0.2:8000")).toBe(false);
    expect(isCleartextBase("http://172.16.0.1")).toBe(false);
    expect(isCleartextBase("http://172.31.255.254")).toBe(false);
    // An out-of-range octet never reaches the range check: the URL parser
    // rejects `10.999.0.1` as a host outright, which lands on the unparseable
    // branch above. The octet bound in isLocalHost is belt-and-braces for any
    // caller that hands it a hostname it did not get from `new URL`.
    expect(isCleartextBase("http://10.999.0.1")).toBe(false);
  });
  it("is safe on garbage input", () => {
    expect(isCleartextBase("not a url")).toBe(false);
  });
});

describe("isAllowedApiBase — what Settings may point the app at", () => {
  it("accepts our own domain and its subdomains", () => {
    expect(isAllowedApiBase("https://api.jointentacle.com/v1")).toBe(true);
    expect(isAllowedApiBase("https://jointentacle.com/v1")).toBe(true);
    expect(isAllowedApiBase("https://staging.jointentacle.com/v1")).toBe(true);
  });

  it("accepts the local-dev set, which is what the row is for", () => {
    expect(isAllowedApiBase("http://localhost:8000")).toBe(true);
    expect(isAllowedApiBase("http://192.168.1.20:8000")).toBe(true);
    expect(isAllowedApiBase("http://studio.local:8000")).toBe(true);
  });

  it("refuses any other host, https included", () => {
    // The whole point: the cleartext guard already stops http:// to a remote
    // host, so an attacker just types https:// and collects the next sign-in.
    expect(isAllowedApiBase("https://evil.example.com/v1")).toBe(false);
    expect(isAllowedApiBase("http://evil.example.com/v1")).toBe(false);
    expect(isAllowedApiBase("https://203.0.113.7")).toBe(false);
  });

  it("is not fooled by a domain that merely ends in ours", () => {
    expect(isAllowedApiBase("https://jointentacle.com.evil.example")).toBe(false);
    expect(isAllowedApiBase("https://notjointentacle.com")).toBe(false);
  });

  it("refuses a non-http scheme and unparseable junk", () => {
    expect(isAllowedApiBase("javascript:alert(1)")).toBe(false);
    expect(isAllowedApiBase("not a url")).toBe(false);
    expect(isAllowedApiBase("")).toBe(false);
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

describe("apiBaseUrl — the allowlist is enforced on READ, not just on save", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores and clears a base URL an older build persisted", () => {
    // The Settings save path started checking the allowlist long after the setting
    // shipped, so a hostile base someone was talked into pasting into an older build
    // is still in storage after the app updates — and every request, bearer token
    // included, would keep going to it. Written straight to storage here because
    // that is exactly how it got there: not through today's setter.
    localStorage.setItem("tentacle.apiBase", "https://api.jointentacle.attacker.example/v1");
    expect(apiBaseUrl()).toBe(defaultApiBaseUrl());
    expect(localStorage.getItem("tentacle.apiBase")).toBeNull();
  });

  it("still honours an allowlisted override", () => {
    setApiBaseUrl("https://staging.jointentacle.com/v1");
    expect(apiBaseUrl()).toBe("https://staging.jointentacle.com/v1");
  });

  it("refuses to store one off the allowlist in the first place", () => {
    setApiBaseUrl("https://evil.example/v1");
    expect(apiBaseUrl()).toBe(defaultApiBaseUrl());
  });
});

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
    setApiBaseUrl("http://api.jointentacle.com");
    vi.stubEnv("PROD", true);
    expect(() => guardCleartext()).toThrow(/unencrypted/);
  });

  it("only warns in dev (the local-dev escape hatch), and only once", () => {
    setApiBaseUrl("http://api.jointentacle.com");
    vi.stubEnv("PROD", false);
    expect(() => guardCleartext()).not.toThrow();
    guardCleartext();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("authToken hands back the stored token, and runs the guard only when there is one", async () => {
    vi.stubEnv("PROD", true);
    setApiBaseUrl("http://api.jointentacle.com");
    // Signed out: nothing to leak, nothing to refuse — a public read must still work.
    await expect(authToken()).resolves.toBeNull();
    localStorage.setItem("tentacle.token", "secret");
    await expect(authToken()).rejects.toThrow(/unencrypted/);
    setApiBaseUrl("https://api.jointentacle.com/v1");
    await expect(authToken()).resolves.toBe("secret");
  });
});

describe("defaultApiBaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // The base is baked in at build time, so each case needs a fresh module.
  async function freshDefault(base: string): Promise<string> {
    vi.stubEnv("VITE_API_BASE_URL", base);
    vi.resetModules();
    return (await import("./client.ts")).defaultApiBaseUrl();
  }

  it("falls back to the hosted API when VITE_API_BASE_URL is unset", async () => {
    await expect(freshDefault("")).resolves.toBe("https://api.jointentacle.com/v1");
  });

  it("honours a self-hosted VITE_API_BASE_URL, trailing slash trimmed", async () => {
    await expect(freshDefault("https://server.example.test/v1/")).resolves.toBe(
      "https://server.example.test/v1",
    );
  });
});

describe("apiErrorMessage — what a failed request is reported as", () => {
  it("uses a raised HTTPException's detail as it stands", () => {
    expect(apiErrorMessage(404, "Not Found", JSON.stringify({ detail: "no such piece" }))).toBe(
      "API 404 Not Found: no such piece",
    );
  });

  it("spells out FastAPI's validation errors per field instead of [object Object]", () => {
    // A 422's detail is an array of {loc, msg}; read as a string it stringified to
    // "[object Object]" and named nothing the player could correct.
    const body = JSON.stringify({
      detail: [
        { loc: ["body", "click_bpm"], msg: "Input should be less than or equal to 400", type: "less_than_equal" },
        { loc: ["query", "tuning_a"], msg: "Input should be greater than or equal to 415" },
      ],
    });
    expect(apiErrorMessage(422, "Unprocessable Entity", body)).toBe(
      "API 422 Unprocessable Entity: click_bpm: Input should be less than or equal to 400; tuning_a: Input should be greater than or equal to 415",
    );
    expect(apiErrorMessage(422, "Unprocessable Entity", body)).not.toContain("[object Object]");
  });

  it("falls back to the raw body for any other shape, and never runs long", () => {
    expect(apiErrorMessage(500, "Internal Server Error", "")).toBe("API 500 Internal Server Error");
    expect(apiErrorMessage(502, "Bad Gateway", "<html>upstream</html>")).toBe("API 502 Bad Gateway: <html>upstream</html>");
    expect(apiErrorMessage(422, "Unprocessable Entity", JSON.stringify({ detail: { odd: true } }))).toBe(
      'API 422 Unprocessable Entity: {"detail":{"odd":true}}',
    );
    const long = apiErrorMessage(500, "Internal Server Error", "x".repeat(1000));
    expect(long.length).toBeLessThan(340);
    expect(long.endsWith("…")).toBe(true);
  });
});
