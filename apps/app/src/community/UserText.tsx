/**
 * A span for text the PLAYER stored — a class name, a display name, an
 * assignment title, the file name of a part — as opposed to the app's own copy.
 *
 * The DOM translator (i18n.ts) rewrites any text node whose WHOLE string is a
 * dictionary key, and several hundred of those keys are single ordinary words:
 * "Violin", "Practice", "Fundamentals", "Scales", "Maestro", "Page". So a class
 * a teacher named "Violin" read as "Скрипка" on a Russian-locale student's
 * screen while the teacher's own screen and the join-code sheet still said
 * "Violin" — the two never agreed on what the class was called, and the same
 * mechanism renamed a student called "Maestro" in the gradebook. Nothing stored
 * is harmed; it is the rendering that lies.
 *
 * `translate="no"` is the opt-out i18n.ts's `skip()` honours, and it walks
 * ancestors — so one wrapper covers everything inside it. Library's TileName has
 * carried the attribute since this trap ate the Fundamentals folder every
 * account is seeded with.
 *
 * Use this wrapper where stored text sits INSIDE app copy that must still
 * translate ("Waiting for Mrs Adeyemi to approve you"); where an element holds
 * nothing but the stored string, put `translate="no"` straight on it — the
 * attribute costs no extra node, and an <option> cannot hold a <span>.
 */
import type { ReactNode } from "react";

export function UserText({ children }: { children: ReactNode }) {
  return <span translate="no">{children}</span>;
}
