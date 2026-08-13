import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { fetchStudentModel } from "../api/student.ts";
import { useA4 } from "../state/useA4.ts";
import { useHistory } from "../state/useHistory.ts";
import { instrumentSpec, useInstrument } from "../state/useInstrument.ts";
import { useFoundation } from "../practice/useFoundation.ts";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import { Select } from "../ui/Select.tsx";
import {
  FAMILY_OPTIONS,
  INTERVAL_OPTIONS,
  SHIFT_OPTIONS,
  baseTypeLabel,
  defaultTypeFor,
  typeOptionsFor,
} from "./options.ts";
import { recommendations, weakestDrillableSkill, type Recommendation } from "./recommend.ts";
import { scaleEngravingUnits } from "./scaleEngraving.ts";
import {
  defaultSheetTitle,
  exerciseTitle,
  sheetMeasures,
  sheetSummary,
  sheetToTimeline,
  sheetXml,
  type FundamentalsSheet,
  type SheetExercise,
} from "./sheet.ts";
import { ROOTS, playableStartOctaves, instrumentById, rootByName } from "./scales.ts";
import type { ScaleDirection } from "./scales.ts";
import type { DoubleStopInterval, ExerciseFamily, ShiftPattern } from "./exercises.ts";

// OSMD is heavy — lazy, sharing the chunk every other notation surface pulls.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);

const MIN_BPM = 40;
const MAX_BPM = 208;

/**
 * Generate a fundamentals SHEET and save it to the library.
 *
 * THE RULE THIS SCREEN IS BUILT ON: it opens as a short list of named sheets, not as
 * a form. The generator can build thousands of exercises, and a student who does not
 * already know what they want cannot be helped by being shown that — they pick the
 * default forever. So the first thing on screen is at most four ready-made rows
 * (see `recommend.ts`, which reads the foundation ladder, the routines and the
 * student model), each already a complete sheet, and the ~7 controls that used to be
 * the whole screen sit behind "Build your own".
 *
 * THERE IS NO PLAY LIVE HERE, deliberately. Deciding what to practise and practising
 * it are different acts; performing belongs on the saved sheet, in the reader, where
 * every other piece in the library is performed. Listen stays — hearing the thing is
 * how you decide.
 *
 * The component owns no persistence: `onSave` hands the finished sheet to whoever
 * mounted it (the library's + menu), which is what stores it and opens the reader.
 */
export function FundamentalsBuilder({
  onSave,
  saving = false,
  error = null,
}: {
  /** Store the sheet and open it. The builder does not know how the library works. */
  onSave: (sheet: FundamentalsSheet) => void;
  saving?: boolean;
  error?: string | null;
}) {
  const instrumentId = useInstrument((s) => s.id);
  const strings = useMemo(() => instrumentSpec(instrumentId).strings, [instrumentId]);
  const runs = useHistory((s) => s.runs);
  const ladderActive = useFoundation((s) => s.active);
  const ladderCleared = useFoundation((s) => s.cleared);
  const a4 = useA4((s) => s.a4);

  // The student model's weakest skill, if this player has one measured. Fetched
  // lazily and allowed to fail: signed out, offline, or nothing observed yet simply
  // means one fewer row, never a broken screen or a spinner in front of the list.
  const [weakestSkill, setWeakestSkill] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fetchStudentModel()
      .then((model) => {
        if (live && model) {
          setWeakestSkill(weakestDrillableSkill(Object.values(model.technical.skills)));
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const recos = useMemo(
    () => recommendations({ runs, ladderActive, ladderCleared, strings, weakestSkill }),
    [runs, ladderActive, ladderCleared, strings, weakestSkill],
  );

  // What is on the page right now. Seeded from the first recommendation so the screen
  // is never empty and never opens on a blank form.
  const [picked, setPicked] = useState<string>(() => recos[0]?.kind ?? "custom");
  const [exercises, setExercises] = useState<SheetExercise[]>(() => recos[0]?.exercises ?? []);
  const [bpm, setBpm] = useState(() => recos[0]?.bpm ?? 80);
  // Null = "whatever this sheet is called by default"; typing pins a name.
  const [customTitle, setCustomTitle] = useState<string | null>(null);

  const title = customTitle ?? defaultSheetTitle(exercises, instrumentId);
  const sheet = useMemo<FundamentalsSheet>(
    () => ({ title, bpm, instrumentId, exercises }),
    [title, bpm, instrumentId, exercises],
  );

  const applyReco = (reco: Recommendation) => {
    setPicked(reco.kind);
    setExercises(reco.exercises);
    setBpm(reco.bpm);
    setCustomTitle(null);
  };

  // Notation copy omits nothing — the tempo IS printed, so nudging the slider
  // re-engraves. That is correct here (the mark is part of the saved document) and
  // cheap: a sheet is a handful of bars.
  const xml = useMemo(() => sheetXml(sheet), [sheet]);
  const timeline = useMemo(() => sheetToTimeline(sheet), [sheet]);
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);

  const empty = exercises.length === 0;

  return (
    <div className="panel">
      {/* --- the list ------------------------------------------------------------
          Short names, one compact line of substance under each. A beginner reads
          four rows and taps one; nobody has to know what a Dorian mode is to start. */}
      <div className="row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
        {recos.map((reco) => (
          <button
            key={reco.kind}
            type="button"
            className="tonal"
            // `display: block` on purpose: `.tonal` is a flex button, so without it the
            // name, the exercise and the reason lay out as three COLUMNS and the short
            // labels wrapped mid-word ("Warm-" / "up") — which read as long names.
            style={{
              display: "block",
              textAlign: "left",
              padding: "10px 12px",
              outline: picked === reco.kind ? "2px solid var(--md-primary)" : undefined,
            }}
            onClick={() => applyReco(reco)}
          >
            <strong style={{ display: "block" }}>{reco.label}</strong>
            <span style={{ display: "block" }}>{reco.detail}</span>
            <span className="hint" style={{ display: "block", margin: 0 }}>
              {reco.why}
            </span>
          </button>
        ))}
        <button
          type="button"
          className={`advanced-toggle ${picked === "custom" ? "open" : ""}`}
          aria-expanded={picked === "custom"}
          onClick={() => setPicked(picked === "custom" ? (recos[0]?.kind ?? "custom") : "custom")}
        >
          Build your own
          <ChevronRightIcon />
        </button>
      </div>

      {/* --- the controls, folded away ------------------------------------------ */}
      <div className={`advanced-panel ${picked === "custom" ? "open" : ""}`}>
        <div className="advanced-inner">
          <ExerciseComposer
            instrumentId={instrumentId}
            strings={strings}
            onAdd={(ex) => setExercises((list) => [...list, ex])}
          />
        </div>
      </div>

      {/* What is on the sheet, and the way to take something back off it. Shown for
          every route, not just the custom one: a recommendation is a starting point,
          and dropping the arpeggio out of a warm-up page should not require rebuilding it. */}
      {!empty && (
        <ul className="plain-list" style={{ marginTop: 12 }}>
          {exercises.map((ex, i) => (
            <li key={`${ex.family}-${ex.rootName}-${ex.typeId}-${i}`} className="row" style={{ gap: 8, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                {i + 1}. {exerciseTitle(ex, instrumentId)}
              </span>
              <button
                type="button"
                className="text-btn"
                aria-label={`Remove ${exerciseTitle(ex, instrumentId)}`}
                onClick={() => setExercises((list) => list.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* --- name and tempo ----------------------------------------------------- */}
      <div className="row" style={{ gap: 10, marginTop: 12, alignItems: "center" }}>
        <label className="a-ref" style={{ flex: 1, minWidth: 0 }}>
          Name
          <input
            type="text"
            value={title}
            placeholder={defaultSheetTitle(exercises, instrumentId)}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
        </label>
      </div>
      <div className="scale-tempo" style={{ marginTop: 8 }}>
        <label className="a-ref" style={{ flex: 1 }}>
          Tempo · {bpm} bpm
          <input
            type="range"
            min={MIN_BPM}
            max={MAX_BPM}
            value={bpm}
            onChange={(e) => setBpm(Number(e.target.value))}
          />
        </label>
      </div>

      {/* --- the preview -------------------------------------------------------- */}
      {empty ? (
        <p className="hint">Nothing on this sheet yet — pick one above, or build your own.</p>
      ) : (
        <>
          <p className="hint" style={{ marginTop: 12 }}>
            {sheetSummary(sheet)}
          </p>
          <Suspense fallback={<NotationSkeleton />}>
            <ScoreView
              musicXml={xml}
              flaggedMeasures={[]}
              cursorBeat={listenBeat}
              onSeekBeat={(b) => listenRef.current?.playFrom(b)}
              // Re-engrave on a page sized to THIS sheet's length, so a two-bar drill is
              // big notes on a short page instead of a stave marooned on blank A4.
              engravingUnits={scaleEngravingUnits(sheetMeasures(sheet))}
            />
          </Suspense>
        </>
      )}

      {/* Listen, not Play: hearing it is how you decide. Playing it is what the saved
          sheet is for — see this file's header. */}
      <div className="row" style={{ gap: 8, marginTop: 12, alignItems: "center" }}>
        <ListenButton ref={listenRef} timeline={timeline} a4={a4} disabled={empty} onBeat={setListenBeat} />
        <button
          type="button"
          className="primary"
          style={{ marginLeft: "auto" }}
          disabled={empty || saving}
          onClick={() => onSave(sheet)}
        >
          {saving ? "Saving…" : "Save to library"}
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

/**
 * The full control set — one exercise at a time, added to the sheet.
 *
 * Kept a separate component so the recommendation list above it does not re-render
 * on every dropdown change, and so the "no controls until you ask for them" rule is
 * structural rather than a promise.
 */
function ExerciseComposer({
  instrumentId,
  strings,
  onAdd,
}: {
  instrumentId: string;
  strings: readonly { name: string; midi: number }[];
  onAdd: (ex: SheetExercise) => void;
}) {
  const [family, setFamily] = useState<ExerciseFamily>("scales");
  // Open on the player's own instrument's key, so a cellist composing a sheet starts
  // from cello-register C, not violin A.
  const [rootName, setRootName] = useState(instrumentSpec(instrumentId).defaultRoot);
  const [typeId, setTypeId] = useState(defaultTypeFor("scales"));
  const [octaves, setOctaves] = useState(1);
  const [startOctave, setStartOctave] = useState(4);
  const [direction, setDirection] = useState<ScaleDirection>("up");
  const [interval, setInterval] = useState<DoubleStopInterval>("thirds");
  const [shiftPattern, setShiftPattern] = useState<ShiftPattern>("shiftReturn");
  const [pedalMidi, setPedalMidi] = useState<number | null>(null);

  const root = rootByName(rootName);
  const instrument = instrumentById(instrumentId);
  // Start octaves that keep the exercise on the chosen instrument.
  const octaveOptions = useMemo(
    () => playableStartOctaves(root, octaves, instrument),
    [root, octaves, instrument],
  );
  useEffect(() => {
    if (octaveOptions.length === 0 || octaveOptions.includes(startOctave)) return;
    setStartOctave(
      octaveOptions.reduce((best, o) =>
        Math.abs(o - startOctave) < Math.abs(best - startOctave) ? o : best,
      ),
    );
  }, [octaveOptions, startOctave]);

  // Switching family keeps the current base type where the new family still offers it.
  const changeFamily = (f: ExerciseFamily) => {
    setFamily(f);
    const opts = typeOptionsFor(f);
    setTypeId((cur) => (opts.some((o) => o.value === cur) ? cur : defaultTypeFor(f)));
  };

  return (
    <>
      <div className="scale-controls" style={{ marginTop: 0 }}>
        <label className="a-ref">
          Exercise
          <Select
            value={family}
            onChange={(v) => changeFamily(v as ExerciseFamily)}
            options={FAMILY_OPTIONS}
          />
        </label>
        <label className="a-ref">
          Root
          <Select
            value={rootName}
            onChange={setRootName}
            options={ROOTS.map((r) => ({ value: r.name, label: r.name }))}
          />
        </label>
        <label className="a-ref scale-type">
          {baseTypeLabel(family)}
          <Select value={typeId} onChange={setTypeId} options={typeOptionsFor(family)} />
        </label>
        {family === "doubleStops" && (
          <label className="a-ref">
            Interval
            <Select
              value={interval}
              onChange={(v) => setInterval(v as DoubleStopInterval)}
              options={INTERVAL_OPTIONS}
            />
          </label>
        )}
        {family === "shifting" && (
          <label className="a-ref">
            Pattern
            <Select
              value={shiftPattern}
              onChange={(v) => setShiftPattern(v as ShiftPattern)}
              options={SHIFT_OPTIONS}
            />
          </label>
        )}
        {family === "stringCrossing" && (
          <label className="a-ref">
            Pedal string
            <Select
              value={String(pedalMidi ?? strings[1]?.midi ?? strings[0]?.midi ?? 55)}
              onChange={(v) => setPedalMidi(Number(v))}
              options={strings.map((s) => ({ value: String(s.midi), label: `${s.name} (open)` }))}
            />
          </label>
        )}
        <label className="a-ref">
          Start octave
          <Select
            value={startOctave}
            onChange={(v) => setStartOctave(Number(v))}
            options={octaveOptions.map((o) => ({ value: String(o), label: String(o) }))}
          />
        </label>
        <label className="a-ref">
          Octaves
          <Select
            value={octaves}
            onChange={(v) => setOctaves(Number(v))}
            options={[1, 2, 3, 4].map((o) => ({ value: String(o), label: String(o) }))}
          />
        </label>
        <label className="a-ref">
          Direction
          <Select
            value={direction}
            onChange={(v) => setDirection(v as ScaleDirection)}
            options={[
              { value: "up", label: "Up" },
              { value: "updown", label: "Up & down" },
            ]}
          />
        </label>
      </div>
      <button
        type="button"
        className="tonal"
        style={{ marginTop: 8 }}
        onClick={() =>
          onAdd({
            family,
            rootName,
            typeId,
            octaves,
            startOctave,
            direction,
            interval: family === "doubleStops" ? interval : undefined,
            shiftPattern: family === "shifting" ? shiftPattern : undefined,
            pedalMidi: family === "stringCrossing" ? pedalMidi : undefined,
          })
        }
      >
        ＋ Add to sheet
      </button>
    </>
  );
}
