/**
 * The upload lane of the shelf sync.
 *
 * Runs in vitest's Node environment (no localStorage — the stores degrade to in-memory), so
 * the React hook itself is never mounted; `uploadShelf` is a plain async function over the
 * stores and the one API call, so its soft-failure and conflict lanes are exercised directly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/shelf.ts", () => ({
  ShelfConflict: class ShelfConflict extends Error {
    constructor(
      readonly doc: string | null,
      readonly rev: number,
    ) {
      super("the library changed on another device");
      this.name = "ShelfConflict";
    }
  },
  fetchShelf: vi.fn(async () => null),
  pushShelf: vi.fn(async () => true),
}));

vi.mock("../../api/community.ts", () => ({ askAgeGate: vi.fn(async () => false) }));

import { askAgeGate } from "../../api/community.ts";
import { ShelfConflict, pushShelf } from "../../api/shelf.ts";
import { localShelf } from "./shelfLocal.ts";
import { setShelfRev, shelfRev } from "./shelfPieces.ts";
import { answerAgeHold, uploadShelf } from "./shelfSync.ts";

const push = vi.mocked(pushShelf);
const ask = vi.mocked(askAgeGate);

/** This device's shelf, told it last agreed with the server at `rev`. */
const at = (rev: number) => ({ ...localShelf(), rev });

beforeEach(() => {
  push.mockReset();
  setShelfRev(0);
});

describe("uploadShelf", () => {
  it("advances the stored rev when the server takes the document", async () => {
    push.mockResolvedValue(true);
    expect(await uploadShelf(at(12))).toBe(true);
    expect(push).toHaveBeenCalledWith(expect.any(String), 13);
    expect(shelfRev()).toBe(13);
  });

  it("leaves the rev alone when the push fails soft", async () => {
    // `pushShelf` resolves false — it does not throw — for offline, signed out, and any
    // non-409 rejection. Counting those as writes that landed walks the device's rev past
    // the server's, and the strict-rev upsert (WHERE rev < excluded.rev) then accepts every
    // later push with no 409 and no merge: the other device's renames and deletions are
    // overwritten without the merge that exists to preserve them.
    push.mockResolvedValue(false);
    expect(await uploadShelf(at(12))).toBe(false);
    expect(shelfRev()).toBe(0);
  });

  it("does not drift further with every failed push", async () => {
    // The damage is cumulative: a flaky afternoon used to leave the rev tens of revisions
    // ahead of the server, which is what makes the conflict guard permanently unreachable.
    push.mockResolvedValue(false);
    for (let i = 0; i < 15; i++) await uploadShelf(at(shelfRev()));
    expect(shelfRev()).toBe(0);
  });

  it("reports a conflict whose retry also failed as not uploaded", async () => {
    // The merge is on disk either way, but the caller must know the account has not got it
    // so the next change pushes again rather than being deduplicated away.
    push.mockRejectedValueOnce(new ShelfConflict(null, 9)).mockResolvedValue(false);
    expect(await uploadShelf(at(3))).toBe(false);
  });

  it("files the merge at the rev the server holds, and moves past it only on the ack", async () => {
    // A conflict says the account is at rev 9. The union is filed locally AT 9 — what the
    // server is known to hold — and the retry goes out as 10. The stored rev used to be
    // set to 10 before that retry was sent, one unearned revision per unresolved conflict.
    push.mockRejectedValueOnce(new ShelfConflict(null, 9)).mockResolvedValueOnce(false);
    expect(await uploadShelf(at(3))).toBe(false);
    expect(push).toHaveBeenLastCalledWith(expect.any(String), 10);
    expect(shelfRev(), "the retry never landed").toBe(9);

    push.mockReset();
    push.mockRejectedValueOnce(new ShelfConflict(null, 20)).mockResolvedValueOnce(true);
    expect(await uploadShelf(at(shelfRev()))).toBe(true);
    expect(shelfRev(), "the retry landed").toBe(21);
  });
});

describe("answerAgeHold", () => {
  it("pushes the shelf the moment the birth year is granted, and not otherwise", async () => {
    // The push is what clears the age hold (its 2xx reaches noteLibraryPush), so a granted
    // answer must be followed by one now rather than by whatever change comes next.
    ask.mockResolvedValueOnce(false);
    expect(await answerAgeHold()).toBe(false);
    expect(push).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(true);
    push.mockResolvedValue(true);
    expect(await answerAgeHold()).toBe(true);
    expect(push).toHaveBeenCalledTimes(1);
  });
});
