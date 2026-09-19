/**
 * What a scan sweep decides to send.
 *
 * The two rules here are quietly load-bearing. Sending smallest-first means a library of
 * ordinary parts is never stuck behind one enormous scan, so an interrupted sweep has
 * delivered as many pieces as it could rather than as few. And holding back anything over
 * the threshold is what keeps a sixty-page import from starting a long upload on a
 * school's wifi without being asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// The scope manager captures localStorage when its module loads, so the fake has to exist
// before any import below runs — hence hoisted. It is what lets the parking be driven for
// real: the rows land under the account's scoped key.
const { storage } = vi.hoisted(() => {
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
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return { storage };
});
vi.mock("../../api/scans.ts", () => ({
  listScans: vi.fn(async () => null),
  uploadScan: vi.fn(async () => "ok"),
  deleteScan: vi.fn(async () => true),
  fetchScan: vi.fn(async () => null),
  discardFetched: vi.fn(async () => undefined),
}));
vi.mock("./shelfPieces.ts", () => ({ notePiece: vi.fn(), pieceManifest: () => ({ pieces: {} }) }));

import { listScans, uploadScan } from "../../api/scans.ts";
import { accountScope } from "../../state/accountScope.ts";
import { useCommunityAuth } from "../../state/useCommunityAuth.ts";
import { parkedScans, useImports, type SavedImport } from "../../state/useImports.ts";
import { clearNotices, dismissNotice, peekNotices } from "../../ui/notices.ts";
import { noteLibraryPush, resetLibraryHold } from "../syncHold.ts";
import {
  AUTO_UPLOAD_MAX,
  SENDING_COPY,
  SERVER_SCAN_MAX,
  accountHasScan,
  knownScans,
  parkUnsentScans,
  planSweep,
  sendHoldHint,
  sendOutcomeCopy,
  sendRowState,
  sendScanFromReader,
  sweepScans,
  unsentScans,
  wholeMb,
} from "./scanSync.ts";

const scan = (id: string, byteSize: number): SavedImport => ({
  id,
  kind: "pdf",
  title: id,
  source: "imslp",
  byteSize,
  pageCount: 4,
  intrinsicW: 595,
  intrinsicH: 842,
  addedAt: 1,
});

const MB = 1024 * 1024;

describe("planSweep", () => {
  it("sends only what the account is missing", () => {
    const here = [scan("a", MB), scan("b", MB), scan("c", MB)];
    const { queue } = planSweep(here, new Set(["b"]));
    expect(queue.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("sends nothing when the account already has it all", () => {
    const here = [scan("a", MB), scan("b", MB)];
    expect(planSweep(here, new Set(["a", "b"])).queue).toEqual([]);
  });

  it("sends smallest first", () => {
    const here = [scan("big", 20 * MB), scan("small", MB), scan("mid", 5 * MB)];
    const { queue } = planSweep(here, new Set());
    expect(queue.map((s) => s.id)).toEqual(["small", "mid", "big"]);
  });

  it("holds back anything over the threshold, and names it", () => {
    const here = [scan("ok", MB), scan("huge", AUTO_UPLOAD_MAX + 1)];
    const { queue, oversize } = planSweep(here, new Set());
    expect(queue.map((s) => s.id)).toEqual(["ok"]);
    expect(oversize).toEqual(["huge"]);
  });

  it("treats a scan exactly at the threshold as sendable", () => {
    const { queue, oversize } = planSweep([scan("edge", AUTO_UPLOAD_MAX)], new Set());
    expect(queue.map((s) => s.id)).toEqual(["edge"]);
    expect(oversize).toEqual([]);
  });

  it("never reports something the account already has as oversize", () => {
    // Otherwise a big scan that HAS been sent would nag to be sent for ever.
    const here = [scan("huge", AUTO_UPLOAD_MAX + 1)];
    expect(planSweep(here, new Set(["huge"])).oversize).toEqual([]);
  });

  it("is a no-op on an empty library", () => {
    expect(planSweep([], new Set())).toEqual({ queue: [], oversize: [] });
  });
});

describe("unsentScans", () => {
  it("names every scan the account is not known to hold, the oversize ones included", () => {
    // A sign-out is deciding what it may destroy: an oversize scan the player never chose
    // to send is still one only this device holds.
    const here = [scan("a", MB), scan("huge", AUTO_UPLOAD_MAX + 1), scan("c", MB)];
    expect([...unsentScans(here, new Set(["c"]))].sort()).toEqual(["a", "huge"]);
  });

  it("names everything when no sweep has asked the account yet", () => {
    expect([...unsentScans([scan("a", MB)], new Set())]).toEqual(["a"]);
  });
});

describe("what the account is known to hold is one session's knowledge", () => {
  const index = (...ids: string[]) => ({
    scans: ids.map((scan_id) => ({ scan_id, bytes: MB, created_at: "2026-09-01T00:00:00Z" })),
    used_bytes: 0,
    quota_bytes: 0,
  });

  beforeEach(() => {
    storage.clear();
    vi.mocked(listScans).mockReset();
    useCommunityAuth.setState({ token: null, user: null });
    accountScope.switchTo(null);
    useImports.setState({ list: [] });
  });

  it("is forgotten when the token changes, so the next account starts from 'not sent'", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    useImports.setState({ list: [scan("a", MB)] });
    vi.mocked(listScans).mockResolvedValueOnce(index("a"));
    await sweepScans();
    expect(accountHasScan("a")).toBe(true);
    expect([...knownScans()]).toEqual(["a"]);
    // The first account leaves; the next one imports the same part (same id — it is the
    // hash of the file). Nothing the new account holds has been asked about yet.
    useCommunityAuth.setState({ token: "gus-token" });
    expect(accountHasScan("a")).toBe(false);
    expect(knownScans().size).toBe(0);
    expect([...unsentScans([scan("a", MB)], knownScans())]).toEqual(["a"]);
  });

  it("parks the next account's copy of a scan the last account uploaded", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    useImports.setState({ list: [scan("a", MB)] });
    vi.mocked(listScans).mockResolvedValueOnce(index("a"));
    await sweepScans();
    // The next account, with no sweep landed yet, leaves with the same part on the device.
    useCommunityAuth.setState({ token: "gus-token" });
    accountScope.switchTo("gus");
    useImports.setState({ list: [scan("a", MB)] });
    expect(parkUnsentScans()).toBe(true);
    expect(parkedScans("gus").map((d) => d.id)).toEqual(["a"]);
    expect(useImports.getState().list).toEqual([]);
  });

  it("answers for what already waits under the name, not only for this call", () => {
    useCommunityAuth.setState({ token: "ken-token" });
    accountScope.switchTo("ken");
    storage.setItem("tentacle.imports.held::u:ken", JSON.stringify([scan("old", MB)]));
    useImports.setState({ list: [] });
    expect(parkUnsentScans()).toBe(true);
    accountScope.switchTo("gus");
    expect(parkUnsentScans()).toBe(false);
  });

  it("discards an index that arrives after the session it was asked for has ended", async () => {
    useCommunityAuth.setState({ token: "ken-token" });
    let answer!: (v: ReturnType<typeof index>) => void;
    vi.mocked(listScans).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const sweep = sweepScans();
    useCommunityAuth.setState({ token: "gus-token" });
    answer(index("a"));
    await sweep;
    expect(accountHasScan("a")).toBe(false);
  });
});

describe("the reader's 'Send to your account' row", () => {
  // The sweep holds back anything over the threshold and used to tell nobody, so an
  // oversize scan simply never reached the account. The row is the missing ask: shown
  // for exactly the scans the sweep leaves, and only while sending them is possible.
  const big = scan("big", 40 * MB);
  const row = (
    s: SavedImport | null,
    o: Partial<{ signedIn: boolean; onAccount: boolean; online: boolean; sending: boolean; held: boolean }> = {},
  ) =>
    sendRowState(s, o.signedIn ?? true, o.onAccount ?? false, o.online ?? true, o.sending ?? false, o.held ?? false);

  it("appears for a scan over the auto-upload threshold that the account lacks", () => {
    expect(row(big)).toEqual({ visible: true, tooBig: false, held: false, enabled: true });
  });

  it("explains instead of offering while the server refuses the account's library until consent lands", () => {
    // A tap here would be a 40 MB upload ending in the same 403 the sweep already got;
    // the row says why it is not offering, in the words the Library uses for the hold.
    expect(row(big, { held: true })).toEqual({ visible: true, tooBig: false, held: true, enabled: false });
    expect(sendHoldHint("parental_consent_required")).toBe("until a parent approves");
    expect(sendHoldHint("age_unknown")).toBe("needs your birth year");
  });

  it("stays away for a scan the sweep sends by itself", () => {
    expect(row(scan("small", AUTO_UPLOAD_MAX)).visible).toBe(false);
  });

  it("stays away signed out, once the account holds it, and with no scan open", () => {
    expect(row(big, { signedIn: false }).visible).toBe(false);
    expect(row(big, { onAccount: true }).visible).toBe(false);
    expect(row(null).visible).toBe(false);
  });

  it("is disabled offline and while the send is on its way", () => {
    expect(row(big, { online: false })).toEqual({ visible: true, tooBig: false, held: false, enabled: false });
    expect(row(big, { sending: true })).toEqual({ visible: true, tooBig: false, held: false, enabled: false });
  });

  it("explains instead of offering past the server's ceiling", () => {
    const huge = scan("huge", SERVER_SCAN_MAX + 1);
    expect(row(huge)).toEqual({ visible: true, tooBig: true, held: false, enabled: false });
    expect(row(scan("atMax", SERVER_SCAN_MAX)).tooBig).toBe(false);
  });

  it("names the size in whole megabytes, rounded up", () => {
    expect(wholeMb(40 * MB)).toBe(40);
    expect(wholeMb(25 * MB + 1)).toBe(26); // never "25 MB" beside a rule that sends 25 MB alone
  });

  describe("tapping it", () => {
    let session = 0;
    beforeEach(async () => {
      storage.clear();
      clearNotices();
      vi.mocked(uploadScan).mockReset();
      vi.mocked(uploadScan).mockResolvedValue("ok");
      // A fresh session each time, learned by one empty sweep — what the account is known
      // to hold is per token, and a landed send only counts for a session a sweep has seen.
      useCommunityAuth.setState({ token: `send-${session++}`, user: null });
      useImports.setState({ list: [big], readBytes: async (id) => (id === "big" ? new Uint8Array([1, 2, 3]) : null) });
      vi.mocked(listScans).mockResolvedValueOnce({ scans: [], used_bytes: 0, quota_bytes: 0 });
      await sweepScans();
      expect(vi.mocked(uploadScan)).not.toHaveBeenCalled(); // over the threshold: the sweep left it
    });

    it("uploads THAT scan's bytes, marks it as on the account, and says so", async () => {
      expect(await sendScanFromReader(big)).toBe("ok");
      expect(vi.mocked(uploadScan)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(uploadScan).mock.calls[0][0]).toBe("big");
      expect([...vi.mocked(uploadScan).mock.calls[0][1]]).toEqual([1, 2, 3]);
      expect(accountHasScan("big")).toBe(true); // the row goes on the next open of the menu
      expect(peekNotices().map((n) => n.text)).toEqual(["Sent to your account."]);
    });

    it("shows progress from the tap, and the outcome takes its place", async () => {
      // The tap closes the menu, and a 40 MB upload can take minutes: with the row's
      // "Sending…" hint behind a closed menu, nothing on screen said anything was
      // happening. The notice is the one place progress and result both go.
      let land: (r: "ok") => void = () => {};
      vi.mocked(uploadScan).mockImplementation(() => new Promise((resolve) => (land = resolve)));
      const send = sendScanFromReader(big);
      try {
        await Promise.resolve();
        expect(peekNotices().map((n) => [n.text, n.ttlMs])).toEqual([["Sending that scan to your account…", null]]);
      } finally {
        land("ok"); // whatever the assertion said, the upload lands, or the next test finds it in flight
      }
      expect(await send).toBe("ok");
      expect(peekNotices().map((n) => n.text)).toEqual(["Sent to your account."]);
    });

    it("re-shows the progress on a second tap while the send is on its way, and says nothing else", async () => {
      let land: (r: "ok") => void = () => {};
      vi.mocked(uploadScan).mockImplementation(() => new Promise((resolve) => (land = resolve)));
      const first = sendScanFromReader(big);
      try {
        await Promise.resolve();
        dismissNotice(peekNotices()[0].id); // the player swiped it away, then wondered
        expect(peekNotices()).toEqual([]);
        expect(await sendScanFromReader(big)).toBe("busy");
        expect(peekNotices().map((n) => n.text)).toEqual(["Sending that scan to your account…"]);
      } finally {
        land("ok");
      }
      await first;
      // One outcome, for both taps — the second never started an upload of its own.
      expect(vi.mocked(uploadScan)).toHaveBeenCalledTimes(1);
      expect(peekNotices().map((n) => n.text)).toEqual(["Sent to your account."]);
    });

    it("tells the player what they can act on: out of room is not 'try again'", async () => {
      vi.mocked(uploadScan).mockResolvedValue("quota");
      expect(await sendScanFromReader(big)).toBe("quota");
      expect(accountHasScan("big")).toBe(false);
      expect(peekNotices().map((n) => n.text)).toEqual(["Your account is out of room for scans."]);
    });

    it("reports a dead network as something to wait out", async () => {
      vi.mocked(uploadScan).mockResolvedValue("failed");
      await sendScanFromReader(big);
      expect(peekNotices().map((n) => n.text)).toEqual([
        "Couldn't send that scan — check your connection and try again.",
      ]);
    });

    it("names the consent hold, not the connection, when the server refuses the account's library", async () => {
      // An under-13 whose parent has not approved gets a 403 with X-Consent-Required on a
      // perfectly good connection. "Check your connection" sent them to the wifi settings;
      // the hold's own sentence says what is actually being waited on.
      vi.mocked(uploadScan).mockImplementation(async () => {
        noteLibraryPush(new Response(null, { status: 403, headers: { "X-Consent-Required": "parental_consent_required" } }));
        return "consent";
      });
      expect(await sendScanFromReader(big)).toBe("consent");
      expect(accountHasScan("big")).toBe(false);
      expect(peekNotices().map((n) => n.text)).toEqual([
        "Your library stays on this device until a parent approves your account.",
      ]);
      resetLibraryHold();
    });

    it("says the store is down, not the connection, when the server has no room for scans at all", async () => {
      vi.mocked(uploadScan).mockResolvedValue("unavailable");
      await sendScanFromReader(big);
      expect(peekNotices().map((n) => n.text)).toEqual(["Scan storage isn't available right now — try again later."]);
    });

    it("has every outcome sentence and hold hint in every locale", async () => {
      const strings = [
        SENDING_COPY,
        sendOutcomeCopy("unavailable")!,
        sendOutcomeCopy("consent", "age_unknown")!,
        sendOutcomeCopy("consent", "parental_consent_required")!,
        sendHoldHint("age_unknown"),
        sendHoldHint("parental_consent_required"),
      ];
      for (const loc of ["es", "fr", "de", "it", "ru", "zh", "ja", "ko"]) {
        const dict = (await import(`../../i18n-dict/${loc}.ts`)).default as Record<string, string>;
        for (const s of strings) {
          expect(dict[s], `${loc}: ${s}`).toBeTruthy();
          expect(dict[s], `${loc} must not ship English`).not.toBe(s);
        }
      }
    });

    it("says nothing for a file that is not on the device beyond that it is gone", async () => {
      await sendScanFromReader(scan("gone", 40 * MB));
      expect(vi.mocked(uploadScan)).not.toHaveBeenCalled();
      expect(peekNotices().map((n) => n.text)).toEqual(["That scan is no longer on this device."]);
    });
  });
});
