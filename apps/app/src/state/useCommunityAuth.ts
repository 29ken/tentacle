/**
 * Persisted community session. The bearer token is held in secure storage (iOS
 * Keychain / Android Keystore on device; localStorage on web — see secureToken.ts);
 * the non-sensitive profile stays in localStorage so it can seed the first paint
 * synchronously, alongside a bare "signed in" marker. On native the token is NOT
 * in web storage any more, so a cold start knows THAT someone is signed in before
 * it knows the token: `signedIn` is up from the first render, `token` lands when
 * hydrate() has heard from the Keychain. Cleared on sign-out.
 *
 * Reconciles two in-flight changes to this store: account-security's secure-token
 * persistence + boot `hydrate()`, and community's resilient-auth strike counter
 * (a lone background 401 must not sign you out — see MAX_AUTH_STRIKES).
 */
import { create } from "zustand";
import { Capacitor } from "@capacitor/core";
import type { Profile } from "../api/community.ts";
import { setApiBaseUrl } from "../api/client.ts";
import { accountScope } from "./accountScope.ts";
import { renamePersisted } from "./offlineCache.ts";
import { flushHeld, type FlushResult } from "./syncFlush.ts";
import { clearCache } from "./resourceCache.ts";
import { canStore } from "./canStore.ts";
import { useSyncStatus } from "./syncStatus.ts";
import {
  getToken,
  getTokenSync,
  setToken,
  clearToken,
  migrateLegacyToken,
  getUserBlob,
  setUserBlob,
  clearUserBlob,
  bootSignedIn,
  clearSignedInMarker,
  setSignedInMarker,
} from "./secureToken.ts";

const USER_KEY = "tentacle.community.v1";

function loadUser(): Profile | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    const parsed = raw ? (JSON.parse(raw) as { user?: Profile }) : null;
    return parsed && parsed.user ? parsed.user : null;
  } catch {
    return null;
  }
}

function saveUser(user: Profile | null): void {
  if (canStore()) {
    try {
      if (user) localStorage.setItem(USER_KEY, JSON.stringify({ user }));
      else localStorage.removeItem(USER_KEY);
    } catch {
      /* quota/serialization issues must never break the app */
    }
  }
  // Native: mirror into the Keychain so a WebView-localStorage eviction on app kill
  // can't drop the profile and strand a valid token on the signed-out screen.
  if (user) void setUserBlob(JSON.stringify(user));
  else void clearUserBlob();
}

const STRIKE_KEY = "tentacle.community.authStrikes.v1";

/**
 * Consecutive *background* session re-validations the server has rejected. A lone
 * 401 must not sign you out: it can come from a server cold-start, or — when the
 * backend is scaled to more than one instance — from a request that happened to
 * land on a replica that hasn't got your session yet. Only a token the server
 * keeps rejecting is really dead, so we sign out only after this many strikes in
 * a row. The count is persisted (each app reopen is a fresh re-validation in a
 * brand-new JS context, so an in-memory tally would never accumulate) and reset
 * the moment any re-validation succeeds.
 */
export const MAX_AUTH_STRIKES = 2;

function readStrikes(): number {
  if (!canStore()) return 0;
  try {
    return Number(localStorage.getItem(STRIKE_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Record a rejected re-validation; returns the new consecutive strike count. */
export function noteAuthStrike(): number {
  const next = readStrikes() + 1;
  if (canStore()) {
    try {
      localStorage.setItem(STRIKE_KEY, String(next));
    } catch {
      /* a storage hiccup must never crash the catch handler */
    }
  }
  return next;
}

/** Forget any accumulated strikes — a good response, or a fresh sign-in/out. */
export function clearAuthStrikes(): void {
  if (!canStore()) return;
  try {
    localStorage.removeItem(STRIKE_KEY);
  } catch {
    /* ignore */
  }
}

interface CommunityAuthState {
  /** The bearer token — what a request needs. Null while signed out, and ALSO on a
   *  native cold start until hydrate() has read the Keychain; `signedIn` tells the
   *  two apart. */
  token: string | null;
  user: Profile | null;
  /**
   * Does the device believe an account is signed in? Read synchronously at boot
   * from the non-secret marker web storage keeps (secureToken.SIGNED_IN_KEY), so
   * the shell can render signed in at once while the token is still on its way
   * from the Keychain. It is a belief until `hydrated`: hydrate() confirms it from
   * the Keychain or, finding nothing there, withdraws it and clears the marker.
   * Anything that must SEND the token keys on `token`; anything that only needs
   * to know which shell to draw can key on this.
   */
  signedIn: boolean;
  /** False until the token has been read from secure storage at boot. True
   *  immediately on web (the token is read synchronously from localStorage), so
   *  only a native cold start has a brief `!hydrated` window. */
  hydrated: boolean;
  /** Read the token from secure storage once at startup (runs the legacy migration). */
  hydrate: () => Promise<void>;
  signIn: (token: string, user: Profile) => void;
  /** Refresh the cached profile (e.g. after an edit) without touching the token. */
  setUser: (user: Profile) => void;
  /** Uploads what the server has not received first; resolves once the purge is done. */
  signOut: (opts?: SignOutOptions) => Promise<void>;
}

export interface SignOutOptions {
  /**
   * Revoke the session on the server (POST /logout, taking the push registration
   * with it). Passed in rather than called by the caller first, because the order
   * matters: the flush below needs a live token, and a caller that revoked and THEN
   * signed out made every unsynced run 401 on its way up — held on the device under
   * a notice about the next sign-in, when it could simply have been uploaded. Errors
   * are swallowed; the local session goes regardless.
   */
  revoke?: () => Promise<unknown>;
  /**
   * The account no longer exists (DELETE /me succeeded). There is nothing to upload
   * to and nothing to hold FOR: the flush is skipped, any hold is released, and the
   * device's copy is erased outright. Without this, deletion ran the ordinary flush
   * against a session the cascade had just killed, the 401 set a hold, and the
   * account the person had just permanently deleted stayed on the device — waiting,
   * said the notice, to sync into it.
   */
  purge?: boolean;
}

/**
 * Bumped by every sign-in and sign-out. `hydrate()` snapshots it before its awaits
 * and bails if it moved: a sign-out that lands while the Keychain read is in
 * flight (the 401-strike auto sign-out on a slow native cold start) must not be
 * overwritten by the stale token + profile hydrate would then re-save — that
 * resurrects a session the server already killed, re-scoping every store for a
 * dead account. Same for a sign-in racing a slow hydrate: the fresh token wins.
 */
let authEpoch = 0;

/**
 * The one line the player is told when their practice stayed on the device. It has to
 * be TRUE for the account in question: "it will sync the next time you sign in" is so
 * for a dead network or a revoked token, and a promise nobody can keep for an under-13
 * whose every upload the server refuses until a parent (or a birth year) settles the
 * account — that copy waits for the approval, not for the sign-in. Fixed English
 * strings on purpose: the DOM translator matches exact source text, so each has a
 * dictionary entry in every locale.
 *
 * `parked` is the third thing that can stay behind: a scan the account never took
 * (library/shelf/scanSync). Its bytes, page plan, marks and takes are kept on the
 * device under this account's name and sent when it signs back in, and the player is
 * told so — this used to be silent, on the grounds that an oversize scan would say it
 * at every sign-out, but a sentence that repeats is better than sheet music that seems
 * to vanish, and the reader now offers to send an oversize scan so it need not repeat.
 * Still one line: the practice and the shelf come first, since either of those
 * sentences already says the library stays.
 */
export function heldNotice(
  held: { practice: FlushResult | null; library: FlushResult | null },
  consent: Profile["consent_status"],
  parked = false,
): string | null {
  // Practice first when both are held: it is the one the player watched accrue.
  if (held.practice) {
    if (held.practice !== "blocked") return "Your practice hasn't uploaded yet — it will sync the next time you sign in.";
    return consent === "pending"
      ? "Your practice stays on this device until a parent approves your account."
      : "Tell us your birth year in Settings to back up your practice.";
  }
  if (held.library) {
    if (held.library !== "blocked") return "Your library hasn't uploaded yet — it will sync the next time you sign in.";
    return consent === "pending"
      ? "Your library stays on this device until a parent approves your account."
      : "Tell us your birth year in Settings to back up your library.";
  }
  if (parked) return "Scans that haven't reached your account stay on this device until they do.";
  return null;
}

export const useCommunityAuth = create<CommunityAuthState>((set, get) => ({
  // Web seeds the token synchronously from localStorage. Native cannot — the token
  // is only in the Keychain, which answers asynchronously — so it seeds null and
  // relies on `signedIn` (the boot marker) to keep the logged-out screen from
  // flashing before hydrate() runs; hydrate() then fills the token in.
  token: getTokenSync(),
  user: loadUser(),
  signedIn: bootSignedIn(),
  hydrated: !Capacitor.isNativePlatform(),
  hydrate: async () => {
    if (get().hydrated) return;
    const epoch = authEpoch;
    await migrateLegacyToken();
    const token = await getToken();
    // Signed in or out while we were reading: that call settled the store (and
    // marked it hydrated) — what we just read is the state it replaced.
    if (authEpoch !== epoch) return;
    if (!token) {
      // Nothing in the Keychain: the marker was a stale belief (the Keychain write
      // at sign-in never landed, the read failed, or a reinstall wiped the items —
      // the native first-launch check does that on purpose, since the Keychain
      // outlives an uninstall and would otherwise hand the next owner of the phone
      // the last one's session). Withdraw it whole. Leaving the profile up with no
      // token behind it is the half-signed-in state: the Account tab greets you by
      // name while every request goes out anonymous, and the next boot resolves
      // the data scope to an account nobody can act for. The scoped buckets
      // themselves stay where they are — this is not a sign-out, nothing is
      // flushed or purged — so signing back in as the same account picks them up.
      clearSignedInMarker();
      if (get().user || accountScope.owner()) {
        // Only the web-storage profile goes; the Keychain's copy stays beside the
        // token it was written with. A launch whose Keychain read merely FAILED
        // (device still locked, a plugin hiccup) then recovers both on the next
        // one — the evicted-boot path below — instead of finding a token it
        // cannot name and dropping it. A Keychain that was wiped took the blob
        // with it, so nothing lingers in that case.
        if (canStore()) {
          try {
            localStorage.removeItem(USER_KEY);
          } catch {
            /* ignore */
          }
        }
        accountScope.switchTo(null);
      }
      set({ token: null, user: null, signedIn: false, hydrated: true });
      return;
    }
    let user = get().user;
    let recovered = false;
    if (token && !user) {
      // The localStorage profile was evicted (iOS can wipe WebView storage on a
      // full kill); restore it from the durable Keychain copy so the still-valid
      // token keeps the user signed in instead of dumping them at the login screen.
      const blob = await getUserBlob();
      if (authEpoch !== epoch) return;
      if (blob) {
        try {
          user = JSON.parse(blob) as Profile;
          recovered = true;
        } catch {
          /* corrupt blob → stay signed out */
        }
      }
    }
    if (token && !user) {
      // A token with no profile: localStorage was evicted AND the durable copy is
      // missing or unreadable. The app then renders as signed OUT — Settings even
      // hides the Account panel, so there is no way to sign the token out — while
      // api/client's authToken() keeps reading it straight from secure storage. The
      // next child to pick the device up would have their graded takes, annotations
      // and studio minutes POSTed into an account nobody here can see. A session we
      // cannot name is not a session, so let the token go with the profile.
      await clearToken();
      if (authEpoch !== epoch) return;
      set({ token: null, user: null, signedIn: false, hydrated: true });
      return;
    }
    if (recovered && user) {
      // Whatever evicted the profile evicted the scope marker with it, so
      // accountScope resolved this boot as ANONYMOUS (it peeks the very key that
      // went missing). Point it back at the account before anything reads or
      // writes personal data — otherwise the whole run accrues into the
      // anonymous buckets, and that work is orphaned on the next launch, when
      // the scope resolves properly again: adoption only runs when no scope was
      // ever saved, and absorption only on an explicit sign-in. Practice time
      // was the visible cost — the studio clock reading 0:00 after a swipe-out
      // even though the account had the minutes (see state/studioMirror, which
      // restores them from disk once this points at the right account).
      //
      // Ordering matches signIn(): the scope switches BEFORE effects see the
      // token, so the syncs merge the right local state. saveUser puts the
      // profile back in localStorage too, so the next boot resolves the scope
      // synchronously and never reaches this path at all.
      saveUser(user);
      accountScope.switchTo(user.username);
    }
    // The Keychain confirmed the session, so the next launch may believe it
    // straight away. Re-asserted rather than assumed: the marker was born with
    // this boot path, so an install that just updated has none, and web storage
    // can lose it while the Keychain keeps the token.
    setSignedInMarker();
    set({ token, user, signedIn: true, hydrated: true });
  },
  signIn: (token, user) => {
    authEpoch++;
    void setToken(token);
    saveUser(user);
    clearAuthStrikes(); // a fresh token starts with a clean slate
    // Show this account's on-device practice data (absorbing anything played
    // signed out) BEFORE effects see the token, so the account-backup sync
    // merges the right local state (see accountScope.ts / usePracticeSync).
    // …but not if what is waiting under this name was held for a different
    // registration of it (see PRACTICE_HOLD_KEY): that is the previous holder's
    // practice, and adopting it would upload theirs as this account's.
    accountScope.settleHold(user.username, user.created_at);
    accountScope.switchTo(user.username);
    set({ token, user, signedIn: true, hydrated: true });
  },
  setUser: (user) => {
    // A username change moves the account's on-device data with it — the scoped
    // localStorage keys and every durable twin registered with the scope (the practice
    // archive), plus the offline resource cache, whose folder is named after the
    // account rather than registered as a scoped store. Anything not moved here is
    // orphaned under the old name: invisible to the app, and missed by both the
    // sign-out purge and account deletion, which only ever ask for the current name.
    const prev = get().user;
    if (prev && prev.username !== user.username) {
      accountScope.rename(prev.username, user.username);
      void renamePersisted(prev.username, user.username);
    }
    saveUser(user);
    set({ user });
  },
  signOut: async (opts = {}) => {
    // The epoch bump is synchronous and first: a hydrate() racing this sign-out must
    // see it before the first await below, or it re-saves the dead session.
    const epoch = ++authEpoch;
    const user = get().user;
    const username = user?.username ?? null;
    // Sync FIRST, while the token and the scope are still this account's. What the
    // server has not received is uploaded now — the practice backup and the library
    // shelf, side by side, each under its own deadline; what cannot be uploaded
    // (offline, a token already dead, a restore that never finished, a server that
    // refuses the account's writes until a parent consents) is HELD: clearAccount
    // below leaves those buckets under this account's own scope, where only this
    // account signing back in can reach them, and the sync then merges and uploads
    // them. Nothing is ever attached to whoever signs in next (audit b3#48). The
    // shelf and studio modules are imported lazily like the purge is, so auth does
    // not pull the library or the Studio into its module graph.
    //
    // The practice reaches the server by two roads. The snapshot (runs, sheets,
    // gamify, deep) goes up through usePracticeSync; the Studio's day buckets go up
    // separately, a PUT per whole minute practised (useStudioStatsSync), and that
    // PUT swallows failure. A Studio-only session practised offline never changes
    // the snapshot, so asking the snapshot alone answered "nothing" and the minutes
    // were purged with no hold — off the leaderboard, the hours ladder and Inky's
    // growth, while the server kept its last successful total. Either road failing
    // holds the practice.
    const held: { practice: FlushResult | null; library: FlushResult | null } = { practice: null, library: null };
    if (username && get().token && !opts.purge) {
      const [{ flushPracticeSync }, { flushShelfSync }, { flushStudioMinutes }] = await Promise.all([
        import("./usePracticeSync.ts"),
        import("../library/shelf/shelfSync.ts"),
        import("./useStudioStatsSync.ts"),
      ]);
      const [practice, library, minutes] = await Promise.all([
        flushPracticeSync(),
        flushShelfSync(),
        flushStudioMinutes(),
      ]);
      if (flushHeld(practice)) held.practice = practice;
      else if (flushHeld(minutes)) held.practice = minutes;
      if (flushHeld(library)) held.library = library;
    }
    if (opts.revoke) await opts.revoke().catch(() => undefined);
    // Signed in (or out again) while the uploads were out: that call owns the store
    // now — the token and scope here are someone else's, and tearing them down would
    // sign THAT session out and purge under the wrong name.
    if (authEpoch !== epoch) return;
    let parked = false;
    if (username && user) {
      if (held.practice) accountScope.holdPractice(username, user.created_at);
      else if (opts.purge) accountScope.releasePractice(username);
      // The shelf keys are held by clearAccount; the scans' BYTES are not keys, and
      // the shelf flush says nothing about them: the document records what the
      // account HAS, while the pages travel on the sweep's own clock. A scan imported
      // inside that sweep's debounce, one still on the wire, one over the auto-upload
      // size (never sent unasked), or one whose upload failed while the tiny shelf
      // PUT landed is on this device alone with the shelf "synced". So whatever the
      // flush answered, every scan the account is not known to hold is set aside
      // under this account's name now, while the scope and token are still its own,
      // and the library is held while anything waits — clearAccount keeps the parked
      // rows only under the hold. The next sign-in as this account lists and sends
      // them (library/shelf), and the player is told they stay (heldNotice) — with
      // their page plan, marks and takes, not just their bytes (library/purgeLibrary).
      // A deleted account has nothing coming back to it, so nothing is parked for it.
      if (!opts.purge) {
        const { parkUnsentScans } = await import("../library/shelf/scanSync.ts");
        if (authEpoch !== epoch) return;
        parked = parkUnsentScans();
      }
      if (held.library || parked) accountScope.holdLibrary(username, user.created_at);
      else if (opts.purge) accountScope.releaseLibrary(username);
    }
    void clearToken();
    saveUser(null);
    clearAuthStrikes();
    // Also drop the Firebase identity (best-effort, lazy — a no-op when Firebase
    // isn't configured or was never used this run) so the next sign-in starts clean.
    void import("./firebaseAuth.ts").then((m) => m.firebaseSignOut());
    // Back to the anonymous scope, then erase this account's on-device copy so a
    // signed-out account leaves nothing a recycled username could inherit on a
    // shared device.
    //
    // This USED to say "the server backup restores it on the next sign-in, so no
    // real data is lost". That is not true, and the three places it is untrue are
    // the ones worth knowing about before changing anything here:
    //
    //   - LESSONS have no server copy at all. /lessons/process is a transcription
    //     job, not storage; there is no list or restore endpoint. Signing out
    //     destroys every transcript, summary and recording outright.
    //   - The PRACTICE ARCHIVE is uncapped on device but the backup is capped at
    //     200 runs / 50 details (see state/runArchive.ts, which says so itself).
    //     Everything past the cap is gone with nothing to recover from.
    //   - An UNSYNCED session used to be cancelled, not flushed: the push is
    //     debounced 2500 ms from an effect keyed on the token, so setting token:
    //     null tore the effect down and its cleanup cleared the timer. That is
    //     what the flush ABOVE is for — it runs before the token goes, so its 409
    //     branch (applySnapshot) still writes into this account's own scope, not
    //     the next person's — and what it cannot upload is held rather than purged.
    //
    // Narrowing the rest of the purge (lessons, the archive past the cap) is still
    // a product call about shared devices, not something to change quietly here.
    accountScope.switchTo(null);
    accountScope.clearAccount(username);
    const notice = heldNotice(held, user?.consent_status, parked);
    if (notice) {
      const { notify } = await import("../ui/notices.ts");
      notify({ text: notice, key: "practice-held" });
    }
    // The in-memory resource cache is NOT account-scoped ("community:classrooms",
    // "community:leaderboard:friends", …), and useCachedResource paints from it before
    // revalidating — so without this the next account briefly saw this one's classrooms
    // (join codes included) and friends leaderboard. The username drops this account's
    // DURABLE copy too (state/offlineCache), which otherwise outlives the process and
    // would hand the next person a class list off disk.
    clearCache(username);
    // The library's stores (imports, per-document recordings/bookmarks/marks and
    // their filesystem/IndexedDB twins) are keyed by content hash, not account —
    // left in place, a shared iPad hands the next user this one's practice audio
    // and class-private parts. Lazy import, like the Firebase sign-out above, so
    // auth doesn't pull the library into its module graph.
    void import("../library/purgeLibrary.ts").then((m) => m.purgeLocalLibrary());
    // The Settings server override is device-global, not account-scoped, and
    // survives a relaunch — so left in place it would aim the NEXT person's
    // sign-in (their password, or a Firebase ID token good against the real
    // backend) at whatever host this one typed. Back to the build default; a
    // dev pointing at their laptop re-enters it after signing out.
    setApiBaseUrl(null);
    // Signed out IS a settled boot state: a hydrate() still in flight bails on the
    // epoch, and must not be re-run later to "finish" what it never needed to.
    set({ token: null, user: null, signedIn: false, hydrated: true });
  },
}));

// Tell the sync ledger when this store knows whether anyone is signed in. The
// ledger's "local state is complete" answer is true for a null token — signed out,
// the device IS the truth — which was right when the token was seeded
// synchronously and is a trap now that a native cold start holds null for the
// first milliseconds of every signed-in boot: the once-ever decisions that ask it
// (The Deep's award backfill, the streak-restore offer) would read a half-restored
// device as the whole story. The ledger is a leaf that imports nothing, so it
// cannot ask this store itself; this store tells it. Mirrored, not latched, so a
// test that resets `hydrated` sees the ledger follow.
useSyncStatus.getState().setAuthSettled(useCommunityAuth.getState().hydrated);
useCommunityAuth.subscribe((s) => useSyncStatus.getState().setAuthSettled(s.hydrated));
