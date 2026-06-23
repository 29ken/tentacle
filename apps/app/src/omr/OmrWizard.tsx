import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { api, type OmrEngineChoice, type OmrJob } from "../api/client.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { Select } from "../ui/Select.tsx";

// OSMD is heavy (~1 MB); load it only when the user reaches the Review step so it
// stays out of the initial bundle (important for the mobile WebView).
const ScoreView = lazy(() =>
  import("./ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);

/** OMR can take minutes per page on CPU — poll patiently. */
const POLL_MS = 1500;
const MAX_MINUTES = 15;

type Step = 1 | 2 | 3 | 4;
const STEPS: { id: Step; label: string }[] = [
  { id: 1, label: "Upload" },
  { id: 2, label: "Convert" },
  { id: 3, label: "Review" },
  { id: 4, label: "Download" },
];

const ACCEPT = "image/*,.heic,.heif,application/pdf,.pdf";

// "AI — best" is the ensemble: Claude vision reads the page (the high-accuracy
// path, incl. double stops) when the server has an ANTHROPIC_API_KEY, and falls
// back to the local oemer engine when it doesn't — so it's safe with or without a
// key. The pure-local engines stay selectable for offline / no-key servers.
const ENGINE_OPTIONS: { value: OmrEngineChoice; label: string }[] = [
  { value: "ensemble", label: "AI — best accuracy (reads the page)" },
  { value: "vision", label: "AI vision only" },
  { value: "oemer", label: "oemer (local, no key)" },
  { value: "audiveris", label: "Audiveris (needs JVM install)" },
];

// The string family. The AI engine reads whatever clef is on the page (treble for
// violin, alto for viola, bass for cello/double bass); this choice sets the range
// the result is sanity-checked against, so a low cello note isn't wrongly flagged.
const INSTRUMENT_OPTIONS: { value: string; label: string }[] = [
  { value: "violin", label: "Violin" },
  { value: "viola", label: "Viola" },
  { value: "cello", label: "Cello" },
  { value: "bass", label: "Double bass" },
];

function readStepFromUrl(): Step {
  const n = Number(new URLSearchParams(window.location.search).get("step"));
  return n >= 1 && n <= 4 ? (n as Step) : 1;
}

function writeStepToUrl(step: Step) {
  const url = new URL(window.location.href);
  url.searchParams.set("step", String(step));
  window.history.replaceState({}, "", url);
}

/**
 * PDF/image → MusicXML wizard, modeled on the ACE Studio flow:
 *   1 Upload → 2 Convert (local oemer / Audiveris engine) → 3 Review
 *   (rendered notation, flagged bars highlighted) → 4 Download.
 * Steps are URL-driven (?step=N) so the flow is shareable and back/forward works.
 */
export function OmrWizard({ onGoToScore }: { onGoToScore?: () => void } = {}) {
  const [step, setStep] = useState<Step>(() => {
    const s = readStepFromUrl();
    return s === 1 ? 1 : 1; // a deep-link past step 1 has no job yet — start fresh
  });
  const [file, setFile] = useState<File | null>(null);
  const [engine, setEngine] = useState<OmrEngineChoice>("ensemble");
  // Default the OMR instrument to the player's app-wide choice so the server
  // reads the right clef and range-checks against it (viola/cello in alto/bass
  // clef, not violin); the picker below still lets them override per conversion.
  const [instrument, setInstrument] = useState<string>(useInstrument.getState().id);
  const [job, setJob] = useState<OmrJob | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  useEffect(() => () => void (cancelRef.current = true), []);

  const goto = useCallback((s: Step) => {
    setStep(s);
    writeStepToUrl(s);
  }, []);

  const convert = useCallback(
    async (f: File) => {
      setError(null);
      setJob(null);
      setElapsed(0);
      cancelRef.current = false;
      const startedAt = Date.now();
      try {
        const created = await api.createOmrJob(f, instrument, engine);
        setJob(created);
        let current = created;
        const deadline = startedAt + MAX_MINUTES * 60_000;
        while (
          !cancelRef.current &&
          current.status !== "done" &&
          current.status !== "error" &&
          Date.now() < deadline
        ) {
          await new Promise((r) => setTimeout(r, POLL_MS));
          if (cancelRef.current) return;
          current = await api.getOmrJob(created.id);
          setJob(current);
          setElapsed(Math.round((Date.now() - startedAt) / 1000));
        }
        if (current.status === "done") goto(3);
        else if (current.status === "error") setError(current.error ?? "conversion failed");
        else setError(`Still ${current.status} after ${MAX_MINUTES} min — stopped polling.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [engine, instrument, goto],
  );

  const onFile = useCallback(
    (f: File) => {
      setFile(f);
      goto(2);
      void convert(f);
    },
    [convert, goto],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer.files?.[0];
      if (f) onFile(f);
    },
    [onFile],
  );

  const reset = useCallback(() => {
    cancelRef.current = true;
    setFile(null);
    setJob(null);
    setError(null);
    setElapsed(0);
    goto(1);
  }, [goto]);

  const status = job?.status;
  const pct = Math.round((job?.progress ?? 0) * 100);
  const resultUrl = job ? api.resultUrl(job) : null;
  const flagged = job?.flagged_measures ?? [];

  return (
    <div className="panel omr-wizard">
      <div className="row">
        <strong>Sheet music → MusicXML</strong>
        {step > 1 && (
          <button className="text-btn" onClick={reset}>
            Start over
          </button>
        )}
      </div>

      {/* Stepper */}
      <ol className="stepper" aria-label="Conversion steps">
        {STEPS.map((s) => (
          <li
            key={s.id}
            className={`stepper-item ${step === s.id ? "active" : ""} ${step > s.id ? "done" : ""}`}
          >
            <span className="stepper-dot">
              <span>{step > s.id ? "✓" : s.id}</span>
            </span>
            <span className="stepper-label">{s.label}</span>
          </li>
        ))}
      </ol>

      {/* Step 1 — Upload. Primary path: convert externally with ACE Studio's free
          web tool (commercial-grade OMR), then add the MusicXML in Score. The
          in-app pipeline below remains as the offline/beta fallback. */}
      {step === 1 && (
        <>
          <div className="import-card">
            <div className="settings-row-text">
              <span className="settings-row-title">Best results: convert with ACE Studio (free)</span>
              <ol className="import-steps">
                <li>
                  Upload your PDF or photo at{" "}
                  <a
                    href="https://acestudio.ai/pdf-to-musicxml/"
                    target="_blank"
                    rel="noreferrer"
                    className="import-link"
                  >
                    acestudio.ai/pdf-to-musicxml
                  </a>
                </li>
                <li>Download the converted MusicXML file</li>
                <li>Add it in the Score section to play and get graded</li>
              </ol>
            </div>
            {onGoToScore && (
              <button className="primary" onClick={onGoToScore}>
                I have my MusicXML
              </button>
            )}
          </div>

          <div className="import-divider">
            <span>or convert in-app (beta)</span>
          </div>

          <div
            className={`dropzone ${dragging ? "dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => fileRef.current?.click()}
            role="button"
            tabIndex={0}
          >
            <div className="dropzone-title">Drag a score here, or click to choose</div>
            <div className="hint">PDF, PNG, JPG, or HEIC (iPhone photo). Clean, full printed scores work best.</div>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT}
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onFile(f);
                e.target.value = "";
              }}
            />
          </div>
          <label className="engine-select" onClick={(e) => e.stopPropagation()}>
            <span className="hint">Instrument</span>
            <Select
              value={instrument}
              onChange={(v) => setInstrument(v)}
              options={INSTRUMENT_OPTIONS}
            />
          </label>
          <label className="engine-select" onClick={(e) => e.stopPropagation()}>
            <span className="hint">Engine</span>
            <Select
              value={engine}
              onChange={(v) => setEngine(v as OmrEngineChoice)}
              options={ENGINE_OPTIONS}
            />
          </label>
          {error && <p className="status-bad mono">{error}</p>}
        </>
      )}

      {/* Step 2 — Convert */}
      {step === 2 && (
        <div className="convert-step">
          {file && <p className="hint">Converting <strong>{file.name}</strong></p>}
          <div className={`omr-status omr-${status ?? "queued"}`}>
            {status !== "error" && <span className="spinner" />}
            <span>
              {status === "queued" && "Queued — waiting for a worker…"}
              {status === "processing" && `${job?.stage ?? "Processing"}… ${elapsed}s`}
              {!status && "Uploading…"}
              {status === "error" && "Conversion failed"}
            </span>
          </div>
          {status === "processing" && (
            <div className="meter">
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
          <p className="hint">
            {engine === "ensemble" || engine === "vision"
              ? "Reading the page with AI vision for the most accurate transcription (including double stops). The server falls back to a local engine if no AI key is configured."
              : `Reading the page with the ${engine === "audiveris" ? "Audiveris" : "oemer"} engine. The first run downloads the OMR model and can take a few minutes.`}
          </p>
          {error && (
            <>
              <p className="status-bad mono" style={{ whiteSpace: "pre-wrap" }}>{error}</p>
              <button className="primary" onClick={reset}>Try another file</button>
            </>
          )}
        </div>
      )}

      {/* Step 3 — Review */}
      {step === 3 && resultUrl && (
        <div className="review-step">
          <div className={`omr-status ${flagged.length ? "" : "omr-done"}`}>
            <span>
              {flagged.length
                ? `${flagged.length} measure(s) flagged for review — highlighted below.`
                : "No measures flagged — looks clean."}
              {job?.engine ? `  ·  engine: ${job.engine}` : ""}
            </span>
          </div>
          <Suspense fallback={<div className="omr-status"><span className="spinner" /> Loading notation viewer…</div>}>
            <ScoreView musicXmlUrl={resultUrl} flaggedMeasures={flagged} />
          </Suspense>
          {flagged.length > 0 && (
            <p className="hint">
              Flagged measures: {flagged.join(", ")}. The engines were unsure here — check these
              bars against your sheet before relying on the file.
            </p>
          )}
          <div className="row" style={{ justifyContent: "space-between", marginTop: 14 }}>
            <button className="text-btn" onClick={reset}>← Convert another</button>
            <button className="primary" onClick={() => goto(4)}>Continue to download</button>
          </div>
        </div>
      )}

      {/* Step 4 — Download */}
      {step === 4 && resultUrl && (
        <div className="download-step">
          <div className="omr-status omr-done">
            <span>✓ MusicXML ready</span>
          </div>
          <a className="primary download-link" href={resultUrl} target="_blank" rel="noreferrer" download>
            Download MusicXML
          </a>
          <p className="hint">
            Open it in MuseScore, Finale, or Sibelius, or load it into the Score tab to practise
            against it. Imperfect scans? Re-check the flagged bars in your notation editor.
          </p>
          <button className="text-btn" onClick={reset}>← Convert another score</button>
        </div>
      )}
    </div>
  );
}
