/**
 * Which local library import holds the teacher's PDF part for an assignment.
 *
 * The part is imported into the student's own library on first open (see
 * PartTurnIn) so the reader, offline access and the annotation tools all work on
 * it. Re-opening it must reuse that import — a second import would be a second
 * copy with none of their fingerings on it — so the import id is remembered per
 * assignment.
 *
 * Remembering the ASSIGNMENT alone was wrong: a teacher can replace the file on
 * an assignment (the composer's Sheet music field re-uploads over it), and the
 * student who had already opened the old scan went on opening the old scan for
 * ever. The card even printed the new file's name above a button that opened the
 * old bytes, and nothing short of signing out could clear it — so a corrected
 * part reached everyone except the students who had already started work. What
 * is remembered is therefore the part's identity as well: filename and size, the
 * only two things the server tells us about the attachment. A replacement that
 * matches both is the same file by every measure we have.
 *
 * Account-scoped: assignment ids are global, so on a shared device an unscoped
 * map handed the next student the previous one's imported part, annotations and
 * all. The key is listed in accountScope's SCOPED_BASES so sign-out purges it.
 */
import { scopedKey } from "../state/accountScope.ts";

const KEY = "tentacle.classparts.v1";

/** What the server says about an assignment's attached part. */
export interface PartAttachment {
  filename: string;
  size_bytes: number;
}

/** A remembered import, tied to the bytes it was made from. */
export interface PartRecord {
  id: string;
  filename: string;
  size: number;
}

/** What sits in storage for one assignment. Entries written before the app
 *  compared identities are a bare import id — see `matchingImport`. */
type StoredPart = PartRecord | string;

function readAll(): Record<string, StoredPart> {
  try {
    return JSON.parse(localStorage.getItem(scopedKey(KEY)) || "{}") as Record<string, StoredPart>;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, StoredPart>): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(all));
  } catch {
    /* private mode — it re-imports next time, which still works */
  }
}

/**
 * The import to reuse for this attachment, or null when what is remembered
 * cannot be trusted to be the bytes the teacher has now.
 *
 * A legacy entry (a bare id, from before this compared anything) is trusted and
 * adopted by the caller rather than re-downloaded: those students are already
 * reading a part they have annotated, and throwing that away on upgrade would
 * cost more than the rare replacement it would catch. Every replacement from
 * here on is caught.
 */
export function matchingImport(
  entry: StoredPart | undefined,
  attachment: PartAttachment,
): string | null {
  if (entry === undefined) return null;
  if (typeof entry === "string") return entry || null;
  if (entry.filename !== attachment.filename) return null;
  if (entry.size !== attachment.size_bytes) return null;
  return entry.id || null;
}

/**
 * The import for this assignment's CURRENT part, adopting a legacy entry on the
 * way so the next replacement is noticed.
 *
 * `stillHeld` asks the library whether the import is actually there. The part is
 * an ordinary import the student can delete from Library — to free space, most
 * likely — and nothing told this map when they did, so the card went on offering
 * "Open the part" for an id whose bytes were gone: the reader answered "This
 * score isn't saved on this device" and there was no way back to a download
 * short of signing out, because the entry matched the server's file by name and
 * size for as long as the teacher left it alone. A remembered import the library
 * no longer holds is forgotten here, so the next open downloads again.
 */
export function savedImport(
  assignmentId: number,
  attachment: PartAttachment,
  stillHeld: (id: string) => boolean = () => true,
): string | null {
  const all = readAll();
  const entry = all[String(assignmentId)];
  const id = matchingImport(entry, attachment);
  if (id && !stillHeld(id)) {
    delete all[String(assignmentId)];
    writeAll(all);
    return null;
  }
  if (id && typeof entry === "string") rememberImport(assignmentId, id, attachment);
  return id;
}

/** Remember that `importId` holds exactly these bytes for this assignment. */
export function rememberImport(
  assignmentId: number,
  importId: string,
  attachment: PartAttachment,
): void {
  const all = readAll();
  all[String(assignmentId)] = {
    id: importId,
    filename: attachment.filename,
    size: attachment.size_bytes,
  };
  writeAll(all);
}
