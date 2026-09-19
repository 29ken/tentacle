/**
 * The recordings panel — a popover under the reader's top bar for recording a performance
 * against the open sheet, importing an existing audio file, and playing takes back. This is
 * the ForScore / Newzik "audio hangs off a piece" flow: every take is stored against the
 * PDF's content hash (see recordings.ts), so it comes back the next time you open the score.
 *
 * DECOUPLED FROM `chrome`. Unlike the settings popover, this stays mounted whenever it is
 * open even after the top bar auto-hides, for one reason: unmounting it would tear down the
 * recorder hook and silently discard a take in progress. So the panel owns its own visibility
 * and dismissal (its ✕, disabled mid-record), and the caller keeps it mounted while open.
 *
 * ONE shared <audio>. A take plays through a single hidden element rather than one element
 * per row, so starting a second take stops the first for free and only one object URL is ever
 * held — a long recording isn't pinned in memory once you move off it.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { recordingUrl, useRecordings, type Recording } from "./recordings.ts";
import { CloseIcon, PauseIcon, PlayIcon, RecordIcon, StopIcon, TrashIcon } from "../ui/icons.tsx";
import { usePerformanceRecorder, type RecordedTake } from "./usePerformanceRecorder.ts";
import { appLocale, useTf } from "../i18n.ts";
import { libraryDialogCopy } from "./dialogCopy.ts";

function fmtClock(t: number): string {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtWhen(ms: number): string {
  if (!ms) return "";
  try {
    const d = new Date(ms);
    const day = d.toLocaleDateString(appLocale(), { month: "short", day: "numeric" });
    const time = d.toLocaleTimeString(appLocale(), { hour: "numeric", minute: "2-digit" });
    return `${day} · ${time}`;
  } catch {
    return "";
  }
}

/** Read an imported file's duration off a throwaway <audio>, so its scrubber can seek before
 *  the file has played. Resolves 0 rather than rejecting when the container has no metadata. */
function measureDuration(file: Blob): Promise<number> {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(file);
      const a = document.createElement("audio");
      a.preload = "metadata";
      a.onloadedmetadata = () => {
        const d = a.duration;
        URL.revokeObjectURL(url);
        resolve(isFinite(d) && d > 0 ? d : 0);
      };
      a.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(0);
      };
      a.src = url;
    } catch {
      resolve(0);
    }
  });
}

export function RecordingsPanel({
  scoreId,
  page,
  onJumpToPage,
  onClose,
}: {
  scoreId: string;
  /** The reader page currently on screen — tagged onto a new take. */
  page: number;
  /** Jump the reader to a take's remembered page. */
  onJumpToPage: (page: number) => void;
  onClose: () => void;
}) {
  const tf = useTf();
  // The panel's own ✕ is disabled mid-record, but the reader's ✕, Escape, a re-tap of 🎙 and a
  // route pop all unmount it anyway — and the take exists nowhere else. Save what the recorder
  // salvages on the way down; the store and IndexedDB outlive this screen.
  const recorder = usePerformanceRecorder({ onCaptured: (take) => void saveTake(take) });
  const openStore = useRecordings((s) => s.open);
  const addTake = useRecordings((s) => s.add);
  const renameTake = useRecordings((s) => s.rename);
  const removeTake = useRecordings((s) => s.remove);
  const storeScoreId = useRecordings((s) => s.scoreId);
  const takes = useRecordings((s) => s.list);

  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeUrl, setActiveUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const wantPlayRef = useRef(false);

  const recording = recorder.status === "recording";
  // The store is a singleton across the app; only render this score's takes (there is a one-render
  // window on mount before `open` runs where it could still hold the previous score's list).
  const ready = storeScoreId === scoreId;
  const list = ready ? takes : [];

  useEffect(() => {
    openStore(scoreId);
  }, [scoreId, openStore]);

  // Playback wiring on the single shared element.
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => setCurrent(a.currentTime);
    const onMeta = () => {
      if (isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      setCurrent(0);
    };
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("loadedmetadata", onMeta);
    a.addEventListener("durationchange", onMeta);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", onEnded);
    return () => {
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("loadedmetadata", onMeta);
      a.removeEventListener("durationchange", onMeta);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", onEnded);
    };
  }, []);

  // Start playback once the freshly selected src is on the element.
  useEffect(() => {
    if (activeUrl && wantPlayRef.current) {
      wantPlayRef.current = false;
      void audioRef.current?.play();
    }
  }, [activeUrl]);

  // Release the object URL on unmount so a take isn't pinned after the panel closes.
  useEffect(
    () => () => {
      if (activeUrlRef.current) URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
    },
    [],
  );

  async function toggleTake(rec: Recording) {
    const a = audioRef.current;
    if (activeId === rec.id && a) {
      if (a.paused) void a.play();
      else a.pause();
      return;
    }
    setNote(null);
    const url = await recordingUrl(rec.id);
    if (!url) {
      setNote("That recording’s audio is missing — it may not have finished saving.");
      return;
    }
    if (activeUrlRef.current) URL.revokeObjectURL(activeUrlRef.current);
    activeUrlRef.current = url;
    wantPlayRef.current = true;
    setActiveId(rec.id);
    setActiveUrl(url);
    setCurrent(0);
    setDuration(rec.durationS || 0);
  }

  function seek(t: number) {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = t;
    setCurrent(t);
  }

  /** File one take against this score. Shared with the recorder's unmount rescue, which runs
   *  after this component is gone — so it must touch the store, never state. */
  async function saveTake(take: RecordedTake) {
    const n = list.filter((r) => !r.imported).length + 1;
    await addTake(take.blob, {
      title: `Take ${n}`,
      durationS: take.durationS,
      mime: take.mime,
      page,
      imported: false,
    });
  }

  async function onRecordPress() {
    if (recording) {
      setBusy(true);
      const take = await recorder.stop();
      if (take) await saveTake(take);
      setBusy(false);
      return;
    }
    // Stop any playback first: on iOS the mic and an playing element fight over the audio session.
    audioRef.current?.pause();
    setNote(null);
    await recorder.start();
  }

  async function onImportPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = ""; // let the same file be picked again later
    if (!file) return;
    setBusy(true);
    setNote(null);
    const durationS = await measureDuration(file);
    const title = file.name.replace(/\.[^.]+$/, "") || "Imported audio";
    await addTake(file, {
      title,
      durationS,
      mime: file.type || "audio/mpeg",
      page: 0,
      imported: true,
    });
    setBusy(false);
  }

  function commitRename(id: string) {
    renameTake(id, renameDraft);
    setRenamingId(null);
    setRenameDraft("");
  }

  async function onDelete(rec: Recording) {
    // Through the table, like every other native confirmation in the library: the OS
    // draws this dialog from the string it is handed, so the live translator never
    // sees it — and this is the only copy of the take.
    const ok =
      typeof window.confirm === "function"
        ? window.confirm(libraryDialogCopy(appLocale()).deleteRecording(rec.title))
        : true;
    if (!ok) return;
    if (activeId === rec.id) {
      audioRef.current?.pause();
      if (activeUrlRef.current) URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
      setActiveId(null);
      setActiveUrl(null);
    }
    await removeTake(rec.id);
  }

  return (
    <div style={panelStyle} onClick={(e) => e.stopPropagation()}>
      <audio ref={audioRef} src={activeUrl ?? undefined} preload="metadata" />

      <div style={headerStyle}>
        <span style={{ fontSize: "0.9375rem", fontWeight: 600 }}>Recordings</span>
        <span style={{ flex: 1 }} />
        <button
          aria-label="Close recordings"
          title={recording ? "Stop recording first" : "Close"}
          disabled={recording}
          onClick={onClose}
          style={{ ...iconBtnStyle, opacity: recording ? 0.4 : 1 }}
        >
          <CloseIcon size={20} />
        </button>
      </div>

      {/* Capture row: record from the mic, or bring in a file. */}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button
          onClick={() => void onRecordPress()}
          disabled={busy && !recording}
          style={recording ? recStopStyle : recStartStyle}
        >
          {recording ? (
            <>
              <StopIcon size={18} style={{ color: "#e5484d" }} />
              Stop {fmtClock(recorder.elapsedS)}
            </>
          ) : (
            <>
              <RecordIcon size={18} />
              {busy ? "Saving…" : "Record"}
            </>
          )}
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          disabled={recording || busy}
          style={{ ...ghostBtnStyle, opacity: recording || busy ? 0.5 : 1 }}
        >
          Import
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => void onImportPick(e)}
        />
      </div>

      {recorder.error && <p style={errStyle}>{recorder.error}</p>}
      {note && <p style={errStyle}>{note}</p>}

      {/* Take list. */}
      <div style={listStyle}>
        {list.length === 0 ? (
          <p style={emptyStyle}>
            No recordings yet. Record your performance or import an audio file — it stays with this
            sheet.
          </p>
        ) : (
          list.map((rec) => {
            const isActive = activeId === rec.id;
            const dur = (isActive ? duration : 0) || rec.durationS || 0;
            return (
              <div key={rec.id} style={rowStyle}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <button
                    aria-label={isActive && playing ? "Pause" : "Play"}
                    onClick={() => void toggleTake(rec)}
                    style={playBtnStyle}
                  >
                    {isActive && playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
                  </button>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    {renamingId === rec.id ? (
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => commitRename(rec.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename(rec.id);
                          if (e.key === "Escape") {
                            setRenamingId(null);
                            setRenameDraft("");
                          }
                        }}
                        style={renameInputStyle}
                        aria-label="Recording title"
                      />
                    ) : (
                      <button
                        style={titleBtnStyle}
                        title="Rename"
                        onClick={() => {
                          setRenamingId(rec.id);
                          setRenameDraft(rec.title);
                        }}
                      >
                        {rec.title}
                      </button>
                    )}
                    <div style={metaRowStyle}>
                      <span>{fmtClock(rec.durationS)}</span>
                      {fmtWhen(rec.createdAt) && <span>· {fmtWhen(rec.createdAt)}</span>}
                      {rec.imported && <span style={tagStyle}>imported</span>}
                      {rec.page > 0 && (
                        <button
                          style={pageTagStyle}
                          title={tf("Go to page {n}", { n: rec.page })}
                          onClick={() => onJumpToPage(rec.page)}
                        >
                          p.{rec.page}
                        </button>
                      )}
                    </div>
                  </div>

                  <button
                    aria-label="Delete recording"
                    title="Delete"
                    onClick={() => void onDelete(rec)}
                    style={iconBtnStyle}
                  >
                    <TrashIcon size={20} />
                  </button>
                </div>

                {isActive && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, Math.floor(dur))}
                      step={1}
                      value={Math.min(current, dur)}
                      onChange={(e) => seek(Number(e.target.value))}
                      aria-label="Seek recording"
                      style={{ flex: 1, accentColor: "var(--accent, #4f8cff)" }}
                    />
                    <span style={{ fontSize: "0.6875rem", opacity: 0.75, minWidth: 66, textAlign: "right" }}>
                      {fmtClock(current)} / {fmtClock(dur)}
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* --- styles: the reader's dark-popover idiom (see settingsPanelStyle in PdfReader) ------- */

const panelStyle: CSSProperties = {
  position: "absolute",
  top: "calc(env(safe-area-inset-top, 0px) + 64px)",
  right: "calc(env(safe-area-inset-right, 0px) + 10px)",
  zIndex: 1003,
  width: "min(340px, calc(100vw - 20px))",
  maxHeight: "min(70vh, 520px)",
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: 14,
  borderRadius: 16,
  background: "rgba(0,0,0,.9)",
  color: "#fff",
  boxShadow: "0 12px 40px rgba(0,0,0,.5)",
};

const headerStyle: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };

const iconBtnStyle: CSSProperties = {
  minWidth: 36,
  height: 36,
  border: "none",
  borderRadius: 10,
  background: "transparent",
  color: "#fff",
  fontSize: 16, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  cursor: "pointer",
};

const recStartStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  flex: 1,
  height: 44,
  border: "none",
  borderRadius: 12,
  background: "#e5484d",
  color: "#fff",
  fontSize: "0.9375rem",
  fontWeight: 600,
  cursor: "pointer",
};

const recStopStyle: CSSProperties = {
  ...recStartStyle,
  background: "#fff",
  color: "#111",
};

const ghostBtnStyle: CSSProperties = {
  height: 44,
  padding: "0 16px",
  border: "1px solid rgba(255,255,255,.25)",
  borderRadius: 12,
  background: "transparent",
  color: "#fff",
  fontSize: "0.875rem",
  cursor: "pointer",
};

const errStyle: CSSProperties = { margin: 0, fontSize: "0.75rem", color: "#ff9ea1" };

const listStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  overflowY: "auto",
  // Room for the safe-area at the bottom of a long list.
  paddingRight: 2,
};

const emptyStyle: CSSProperties = {
  margin: "6px 2px",
  fontSize: "0.8125rem",
  lineHeight: 1.4,
  color: "rgba(255,255,255,.7)",
};

const rowStyle: CSSProperties = {
  padding: "10px 12px",
  borderRadius: 12,
  background: "rgba(255,255,255,.06)",
};

const playBtnStyle: CSSProperties = {
  width: 38,
  height: 38,
  flex: "0 0 auto",
  borderRadius: "50%",
  border: "none",
  cursor: "pointer",
  background: "var(--accent, #4f8cff)",
  color: "#fff",
  display: "grid",
  placeItems: "center",
};

const titleBtnStyle: CSSProperties = {
  display: "block",
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  border: "none",
  background: "transparent",
  color: "#fff",
  fontSize: "0.875rem",
  textAlign: "left",
  padding: 0,
  cursor: "text",
};

const renameInputStyle: CSSProperties = {
  width: "100%",
  border: "1px solid rgba(255,255,255,.35)",
  borderRadius: 8,
  background: "rgba(0,0,0,.4)",
  color: "#fff",
  fontSize: 16, // px on purpose: 16px keeps iOS from zooming the page on focus (a control, not a label)
  padding: "3px 6px",
};

const metaRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 6,
  marginTop: 3,
  fontSize: "0.6875rem",
  color: "rgba(255,255,255,.6)",
};

const tagStyle: CSSProperties = {
  padding: "1px 6px",
  borderRadius: 999,
  background: "rgba(255,255,255,.14)",
  fontSize: "0.625rem",
  textTransform: "uppercase",
  letterSpacing: 0.4,
};

const pageTagStyle: CSSProperties = {
  padding: "1px 7px",
  borderRadius: 999,
  border: "1px solid rgba(255,255,255,.3)",
  background: "transparent",
  color: "rgba(255,255,255,.85)",
  fontSize: "0.6875rem",
  cursor: "pointer",
};
