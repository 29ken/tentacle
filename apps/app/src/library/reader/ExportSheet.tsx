import { useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useBackButton } from "../../ui/hardwareBack.ts";
import { useModalDialog } from "../../ui/useFocusTrap.ts";
import { useTf } from "../../i18n.ts";

/**
 * "Export PDF" — the one choice (annotations or not), then the button. A bottom sheet over
 * the reader, not a screen: the file is the sheet as it is arranged, so there is nothing to
 * pick. Trimming what goes into the file is the organizer's job ("Organize pages…"), which is
 * why this sheet deliberately has no page controls of its own.
 *
 * The switch starts ON: this has always been the "marked PDF" export, and confirming without
 * touching anything must land where it always has. It is only offered when the sheet has
 * something drawn on it — on a clean document the two files are identical.
 */
export function ExportSheet({
  pageCount,
  offerMarks,
  onExport,
  onClose,
}: {
  /** Pages in the file — the sheet as arranged. */
  pageCount: number;
  /** Whether any page carries a mark, i.e. whether the switch has anything to switch. */
  offerMarks: boolean;
  /** Run the export. Resolves with a status line, THROWS on failure (the sheet stays up). */
  onExport: (marks: boolean, onProgress: (done: number, total: number) => void) => Promise<string>;
  onClose: () => void;
}) {
  useBackButton(onClose); // Android Back closes the sheet
  const tf = useTf();
  const [withMarks, setWithMarks] = useState(true);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    setBusy({ done: 0, total: pageCount });
    try {
      await onExport(withMarks, (done, total) => setBusy({ done, total }));
      onClose(); // the file has been handed to the share sheet; this one's work is done
    } catch (err) {
      // Stay open on failure: the likeliest next move is to retry.
      setError(err instanceof Error ? `Export failed: ${err.message}` : "Export failed");
    } finally {
      setBusy(null);
    }
  };

  const label = busy ? `Exporting ${busy.done}/${busy.total}…` : `Export ${pageCount} page${pageCount === 1 ? "" : "s"}`;

  // A MODAL OF ITS OWN, not a child of the reader's. This sheet is portalled to the body, so
  // it is a SIBLING of the reader's aria-modal root, not a descendant — and WebKit's modal
  // handling treats everything outside the current modal as absent. With only a role on the
  // panel, VoiceOver could not reach Export or Cancel at all. Stacking a second aria-modal
  // over the first is what the platform expects: the last visible one wins, and the focus
  // trap keeps the keyboard in here too.
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(rootRef, cancelRef);

  return createPortal(
    <div ref={rootRef} style={rootStyle} role="dialog" aria-modal="true" aria-label="Export PDF">
      <div style={scrimStyle} onClick={() => !busy && onClose()} />
      <div style={panelStyle}>
        <div style={headStyle}>
          <span style={titleStyle}>Export PDF</span>
          {/* One phrase: a plural "s" spliced on as its own text node is untranslatable. */}
          <span style={hintStyle}>{pageCount === 1 ? "1 page" : tf("{n} pages", { n: pageCount })}</span>
        </div>
        {offerMarks && (
          <div style={optionRowStyle}>
            <div style={optionTextStyle}>
              <span style={optionLabelStyle}>Include annotations</span>
              <span style={optionHintStyle}>
                {withMarks
                  ? "Your pen, highlighter, stamps and text are burned into the pages."
                  : "Pages only — the clean scan, nothing drawn on it."}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={withMarks}
              aria-label="Include annotations"
              disabled={!!busy}
              style={switchStyle(withMarks)}
              onClick={() => setWithMarks((v) => !v)}
            >
              <span style={switchKnobStyle(withMarks)} />
            </button>
          </div>
        )}
        {error && <p style={errorStyle}>{error}</p>}
        <button style={primaryStyle} disabled={!!busy} onClick={() => void run()}>
          {label}
        </button>
        <button ref={cancelRef} style={cancelStyle} disabled={!!busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
// The organizer's sheet language, so the two bottom sheets a scan can raise look like kin.

const rootStyle: CSSProperties = { position: "fixed", inset: 0, zIndex: 1100 };

const scrimStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  background: "rgba(0,0,0,.45)",
};

const panelStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: "14px 14px calc(14px + env(safe-area-inset-bottom, 0px))",
  borderRadius: "16px 16px 0 0",
  background: "#2c2c2e",
  color: "#fff",
  boxShadow: "0 -8px 30px rgba(0,0,0,.5)",
};

const headStyle: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 12,
};

const titleStyle: CSSProperties = { fontWeight: 600, fontSize: "1rem" };
const hintStyle: CSSProperties = { fontSize: "0.8125rem", color: "rgba(255,255,255,.5)" };

const optionRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "6px 0",
};

const optionTextStyle: CSSProperties = {
  flex: "1 1 auto",
  display: "flex",
  flexDirection: "column",
  gap: 2,
  minWidth: 0,
};

const optionLabelStyle: CSSProperties = { fontSize: "0.9375rem", fontWeight: 600 };
const optionHintStyle: CSSProperties = { fontSize: "0.75rem", color: "rgba(255,255,255,.45)" };

const switchStyle = (on: boolean): CSSProperties => ({
  flex: "0 0 auto",
  position: "relative",
  width: 51,
  height: 31,
  padding: 0,
  borderRadius: 16,
  border: "none",
  background: on ? "#4c9aff" : "rgba(255,255,255,.22)",
  cursor: "pointer",
  transition: "background .18s",
});

const switchKnobStyle = (on: boolean): CSSProperties => ({
  position: "absolute",
  top: 2,
  left: 2,
  width: 27,
  height: 27,
  borderRadius: "50%",
  background: "#fff",
  boxShadow: "0 2px 4px rgba(0,0,0,.35)",
  translate: on ? "20px 0" : "0 0",
  transition: "translate .18s",
});

const primaryStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: 10,
  border: "none",
  background: "#4c9aff",
  color: "#fff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const cancelStyle: CSSProperties = {
  padding: "10px 14px",
  borderRadius: 10,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const errorStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.8125rem",
  color: "#ff9a94",
  textAlign: "center",
};
