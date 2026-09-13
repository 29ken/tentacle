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
 * exactly as they would on paper. Which import holds which part, and how a
 * replaced part is noticed, is classroom/classParts.
 */
import { Suspense, lazy, useEffect, useState } from "react";
import { community } from "../api/community.ts";
import { useImports } from "../state/useImports.ts";
import { releaseReaderDoc } from "../state/useReaderSession.ts";
import { rememberImport, savedImport, type PartAttachment } from "./classParts.ts";
import { RecordTurnIn, type TurnedIn } from "./RecordTurnIn.tsx";
import { useHeardPractice } from "./useHeardPractice.ts";

// Lazy, exactly as LibraryHome and LibraryDetail load it. A static import here
// defeated both of those: the classroom is reachable from the app shell without
// a lazy boundary anywhere on the way (App -> CommunityView -> ClassroomsView ->
// ClassScreen -> ClassworkTab -> here), so the 7.5k-line reader, the stamp
// palette, the page organizer and the export sheet all landed in the boot entry
// chunk and were parsed, compiled and executed on every cold launch — including
// the sessions that only ever open the tuner.
const PdfReader = lazy(() =>
  import("../library/PdfReader.tsx").then((m) => ({ default: m.PdfReader })),
);

export function PartTurnIn({
  token,
  classId,
  assignmentId,
  attachment,
  submitted,
  onTurnedIn,
}: {
  token: string;
  classId: number;
  assignmentId: number;
  /** The part as the server describes it — its name AND its size, which is what
   *  tells a replaced part from the one already imported. */
  attachment: PartAttachment;
  submitted: boolean;
  onTurnedIn: (result: TurnedIn) => void;
}) {
  const [importId, setImportId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { filename, size_bytes: size } = attachment;

  // Count what they actually PLAY while the part is on screen, against this
  // assignment. Only while the reader is open: the recorder owns the mic when
  // it runs, and two concurrent mic sessions fight on iOS.
  useHeardPractice({ token, classId, assignmentId, active: open });

  // Recover a part imported on an earlier visit, so opening it is instant and
  // any annotations the student made are still on it. A part the teacher has
  // REPLACED since answers null here, so the next open downloads the new bytes
  // instead of re-opening a scan the class has moved on from.
  // A part the student has since deleted from Library answers null too — the
  // id was still remembered, and the reader has no bytes to show for it.
  useEffect(() => {
    setImportId(
      savedImport(assignmentId, { filename, size_bytes: size }, useImports.getState().has),
    );
  }, [assignmentId, filename, size]);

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
      rememberImport(assignmentId, res.savedImport.id, { filename, size_bytes: size });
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
      <Suspense fallback={null}>
        <PdfReader
          importId={importId}
          title={filename.replace(/\.pdf$/i, "")}
          onClose={() => {
            // Free the decode, not just the UI. The reader pins its decoded
            // PdfDoc and every page raster in the session store on open and
            // deliberately leaves them there on unmount, so a student who read
            // four different assignment parts held four full decodes for the
            // life of the process — which on a phone is what gets the web view
            // jetsam-killed and reads to them as "the app crashed".
            releaseReaderDoc(importId);
            setOpen(false);
          }}
        />
      </Suspense>
    );
  }

  return (
    <div style={{ marginTop: 6 }}>
      {error && <p className="form-error">{error}</p>}
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button className="tonal" onClick={openPart} disabled={busy}>
          {busy ? "Opening…" : "Open the part"}
        </button>
        <span className="hint" translate="no" style={{ margin: 0, flex: 1, minWidth: 0 }}>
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
