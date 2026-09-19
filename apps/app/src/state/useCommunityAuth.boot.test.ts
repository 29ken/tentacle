/**
 * A native cold start, end to end: the token lives ONLY in the Keychain, web
 * storage holds a bare "signed in" marker plus the profile, and the auth store
 * boots from the marker while hydrate() asks the Keychain. The real secureToken
 * module runs here, over a map-backed Keychain, so what is proved is the contract
 * between the two — not a mock of it.
 *
 * Each case boots the store fresh (resetModules + dynamic import), because the
 * seeds — the profile, the marker, the data scope — are read at module load, and
 * a boot is exactly that moment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { keychain, storage } = vi.hoisted(() => {
  const m = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    dump: () => Object.fromEntries(m),
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { keychain: new Map<string, string>(), storage };
});

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@aparajita/capacitor-secure-storage", () => ({
  SecureStorage: {
    getItem: (k: string) => Promise.resolve(keychain.has(k) ? keychain.get(k)! : null),
    setItem: (k: string, v: string) => {
      keychain.set(k, v);
      return Promise.resolve();
    },
    removeItem: (k: string) => {
      keychain.delete(k);
      return Promise.resolve();
    },
  },
}));
vi.mock("./resourceCache.ts", () => ({ clearCache: vi.fn() }));
vi.mock("./firebaseAuth.ts", () => ({ firebaseSignOut: vi.fn() }));
vi.mock("../library/purgeLibrary.ts", () => ({ purgeLocalLibrary: vi.fn() }));
vi.mock("../ui/notices.ts", () => ({ notify: vi.fn() }));

const MARKER = "tentacle.auth.signedIn";
const MIRROR = "tentacle.token";
const PROFILE = "tentacle.community.v1";
const SCOPE = "tentacle.scope.v1";
const KEN = { username: "ken", created_at: "2026-01-01T00:00:00Z", consent_status: "granted" };

/** The device as a signed-in install leaves it: profile + scope in web storage. */
function signedInDevice(): void {
  storage.setItem(PROFILE, JSON.stringify({ user: KEN }));
  storage.setItem(SCOPE, "ken");
}

async function boot() {
  vi.resetModules();
  const [auth, sync, scope] = await Promise.all([
    import("./useCommunityAuth.ts"),
    import("./syncStatus.ts"),
    import("./accountScope.ts"),
  ]);
  return { store: auth.useCommunityAuth, sync, scope: scope.accountScope };
}

beforeEach(() => {
  storage.clear();
  keychain.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.resetModules();
});

describe("native boot — marker + Keychain", () => {
  it("renders signed in from the marker at once, and fills the token in from the Keychain", async () => {
    signedInDevice();
    storage.setItem(MARKER, "1");
    keychain.set("tentacle.token", "from-keychain");
    const { store, sync } = await boot();

    // The synchronous seed: the shell can draw itself signed in before any await…
    expect(store.getState().signedIn).toBe(true);
    expect(store.getState().user?.username).toBe("ken");
    // …but the token is not in web storage, so it is not known yet —
    expect(store.getState().token).toBeNull();
    expect(store.getState().hydrated).toBe(false);
    // — and a null token is "not yet", not "signed out": the once-ever decisions
    // that ask whether local state is complete must keep waiting.
    expect(sync.localStateIsComplete(null)).toBe(false);

    await store.getState().hydrate();

    expect(store.getState().token).toBe("from-keychain");
    expect(store.getState().signedIn).toBe(true);
    expect(store.getState().user?.username).toBe("ken");
    expect(store.getState().hydrated).toBe(true);
    expect(storage.getItem(MARKER)).toBe("1");
  });

  it("marker up, Keychain empty: signed out whole, marker cleared", async () => {
    // The Keychain write at sign-in never landed, or a reinstall wiped the items.
    signedInDevice();
    storage.setItem(MARKER, "1");
    const { store, scope, sync } = await boot();
    expect(store.getState().signedIn).toBe(true);

    await store.getState().hydrate();

    // Not half signed in: no name on the Account tab over anonymous requests, no
    // data scope pointing at an account nobody can act for.
    expect(store.getState().token).toBeNull();
    expect(store.getState().user).toBeNull();
    expect(store.getState().signedIn).toBe(false);
    expect(store.getState().hydrated).toBe(true);
    expect(storage.getItem(MARKER)).toBeNull();
    expect(storage.getItem(PROFILE)).toBeNull();
    expect(scope.owner()).toBeNull();
    // Signed out is now a settled answer.
    expect(sync.localStateIsComplete(null)).toBe(true);
  });

  it("no marker at all: a plain signed-out boot", async () => {
    const { store } = await boot();
    expect(store.getState().signedIn).toBe(false);
    await store.getState().hydrate();
    expect(store.getState().token).toBeNull();
    expect(store.getState().signedIn).toBe(false);
  });

  it("removes the legacy web-storage mirror on the first boot after the update", async () => {
    // An install from before the marker: the token sits in web storage next to
    // the profile, and the Keychain has it too (the write has worked for a while).
    signedInDevice();
    storage.setItem(MIRROR, "the-session");
    keychain.set("tentacle.token", "the-session");
    const { store } = await boot();

    // The mirror's presence is the old "signed in" signal; honoured for this one
    // boot so the update does not flash the sign-in screen.
    expect(store.getState().signedIn).toBe(true);

    await store.getState().hydrate();

    expect(storage.getItem(MIRROR)).toBeNull();
    expect(Object.values(storage.dump())).not.toContain("the-session");
    expect(storage.getItem(MARKER)).toBe("1");
    expect(store.getState().token).toBe("the-session");
    expect(keychain.get("tentacle.token")).toBe("the-session");
  });

  it("sign-out clears the marker, and the next boot is signed out", async () => {
    signedInDevice();
    storage.setItem(MARKER, "1");
    keychain.set("tentacle.token", "from-keychain");
    const { store } = await boot();
    await store.getState().hydrate();
    expect(store.getState().token).toBe("from-keychain");

    await store.getState().signOut();

    expect(store.getState().signedIn).toBe(false);
    expect(storage.getItem(MARKER)).toBeNull();
    // The Keychain removal is fire-and-forget behind the plugin's lazy import.
    await vi.waitFor(() => expect(keychain.has("tentacle.token")).toBe(false));
    const next = await boot();
    expect(next.store.getState().signedIn).toBe(false);
  });

  it("sign-in puts the marker up without the token", async () => {
    const { store } = await boot();
    store.getState().signIn("typed-in", KEN as never);
    expect(store.getState().signedIn).toBe(true);
    expect(storage.getItem(MARKER)).toBe("1");
    expect(Object.values(storage.dump())).not.toContain("typed-in");
    await vi.waitFor(() => expect(keychain.get("tentacle.token")).toBe("typed-in"));
  });
});
