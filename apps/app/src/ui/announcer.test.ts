import { afterEach, describe, expect, it } from "vitest";
import { _resetAnnouncerForTests, announce, peekAnnouncement } from "./announcer.ts";
import { clearNotices, notify } from "./notices.ts";

afterEach(() => {
  _resetAnnouncerForTests();
  clearNotices();
});

describe("announce", () => {
  it("hands the reader each part as its own node, and a fresh node every time", () => {
    announce("Couldn't import that file.", "Retry");
    const first = peekAnnouncement();
    expect(first.parts).toEqual(["Couldn't import that file.", "Retry"]);
    // Going offline twice is two events: the same words again must still be a
    // change the region sees, which is what the sequence number is for.
    announce("Couldn't import that file.", "Retry");
    expect(peekAnnouncement().parts).toEqual(first.parts);
    expect(peekAnnouncement().seq).toBe(first.seq + 1);
  });

  it("says nothing for nothing", () => {
    announce("", "  ");
    expect(peekAnnouncement().seq).toBe(0);
    announce("Saved", "");
    expect(peekAnnouncement().parts).toEqual(["Saved"]);
  });
});

describe("a notice is spoken", () => {
  it("text and action label, the moment it is raised", () => {
    // The bar mounts with its text already inside — the live-region change a
    // screen reader skips — so the queue itself has to speak, or a failed share-in
    // and its Retry arrive in silence.
    notify({ text: "Couldn't import that file.", action: { label: "Retry", run: () => {} } });
    expect(peekAnnouncement().parts).toEqual(["Couldn't import that file.", "Retry"]);
    notify({ text: "Synced" });
    expect(peekAnnouncement().parts).toEqual(["Synced"]);
  });
});
