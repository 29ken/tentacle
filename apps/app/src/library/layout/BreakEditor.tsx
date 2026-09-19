/**
 * "Turn the page HERE" — the page-break editor, by measure number.
 *
 * WHY A LIST AND A NUMBER BOX, AND NOT A PAGE DESIGNER. The obvious build is a thumbnail grid
 * you drag systems between. It is the wrong tool twice over. First, this app does not own a
 * stable pixel layout to drag things around in: `ScoreView` freezes ONE engraving and zooms it
 * with a transform, and pagination is expressed to the renderer as a set of measure numbers
 * written into the MusicXML (`pageBreaks.injectBreaks`) — a drag would have to be translated
 * back into exactly the number this box asks for directly. Second, the user already knows the
 * number. They are standing at a stand having just failed to turn the page at bar 24; "24" is
 * the thought they have. Typing it is one interaction, and it works one-handed while holding a
 * violin, which no drag gesture does.
 *
 * PROVENANCE IS THE HONEST PART, and it is the reason this screen exists at all rather than the
 * app silently paginating. Three parties want to decide where the page turns — the engraver who
 * printed the edition, our heuristic, and the player — and every one of them is sometimes wrong.
 * Showing each break's ORIGIN lets the user calibrate their trust: "publisher" means we are
 * following the printed edition and the layout is as the engraver intended; "computed" is us
 * admitting we guessed, using how many seconds the bow is free at that bar; "yours" is theirs.
 * An app that showed a flat list of numbers would be claiming an authority it does not have.
 *
 * WHAT IT CANNOT DO, SAID OUT LOUD RATHER THAN FAKED. A break the publisher engraved cannot be
 * removed — the `<print new-page="yes"/>` is in the file and our injection only ever adds — so
 * those rows are disabled with the reason attached (`breakOverrides.removalBlockedReason`).
 * Rendering the button and quietly doing nothing would be far worse: the list would update and
 * the page would still turn in the same place.
 *
 * All the set arithmetic, validation and persistence live in `breakOverrides.ts` where tests can
 * reach them; this file is a form.
 */
import { useState, type CSSProperties } from "react";
import type { BreakOverrides } from "./pageBreaks.ts";
import { CloseIcon } from "../../ui/icons.tsx";
import {
  addBreak,
  baseSource,
  EMPTY_OVERRIDES,
  isEmptyOverrides,
  removalBlockedReason,
  removeBreak,
  resolveWithSources,
  type BreakContext,
  type BreakSource,
} from "./breakOverrides.ts";
import { useTf } from "../../i18n.ts";

export interface BreakEditorProps {
  /** Everything about the score's own layout — see `BreakContext`. */
  context: BreakContext;
  overrides: BreakOverrides;
  /** Persist and re-paginate. The caller owns storage; this component owns nothing. */
  onChange: (overrides: BreakOverrides) => void;
  onClose: () => void;
  /**
   * Editing is disabled because re-paginating would move the music out from under page-anchored
   * ink the user has drawn. The list is still shown (so they can see where the turns are), but
   * every control that changes them is disabled with `lockedReason` explaining why. Read-only,
   * not hidden — the same honesty as the un-removable publisher rows below.
   */
  locked?: boolean;
  lockedReason?: string;
}

/** How each origin is described to a player, and the colour of its chip. */
const SOURCE_TEXT: Record<BreakSource, { label: string; note: string; color: string }> = {
  publisher: {
    label: "Publisher",
    note: "printed in this edition",
    color: "#16a34a",
  },
  computed: {
    label: "Computed",
    note: "our guess, from where the bow is free",
    color: "#d97706",
  },
  yours: { label: "Yours", note: "you set this", color: "#2563eb" },
};

export function BreakEditor({
  context,
  overrides,
  onChange,
  onClose,
  locked = false,
  lockedReason,
}: BreakEditorProps) {
  const tf = useTf();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const entries = resolveWithSources(context, overrides);
  const base = baseSource(context);
  const dirty = !isEmptyOverrides(overrides);
  /**
   * Switching to the computed layout is only offered when the publisher's is what we are
   * following AND it can actually be departed from. It cannot: the same engraving that makes a
   * publisher break un-removable makes "ignore the whole printed layout" un-expressible. So the
   * button is shown disabled with the reason, rather than hidden — a user who wonders whether
   * the app can do this deserves an answer.
   */
  const publisherIsEngraved = base === "publisher";

  const submit = (): void => {
    if (locked) return;
    const measure = Number.parseInt(draft.trim(), 10);
    const r = addBreak(overrides, context, measure);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    setDraft("");
    onChange(r.overrides);
  };

  const drop = (measure: number): void => {
    if (locked) return;
    const r = removeBreak(overrides, context, measure);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    onChange(r.overrides);
  };

  return (
    <div style={panelStyle} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Page turns">
      <div style={headerStyle}>
        <strong style={{ fontSize: "0.9375rem" }}>Page turns</strong>
        <button type="button" aria-label="Close page turns" style={iconBtn} onClick={onClose}>
          <CloseIcon size={20} />
        </button>
      </div>

      <p style={noteStyle}>
        {base === "publisher"
          ? "Following the page turns printed in this edition."
          : "This edition doesn’t say where its pages break, so these are our best guess — chosen where the bow is free longest."}{" "}
        Measures {context.first}–{context.last}.
      </p>

      {locked && (
        <p
          role="note"
          style={{ ...noteStyle, opacity: 1, color: "#fca5a5" }}
        >
          {lockedReason ?? "Page turns are locked because you’ve drawn on this score."}
        </p>
      )}

      {entries.length === 0 ? (
        <p style={noteStyle}>The whole piece fits one page.</p>
      ) : (
        <ul style={listStyle}>
          {entries.map((e) => {
            const text = SOURCE_TEXT[e.source];
            const blocked = removalBlockedReason(e.source);
            return (
              <li key={e.measure} style={rowStyle}>
                <span style={{ fontVariantNumeric: "tabular-nums", minWidth: 88 }}>
                  Page at m.{e.measure}
                </span>
                <span style={{ ...chipStyle, borderColor: text.color, color: text.color }}>
                  {text.label}
                </span>
                <span style={{ ...noteStyle, flex: 1, margin: 0 }}>{text.note}</span>
                <button
                  type="button"
                  aria-label={tf("Remove the page turn at measure {n}", { n: e.measure })}
                  title={locked ? (lockedReason ?? "Locked") : (blocked ?? "Remove this page turn")}
                  style={{ ...iconBtn, opacity: locked || blocked ? 0.35 : 1 }}
                  disabled={locked || blocked !== null}
                  onClick={() => drop(e.measure)}
                >
                  <CloseIcon size={18} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {publisherIsEngraved && (
        <p style={noteStyle}>
          Page turns the publisher printed are part of the file, so they can’t be taken out — but
          you can add your own anywhere.
        </p>
      )}

      <div style={formStyle}>
        <label htmlFor="break-measure" style={{ ...noteStyle, margin: 0 }}>
          Turn the page at measure
        </label>
        <input
          id="break-measure"
          // `inputMode` rather than `type="number"`: the numeric keypad is what is wanted, but a
          // number input's spinner and locale parsing are not, and iOS lets a number field hold
          // text that `valueAsNumber` then reports as NaN.
          inputMode="numeric"
          pattern="[0-9]*"
          value={draft}
          placeholder={String(Math.min(context.last, context.first + 8))}
          aria-label="Measure number"
          disabled={locked}
          style={{ ...inputStyle, opacity: locked ? 0.5 : 1 }}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        <button
          type="button"
          style={primaryBtn}
          onClick={submit}
          disabled={locked || draft.trim() === ""}
        >
          Add
        </button>
      </div>

      {error && (
        <p className="status-bad mono" style={{ ...noteStyle, color: "#fca5a5" }} role="alert">
          {error}
        </p>
      )}

      {/* Two resets, not one, because they are two different claims — "go back to what the
          engraver printed" and "go back to what we worked out" — and only one of them is
          reachable for any given file. Each is enabled exactly when it can do what it says. */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button
          type="button"
          style={secondaryBtn}
          disabled={locked || !publisherIsEngraved || !dirty}
          title={
            publisherIsEngraved
              ? "Drop your edits and follow the printed edition"
              : "This edition doesn’t say where its pages break."
          }
          onClick={() => {
            setError(null);
            onChange(EMPTY_OVERRIDES);
          }}
        >
          Reset to publisher
        </button>
        <button
          type="button"
          style={secondaryBtn}
          disabled={locked || publisherIsEngraved || !dirty}
          title={
            publisherIsEngraved
              ? "This edition’s own page turns are engraved into the file, so they can’t be replaced yet."
              : "Drop your edits and use the computed page turns"
          }
          onClick={() => {
            setError(null);
            onChange(EMPTY_OVERRIDES);
          }}
        >
          Reset to computed
        </button>
      </div>
    </div>
  );
}

const panelStyle: CSSProperties = {
  position: "absolute",
  bottom: "calc(env(safe-area-inset-bottom, 0px) + 80px)",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1003,
  width: "min(460px, 94vw)",
  maxHeight: "60vh",
  overflowY: "auto",
  padding: "12px 14px",
  borderRadius: 14,
  background: "rgba(0,0,0,.88)",
  color: "#fff",
};

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: 6,
};

const noteStyle: CSSProperties = { fontSize: "0.75rem", opacity: 0.75, margin: "6px 0" };

const listStyle: CSSProperties = { listStyle: "none", padding: 0, margin: "8px 0" };

const rowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "4px 0",
  fontSize: "0.8125rem",
  borderTop: "1px solid rgba(255,255,255,.12)",
};

const chipStyle: CSSProperties = {
  fontSize: "0.6875rem",
  padding: "2px 8px",
  borderRadius: 999,
  border: "1px solid",
  flex: "0 0 auto",
};

const formStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap",
  marginTop: 10,
};

const inputStyle: CSSProperties = {
  width: 96,
  height: 44,
  padding: "0 10px",
  borderRadius: 8,
  border: "1px solid rgba(255,255,255,.3)",
  background: "rgba(255,255,255,.08)",
  color: "#fff",
  fontSize: 16, // px on purpose: 16px keeps iOS from zooming the page on focus
};

const iconBtn: CSSProperties = {
  minWidth: 44,
  height: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "transparent",
  color: "#fff",
  fontSize: 16, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  cursor: "pointer",
  flex: "0 0 auto",
};

const primaryBtn: CSSProperties = {
  minWidth: 76,
  height: 44,
  padding: "0 14px",
  borderRadius: 999,
  border: "none",
  background: "#fff",
  color: "#111",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const secondaryBtn: CSSProperties = {
  minHeight: 44,
  padding: "0 14px",
  borderRadius: 999,
  border: "1px solid rgba(255,255,255,.3)",
  background: "transparent",
  color: "#fff",
  fontSize: "0.8125rem",
  cursor: "pointer",
};
