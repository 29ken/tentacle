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
  getUserBlob: () => Promise.resolve(keychain.blob),
  setUserBlob: vi.fn(),
  clearUserBlob: vi.fn(),
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));

import { accountScope } from "./accountScope.ts";
import { useCommunityAuth } from "./useCommunityAuth.ts";

beforeEach(() => {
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
