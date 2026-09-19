import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firebaseKeysToClear, firebaseSignOut, isFirebaseAuthEnabled } from "./firebaseAuth.ts";

// The SDK, stubbed: one in-memory Auth whose currentUser is whatever the last
// sign-in produced, so a test can put a user there the way the Google one-tap
// does and then see what discarding it calls. vi.mock is hoisted, so the
// module's lazy `import("firebase/auth")` lands here too.
const sdk = vi.hoisted(() => {
  const authStub = { currentUser: null as null | { delete: () => Promise<void> } };
  return {
    authStub,
    signOut: vi.fn(async () => {
      authStub.currentUser = null;
    }),
    deleteUser: vi.fn(async () => {}),
  };
});
vi.mock("firebase/app", () => ({ initializeApp: () => ({}), getApps: () => [] }));
vi.mock("firebase/auth", () => ({
  initializeAuth: () => sdk.authStub,
  getAuth: () => sdk.authStub,
  inMemoryPersistence: {},
  signOut: sdk.signOut,
  GoogleAuthProvider: { credential: (t: string) => ({ token: t }) },
  signInWithCredential: async () => {
    const user = { delete: sdk.deleteUser, getIdToken: async () => "fb-id-token" };
    sdk.authStub.currentUser = user;
    return { user };
  },
}));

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

describe("firebaseDiscardIdentity", () => {
  // A provider sign-in creates the Firebase user BEFORE the server is asked
  // whether an account may be made from it. When the answer is no — an
  // under-13, whose sign-up never collects their own email — that record (the
  // child's Google address) must not be left in the project. The module reads
  // its env at load, so it is re-imported with a project configured.
  async function configured() {
    vi.stubEnv("VITE_FIREBASE_API_KEY", "AIzaTestKey");
    vi.stubEnv("VITE_FIREBASE_PROJECT_ID", "test-project");
    vi.resetModules();
    return await import("./firebaseAuth.ts");
  }

  beforeEach(() => {
    sdk.authStub.currentUser = null;
    sdk.signOut.mockClear();
    sdk.deleteUser.mockClear();
    sdk.deleteUser.mockImplementation(async () => {});
    vi.stubGlobal("localStorage", memStorage({ [AUTH_USER]: "{}" }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("deletes the user the one-tap just created, then signs out", async () => {
    const m = await configured();
    await m.firebaseSignInWithGoogleIdToken("google-id-token"); // the one-tap: a user now exists
    expect(sdk.authStub.currentUser).not.toBeNull();
    await m.firebaseDiscardIdentity();
    expect(sdk.deleteUser).toHaveBeenCalledTimes(1);
    expect(sdk.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AUTH_USER)).toBeNull(); // the sweep, as on sign-out
  });

  it("still signs out when the delete is refused", async () => {
    // Firebase refuses a delete on a stale sign-in (auth/requires-recent-login);
    // the token at least has to go, and the server's erasure path is the backstop.
    const m = await configured();
    await m.firebaseSignInWithGoogleIdToken("google-id-token");
    sdk.deleteUser.mockImplementation(async () => {
      throw Object.assign(new Error("recent login required"), {
        code: "auth/requires-recent-login",
      });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(m.firebaseDiscardIdentity()).resolves.toBeUndefined();
    expect(sdk.deleteUser).toHaveBeenCalledTimes(1);
    expect(sdk.signOut).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("is a no-op when the SDK never signed anyone in this run", async () => {
    const m = await configured();
    await m.firebaseDiscardIdentity();
    expect(sdk.deleteUser).not.toHaveBeenCalled();
    expect(sdk.signOut).not.toHaveBeenCalled();
  });
});
