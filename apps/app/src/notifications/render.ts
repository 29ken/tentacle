/**
 * Turning a stored notification into words and a destination.
 *
 * The server deliberately stores FACTS (kind + actor + ref + meta) and never a
 * sentence, so this is where the inbox gets its language — one place to localize,
 * and one place that decides what tapping a row opens. Pure functions, no React,
 * so both are testable without a DOM.
 *
 * "Localize" has to happen HERE, through tf(), and not in the DOM translator that
 * handles the rest of the app: every headline splices a name or a class into the
 * sentence, and the translator matches a rendered text node by its exact English
 * text, so "Anna K started following you" is never a key it can find. For a long
 * time this file promised to be the one place to localize and then built ten
 * English template literals — the whole inbox stayed English inside an otherwise
 * Japanese or Korean app, while the local practice reminders next door (copy.ts)
 * were translated. The templates below are the dictionary keys (i18nDict.test.ts
 * demands an entry for each in all eight locales); tf() looks the template up and
 * fills the holes, and the result is final text in the right language.
 *
 * The caller passes its own `tf` when it needs to re-render on a locale change —
 * a component hands in useTf() — and the module-level tf() serves everything else.
 */

import type { AppNotification } from "../api/community.ts";
import { tf as tfNow } from "../i18n.ts";

/** The shape of tf()/useTf(): a template looked up in the active locale, then filled. */
export type Tf = (template: string, params: Record<string, string | number>) => string;

/** Where a notification leads. `null` = nothing to open (the row is just news). */
export type NotificationTarget =
  | { kind: "user"; username: string }
  | { kind: "class"; classId: number }
  | { kind: "post"; postId: number }
  | null;

/** The two lines an inbox row shows: who/what, then the detail. */
export interface NotificationText {
  /** The headline — normally "<who> <did what>". */
  title: string;
  /** The supporting line: the comment itself, the assignment title, the class
   *  name. Empty when the headline says it all. */
  detail: string;
}

function actorName(n: AppNotification, tf: Tf): string {
  return n.actor?.display_name || n.actor?.username || tf("Someone", {});
}

function str(meta: AppNotification["meta"], key: string): string {
  const v = meta[key];
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

export function notificationText(n: AppNotification, tf: Tf = tfNow): NotificationText {
  const who = actorName(n, tf);
  switch (n.kind) {
    case "follow":
      return { title: tf("{who} started following you", { who }), detail: "" };
    case "like": {
      const piece = str(n.meta, "piece");
      return { title: tf("{who} liked your post", { who }), detail: piece };
    }
    case "comment":
      return { title: tf("{who} commented", { who }), detail: str(n.meta, "text") };
    case "assignment": {
      const cls = str(n.meta, "class");
      return {
        title: cls ? tf("New homework in {cls}", { cls }) : tf("New homework", {}),
        detail: str(n.meta, "title"),
      };
    }
    case "announcement": {
      const cls = str(n.meta, "class");
      return {
        title: cls ? tf("{who} posted to {cls}", { who, cls }) : tf("{who} posted an announcement", { who }),
        detail: str(n.meta, "text"),
      };
    }
    case "submission": {
      const score = str(n.meta, "score");
      return {
        title: tf("{who} turned in homework", { who }),
        detail: [str(n.meta, "title"), score && tf("scored {score}", { score })]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "join_request": {
      const cls = str(n.meta, "class");
      return { title: tf("{who} wants to join", { who }), detail: cls };
    }
    case "join_approved": {
      const cls = str(n.meta, "class");
      return {
        title: cls ? tf("You've joined {cls}", { cls }) : tf("Your join request was approved", {}),
        detail: "",
      };
    }
    case "report": {
      // The actor is the REPORTED account, not whoever filed it — the teacher needs
      // to reach the former, and the child who reported stays unnamed.
      const target = str(n.meta, "target");
      const what =
        target === "post"
          ? tf("{who}'s post", { who })
          : target === "comment"
            ? tf("{who}'s comment", { who })
            : who;
      return { title: tf("{what} was reported", { what }), detail: str(n.meta, "reason") };
    }
    default:
      // A kind this build doesn't know (newer server). Rendering nothing is what
      // lets the caller drop the row rather than show an empty line.
      return { title: "", detail: "" };
  }
}

/**
 * Parse the server's `ref` into something the app can open.
 *
 * The grammar is deliberately tiny and positional:
 *   ""                              → the actor's profile
 *   "post:<id>"                     → a community post
 *   "class:<id>"                    → a classroom
 *   "class:<id>:assignment:<id>"    → a classroom (opened at its Classwork)
 *   "class:<id>:post:<id>"          → a classroom (opened at its Stream)
 * Anything unrecognised resolves to `null` rather than throwing, so a newer
 * server can add refs without breaking this build.
 */
export function notificationTarget(n: AppNotification): NotificationTarget {
  return parseNotificationRef(n.ref ?? "", n.actor?.username);
}

/** `notificationTarget` for a bare ref — the shape a tapped push banner arrives
 *  in, where there is no row, only the string the server put in the payload. */
export function parseNotificationRef(ref: string, actorUsername?: string): NotificationTarget {
  if (!ref) {
    return actorUsername ? { kind: "user", username: actorUsername } : null;
  }
  const parts = ref.split(":");
  if (parts[0] === "post") {
    const id = Number(parts[1]);
    return Number.isFinite(id) && id > 0 ? { kind: "post", postId: id } : null;
  }
  if (parts[0] === "class") {
    const id = Number(parts[1]);
    // The trailing `:assignment:<id>` / `:post:<id>` is not dropped by accident —
    // the class screen has no per-row deep link yet, so every class ref lands on
    // the class itself. The id stays in the ref so it can be honoured later
    // without a server change.
    return Number.isFinite(id) && id > 0 ? { kind: "class", classId: id } : null;
  }
  return null;
}

/** Whether this build knows how to show the row at all. The inbox filters on it
 *  so an unknown kind from a newer server is skipped, not rendered blank. */
export function isRenderable(n: AppNotification): boolean {
  return notificationText(n).title !== "";
}
