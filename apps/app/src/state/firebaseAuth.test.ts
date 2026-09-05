import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firebaseKeysToClear, firebaseSignOut, isFirebaseAuthEnabled } from "./firebaseAuth.ts";

/** A localStorage stand-in whose entries are OWN properties, so Object.keys()
 *  sees them the way the browser's does (vitest's node env has none). */
function memStorage(init: Record<string, string> = {}) {
  const data: Record<string, string> = { ...init };
  return Object.assign(data, {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
  });
}

const AUTH_USER = "firebase:authUser:AIzaTestKey:[DEFAULT]";

describe("firebaseKeysToClear", () => {
  it("takes Firebase's persisted records and nothing else", () => {
    expect(
      firebaseKeysToClear([
        AUTH_USER,
        "firebase:redirectUser:AIzaTestKey:[DEFAULT]",
        "tentacle.token",
        "tentacle.community.v1",
        "firebasey", // prefix near-miss
      ]),
    ).toEqual([AUTH_USER, "firebase:redirectUser:AIzaTestKey:[DEFAULT]"]);
  });
});

describe("firebaseSignOut", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memStorage({ [AUTH_USER]: "{}" })));
  afterEach(() => vi.unstubAllGlobals());

  it("erases the persisted record even when the SDK never loaded this run", async () => {
    // No VITE_FIREBASE_* in the test env, which is exactly the shape of the bug:
    // a fresh JS context has no cached Auth to sign out of, so the old code
    // early-returned and left the email + refresh token in the WebView.
    expect(isFirebaseAuthEnabled()).toBe(false);
    await firebaseSignOut();
    expect(localStorage.getItem(AUTH_USER)).toBeNull();
  });

  it("leaves the app's own keys alone", async () => {
    localStorage.setItem("tentacle.token", "t");
    await firebaseSignOut();
    expect(localStorage.getItem("tentacle.token")).toBe("t");
  });

  it("never throws without storage", async () => {
    vi.unstubAllGlobals(); // node env: no localStorage
    await expect(firebaseSignOut()).resolves.toBeUndefined();
  });
});
