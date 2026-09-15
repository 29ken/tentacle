import { describe, expect, it } from "vitest";

import {
  isRenderable,
  notificationTarget,
  notificationText,
  parseNotificationRef,
} from "./render.ts";
import type { AppNotification } from "../api/community.ts";

function make(over: Partial<AppNotification>): AppNotification {
  return {
    id: 1,
    kind: "follow",
    actor: { username: "anna", display_name: "Anna K", instrument: "violin", avatar: "" },
    ref: "",
    meta: {},
    created_at: "2026-08-01T10:00:00Z",
    read: false,
    ...over,
  };
}

describe("notificationText", () => {
  it("names the actor by display name, falling back to the handle", () => {
    expect(notificationText(make({})).title).toBe("Anna K started following you");
    expect(
      notificationText(
        make({
          actor: { username: "anna", display_name: "", instrument: "", avatar: "" },
        }),
      ).title,
    ).toBe("anna started following you");
  });

  it("still reads as a sentence when the actor is gone", () => {
    // A deleted account leaves the row behind with no actor; "Someone" is better
    // than a leading blank.
    expect(notificationText(make({ actor: null })).title).toBe("Someone started following you");
  });

  it("puts the comment itself on the detail line", () => {
    const n = make({ kind: "comment", meta: { text: "lovely tone", piece: "Minuet" } });
    expect(notificationText(n)).toEqual({ title: "Anna K commented", detail: "lovely tone" });
  });

  it("leads homework with the class, not the teacher", () => {
    // What matters at a glance is WHICH class has new work — the teacher's name
    // is the one thing the student already knows.
    const n = make({ kind: "assignment", meta: { class: "Strings 101", title: "Minuet in G" } });
    expect(notificationText(n)).toEqual({
      title: "New homework in Strings 101",
      detail: "Minuet in G",
    });
  });

  it("degrades to a bare headline when the class name is missing", () => {
    expect(notificationText(make({ kind: "assignment", meta: {} })).title).toBe("New homework");
  });

  it("joins the piece and the score on a turned-in take", () => {
    const n = make({ kind: "submission", meta: { title: "Minuet in G", score: 88 } });
    expect(notificationText(n).detail).toBe("Minuet in G · scored 88");
  });

  it("names the reported account, never the child who reported it", () => {
    const post = make({ kind: "report", meta: { target: "post", reason: "bullying" } });
    expect(notificationText(post)).toEqual({
      title: "Anna K's post was reported",
      detail: "bullying",
    });
    // A report against the account itself, not one of its posts.
    const who = make({ kind: "report", meta: { target: "user", reason: "harassment" } });
    expect(notificationText(who).title).toBe("Anna K was reported");
  });

  it("looks every headline up as a template, then fills the name in", () => {
    // The row splices an actor or a class into the sentence, so the DOM translator
    // can never match the rendered text; the only way the inbox gets a language is
    // for the TEMPLATE to be what the dictionary is asked for, with the holes
    // filled afterwards. A tf that marks what it was asked for shows exactly that
    // — and would show a spliced English sentence if any row skipped it.
    const seen: string[] = [];
    const tf = (template: string, params: Record<string, string | number>) => {
      seen.push(template);
      return "«" + template.replace(/\{(\w+)\}/g, (_, k) => String(params[k])) + "»";
    };
    expect(notificationText(make({}), tf).title).toBe("«Anna K started following you»");
    expect(notificationText(make({ actor: null }), tf).title).toBe("««Someone» started following you»");
    expect(
      notificationText(make({ kind: "assignment", meta: { class: "Strings 101" } }), tf).title,
    ).toBe("«New homework in Strings 101»");
    expect(notificationText(make({ kind: "submission", meta: { score: 88 } }), tf).detail).toBe(
      "«scored 88»",
    );
    expect(
      notificationText(make({ kind: "report", meta: { target: "post" } }), tf).title,
    ).toBe("««Anna K's post» was reported»");
    expect(seen).toContain("{who} started following you");
    expect(seen).toContain("New homework in {cls}");
    expect(seen).toContain("{what} was reported");
  });

  it("renders nothing for a kind this build doesn't know", () => {
    const n = make({ kind: "some_future_kind" as AppNotification["kind"] });
    expect(notificationText(n).title).toBe("");
    expect(isRenderable(n)).toBe(false);
  });
});

describe("notificationTarget", () => {
  it("sends a follow to the follower's profile", () => {
    expect(notificationTarget(make({}))).toEqual({ kind: "user", username: "anna" });
  });

  it("has nowhere to go when a ref-less row has no actor either", () => {
    expect(notificationTarget(make({ actor: null }))).toBeNull();
  });

  it("reads a post ref", () => {
    expect(notificationTarget(make({ kind: "like", ref: "post:7" }))).toEqual({
      kind: "post",
      postId: 7,
    });
  });

  it("lands every class ref on the class, however deep the ref goes", () => {
    for (const ref of ["class:5", "class:5:assignment:12", "class:5:post:3"]) {
      expect(parseNotificationRef(ref)).toEqual({ kind: "class", classId: 5 });
    }
  });

  it("resolves an unparseable ref to nothing rather than throwing", () => {
    // A newer server can invent refs; an old build must shrug, not crash.
    expect(parseNotificationRef("wormhole:9")).toBeNull();
    expect(parseNotificationRef("post:not-a-number")).toBeNull();
    expect(parseNotificationRef("class:0")).toBeNull();
    expect(parseNotificationRef("post:")).toBeNull();
  });
});
