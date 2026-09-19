import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Boot recovery when iOS has dropped the WebView's localStorage on a force-quit:
 * the Keychain still has the token and the profile, so the player stays signed
 * in — and the account's on-device data has to come back with them.
 *
 * Native is mocked on, because that is the only platform where the two stores
 * can disagree (on web the profile IS localStorage, so there is nothing to
 * recover from).
 */
const { keychain } = vi.hoisted(() => ({
  keychain: { token: null as string | null, blob: null as string | null },
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("./secureToken.ts", () => ({
  getToken: () => Promise.resolve(keychain.token),
  getTokenSync: () => null, // localStorage is gone — nothing to seed from
  setToken: vi.fn(),
  clearToken: vi.fn(),
  migrateLegacyToken: () => Promise.resolve(),
  bootSignedIn: () => false,
  clearSignedInMarker: vi.fn(),
  setSignedInMarker: vi.fn(),
  getUserBlob: () => Promise.resolve(keychain.blob),
  setUserBlob: vi.fn(),
  clearUserBlob: vi.fn(),
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));
// signOut's lazy side-effects — neither is the subject here.
vi.mock("./firebaseAuth.ts", () => ({ firebaseSignOut: vi.fn() }));
vi.mock("../library/purgeLibrary.ts", () => ({ purgeLocalLibrary: vi.fn() }));

import { accountScope } from "./accountScope.ts";
import { clearToken } from "./secureToken.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";

beforeEach(() => {
  vi.clearAllMocks();
  keychain.token = null;
  keychain.blob = null;
  accountScope.switchTo(null); // an evicted boot resolves as anonymous
  useCommunityAuth.setState({ token: null, user: null, hydrated: false });
});

describe("useCommunityAuth.hydrate — recovering an evicted boot", () => {
  it("points the data scope back at the account it just restored", async () => {
    keychain.token = "still-valid";
    keychain.blob = JSON.stringify({ username: "ken" });
    expect(accountScope.owner()).toBeNull();

    await useCommunityAuth.getState().hydrate();

    // Without this the whole run reads and writes the ANONYMOUS buckets — the
    // studio clock at 0:00, the streak gone — and that work is then orphaned on
    // the next launch, when the scope resolves to the account again.
    expect(accountScope.owner()).toBe("ken");
    expect(useCommunityAuth.getState().user?.username).toBe("ken");
    expect(useCommunityAuth.getState().token).toBe("still-valid");
  });

  it("leaves the scope alone on a normal boot, where localStorage kept the profile", async () => {
    keychain.token = "still-valid";
    keychain.blob = JSON.stringify({ username: "ken" });
    // The synchronous seed already found the profile, so the scope resolved with
    // it at module load; hydrate has nothing to recover.
    useCommunityAuth.setState({ user: { username: "ken" } as never });
    const spy = vi.spyOn(accountScope, "switchTo");

    await useCommunityAuth.getState().hydrate();

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("stays signed out — and anonymous — when the durable profile is corrupt", async () => {
    keychain.token = "still-valid";
    keychain.blob = "{not json";

    await useCommunityAuth.getState().hydrate();

    expect(useCommunityAuth.getState().user).toBeNull();
    expect(accountScope.owner()).toBeNull();
  });

  it("drops a token it cannot name, rather than uploading as an invisible account", async () => {
    keychain.token = "still-valid";
    keychain.blob = null; // the secure-storage write failed at sign-in, or the read did

    await useCommunityAuth.getState().hydrate();

    // Keeping the token here is the leak: the UI reads signed out (and Settings
    // hides the Account panel, so it cannot be signed out), yet api/client's
    // authToken() reads secure storage — so the NEXT child's takes and annotations
    // would be POSTed into the previous account. Clearing it is what makes the
    // signed-out screen true.
    expect(useCommunityAuth.getState().token).toBeNull();
    expect(useCommunityAuth.getState().user).toBeNull();
    expect(useCommunityAuth.getState().hydrated).toBe(true);
    expect(clearToken).toHaveBeenCalled();
  });

  it("does not run twice — a second call is a no-op", async () => {
    keychain.token = "still-valid";
    keychain.blob = JSON.stringify({ username: "ken" });
    await useCommunityAuth.getState().hydrate();
    const spy = vi.spyOn(accountScope, "switchTo");
    await useCommunityAuth.getState().hydrate();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("useCommunityAuth.hydrate — racing a sign-in / sign-out", () => {
  it("does not resurrect a session signed out while it was reading the Keychain", async () => {
    keychain.token = "revoked-by-server";
    keychain.blob = JSON.stringify({ username: "ken" });
    // The 401-strike sign-out (CommunityView's boot re-validation) lands while
    // hydrate() is still sitting on the Keychain read.
    const pending = useCommunityAuth.getState().hydrate();
    useCommunityAuth.getState().signOut();
    await pending;

    // Without the epoch check hydrate re-saved the dead token + profile and
    // re-scoped every store for the account the server had already killed.
    expect(useCommunityAuth.getState().token).toBeNull();
    expect(useCommunityAuth.getState().user).toBeNull();
    expect(accountScope.owner()).toBeNull();
    // Signed out is a settled boot state — a later hydrate() has nothing to do.
    expect(useCommunityAuth.getState().hydrated).toBe(true);
    await useCommunityAuth.getState().hydrate();
    expect(useCommunityAuth.getState().token).toBeNull();
  });

  it("lets a sign-in that lands mid-hydrate win over the stale Keychain read", async () => {
    keychain.token = null; // a fresh install: nothing durable yet
    const pending = useCommunityAuth.getState().hydrate();
    useCommunityAuth.getState().signIn("fresh", { username: "ken" } as never);
    await pending;

    // The old code's unconditional final set() wrote the null it had read over
    // the token the player had just typed in — an instant sign-out.
    expect(useCommunityAuth.getState().token).toBe("fresh");
    expect(useCommunityAuth.getState().user?.username).toBe("ken");
    expect(accountScope.owner()).toBe("ken");
  });
});
