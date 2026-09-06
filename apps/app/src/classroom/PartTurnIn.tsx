/**
 * An assignment whose sheet music is the teacher's own PDF: read it, play it,
 * turn in the take.
 *
 * This is the common case for a school. Most orchestra music is a scan or a
 * publisher part the director hands out, not a catalogue score, and nothing can
 * grade a PDF — there are no notes the scorer can read. So the loop is the one
 * a teacher already knows: the student plays it, the recording goes up, and the
 * teacher's ear is the grade. See RecordTurnIn, which does the recording half.
 *
 * The part is IMPORTED into the student's own library on first open rather than
 * streamed. That buys three things for free: the existing PDF reader (which
 * takes a local import id, not a URL), offline access on a school bus or a bad
 * wifi, and the annotation tools — a student can finger a passage on their part
 * exactly as they would on paper.
 */
import { useEffect, useState } from "react";
import { community } from "../api/community.ts";
import { PdfReader } from "../library/PdfReader.tsx";
import { scopedKey } from "../state/accountScope.ts";
import { RecordTurnIn, type TurnedIn } from "./RecordTurnIn.tsx";
import { useHeardPractice } from "./useHeardPractice.ts";

/** Where a class part's local import id is remembered, so re-opening it doesn't
 *  download and re-import the same bytes every time. Keyed by assignment, and
 *  scoped to the account: assignment ids are global, so on a shared device an
 *  unscoped map handed the next student the previous one's imported part —
 *  annotations and all. (Listed in accountScope's SCOPED_BASES so sign-out
 *  purges it, like every other personal bucket.) */
const KEY = "tentacle.classparts.v1";

function readIds(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(scopedKey(KEY)) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberId(assignmentId: number, importId: string): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify({ ...readIds(), [assignmentId]: importId }));
  } catch {
    /* private mode — it re-imports next time, which still works */
  }
}

export function PartTurnIn({
  token,
  classId,
  assignmentId,
  filename,
  submitted,
  onTurnedIn,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  filename: string;
  submitted: boolean;
  onTurnedIn: (result: TurnedIn) => void;
}) {
  const [importId, setImportId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Count what they actually PLAY while the part is on screen, against this
  // assignment. Only while the reader is open: the recorder owns the mic when
  // it runs, and two concurrent mic sessions fight on iOS.
  useHeardPractice({ token, classId, assignmentId, active: open });

  // Recover a part imported on an earlier visit, so opening it is instant and
  // any annotations the student made are still on it.
  useEffect(() => {
    const known = readIds()[String(assignmentId)];
    if (known) setImportId(known);
  }, [assignmentId]);

  const openPart = async () => {
    if (importId) return setOpen(true);
    setBusy(true);
    setError(null);
    try {
      const blob = await community.assignmentPart(token, classId, assignmentId);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const [{ captureBytes }, { pdfMeta }] = await Promise.all([
        import("../library/importCapture.ts"),
        import("../library/pdfjs.ts"),
      ]);
      const res = await captureBytes(
        bytes,
        filename,
        { title: filename.replace(/\.pdf$/i, ""), source: "file" },
        pdfMeta,
      );
      if (!res.savedImport) throw new Error(res.error || "That part couldn't be opened.");
      rememberId(assignmentId, res.savedImport.id);
      setImportId(res.savedImport.id);
      setOpen(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (open && importId) {
    return (
      <PdfReader
        importId={importId}
        title={filename.replace(/\.pdf$/i, "")}
        onClose={() => setOpen(false)}
      />
    );
  }

  return (
    <div style={{ marginTop: 6 }}>
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button className="tonal" onClick={openPart} disabled={busy}>
          {busy ? "Opening…" : "Open the part"}
        </button>
        <span className="hint" style={{ margin: 0, flex: 1, minWidth: 0 }}>
          {filename}
        </span>
      </div>

      {submitted ? (
        <p className="hint" style={{ margin: "8px 0 0" }}>
          Turned in — waiting for your teacher to mark it.
        </p>
      ) : (
        <>
          <p className="hint" style={{ margin: "8px 0 4px" }}>
            Play it, then turn in the take. Your teacher listens and sets the mark —
            a PDF can&apos;t be graded automatically.
          </p>
          <RecordTurnIn
            token={token}
            classId={classId}
            assignmentId={assignmentId}
            onTurnedIn={onTurnedIn}
          />
        </>
      )}
    </div>
  );
}
