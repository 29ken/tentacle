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
import {
  CATALOGUE_GROUPS,
  catalogueFor,
  searchCatalogue,
  type CatalogueEntry,
  type CatalogueGroup,
} from "./catalogue.ts";
import {
  DEFAULT_SHAPING,
  isPlainShaping,
  shapingSummary,
  type ExerciseShaping,
  type SequenceId,
  type ShapedArticulation,
  type Subdivision,
  type SlurGroup,
} from "./shaping.ts";
import { recommendations, weakestDrillableSkill, type Recommendation } from "./recommend.ts";
import { scaleEngravingUnits } from "./scaleEngraving.ts";
import {
  defaultSheetTitle,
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

/** How many search hits are rendered at once. The corpus is ~500 per instrument and
 *  nobody scrolls past the first screen; the count line says what was left off. */
const MAX_HITS = 40;

/**
 * Generate a fundamentals SHEET and save it to the library.
 *
 * THE SHAPE OF THIS SCREEN, and the reasoning it is built on.
 *
 * 1. IT NEVER OPENS AS A FORM. The generator can build thousands of exercises, and a
 *    student who does not already know what they want cannot be helped by being shown
 *    that — they pick the default forever. So the first thing on screen is at most
 *    three ready-made rows (see `recommend.ts`, which reads the foundation ladder, the
 *    routines and the student model), each already a complete sheet. An empty search
 *    box is the emptiest possible first screen, so it sits BELOW them, never above.
 *
 * 2. WHAT AND HOW ARE DIFFERENT QUESTIONS, and this is the split the screen turns on.
 *    *What* to play — root, type, octaves, register — is a lookup: there is a finite,
 *    named corpus of them (`catalogue.ts`) and you find yours by typing "g maj 3".
 *    *How* to play it — rhythm, note order, bowing, repeats (`shaping.ts`) — is not a
 *    lookup at all; it is a shaping laid over whatever you found. Splitting them that
 *    way is what stops the two halves from being the same form twice: search does not
 *    duplicate the dials, and the dials do not have to re-enumerate the corpus.
 *    So the order down the page is: what → how → save.
 *
 * 3. "BUILD YOUR OWN" IS THE ESCAPE HATCH, not the main road. The catalogue enumerates
 *    what a teacher assigns; the full dials reach what it deliberately left out (a
 *    Locrian arpeggio, a five-octave run). It stays folded away.
 *
 * THERE IS NO PLAY LIVE HERE, deliberately. Deciding what to practise and practising it
 * are different acts; performing belongs on the saved sheet, in the reader, where every
 * other piece in the library is performed. Listen stays — hearing the thing is how you
 * decide.
 *
 * ONE SHEET IS ONE EXERCISE, so every route through this screen — a row, a search hit,
 * the dials — produces the same thing: a single exercise, previewed and saved. There is
 * no basket to add to. (The rhythm ladder is still one exercise: one scale, one key,
 * one continuous beat space, played at four rhythms.)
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
  const [exercise, setExercise] = useState<SheetExercise | null>(() => recos[0]?.exercise ?? null);
  const [bpm, setBpm] = useState(() => recos[0]?.bpm ?? 80);
  // Null = "whatever this sheet is called by default"; typing pins a name.
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  // HOW to play it. Deliberately NOT reset when the exercise changes: having settled
  // on "slurred in fours, in triplets", you try it on the next scale too.
  const [shaping, setShaping] = useState<ExerciseShaping>({});

  // The exercise is the WHAT; the shaping rides on top of it. Keeping them apart in
  // state (and merging only here) is what lets a search hit stay a pure catalogue
  // entry while still being shapeable.
  const shaped = useMemo<SheetExercise | null>(
    () => (exercise ? { ...exercise, shaping } : null),
    [exercise, shaping],
  );

  const title = customTitle ?? (shaped ? defaultSheetTitle(shaped, instrumentId) : "Fundamentals");
  const sheet = useMemo<FundamentalsSheet | null>(
    () => (shaped ? { title, bpm, instrumentId, exercise: shaped } : null),
    [title, bpm, instrumentId, shaped],
  );

  const applyReco = (reco: Recommendation) => {
    setPicked(reco.kind);
    setExercise(reco.exercise);
    setBpm(reco.bpm);
    setCustomTitle(null);
  };

  const applyEntry = (entry: CatalogueEntry) => {
    setPicked(`cat:${entry.id}`);
    setExercise(entry.exercise);
    setBpm(entry.bpm);
    setCustomTitle(null);
  };

  // The preview copy omits the tempo mark, so dragging the slider does not re-engrave
  // on every frame; the SAVED document carries it (see sheetXml's `withTempo`).
  const xml = useMemo(() => (sheet ? sheetXml(sheet, false) : ""), [sheet]);
  const timeline = useMemo(() => (sheet ? sheetToTimeline(sheet) : null), [sheet]);
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);

  const [browseOpen, setBrowseOpen] = useState(false);
  const [shapeOpen, setShapeOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const howSummary = shapingSummary(shaping);

  return (
    <div className="panel">
      {/* --- 1. for you ----------------------------------------------------------
          Short names, one compact line of substance under each. A beginner reads
          three rows and taps one; nobody has to know what a Dorian mode is to start. */}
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
      </div>

      {/* --- 2. WHAT: find it in the corpus -------------------------------------- */}
      <button
        type="button"
        className={`advanced-toggle ${browseOpen ? "open" : ""}`}
        aria-expanded={browseOpen}
        style={{ marginTop: 8 }}
        onClick={() => setBrowseOpen((o) => !o)}
      >
        Find an exercise
        <ChevronRightIcon />
      </button>
      <div className={`advanced-panel ${browseOpen ? "open" : ""}`}>
        <div className="advanced-inner">
          {browseOpen && (
            <CatalogueSearch
              instrumentId={instrumentId}
              pickedId={picked.startsWith("cat:") ? picked.slice(4) : null}
              onPick={applyEntry}
            />
          )}
        </div>
      </div>

      {/* --- 3. HOW: shape what you found ---------------------------------------- */}
      <button
        type="button"
        className={`advanced-toggle ${shapeOpen ? "open" : ""}`}
        aria-expanded={shapeOpen}
        onClick={() => setShapeOpen((o) => !o)}
      >
        {howSummary ? `How to play it · ${howSummary}` : "How to play it"}
        <ChevronRightIcon />
      </button>
      <div className={`advanced-panel ${shapeOpen ? "open" : ""}`}>
        <div className="advanced-inner">
          <ShapingControls
            shaping={shaping}
            family={exercise?.family ?? "scales"}
            onChange={setShaping}
          />
        </div>
      </div>

      {/* --- 4. the escape hatch -------------------------------------------------- */}
      <button
        type="button"
        className={`advanced-toggle ${customOpen ? "open" : ""}`}
        aria-expanded={customOpen}
        onClick={() => setCustomOpen((o) => !o)}
      >
        Build your own
        <ChevronRightIcon />
      </button>
      <div className={`advanced-panel ${customOpen ? "open" : ""}`}>
        <div className="advanced-inner">
          <ExerciseComposer
            instrumentId={instrumentId}
            strings={strings}
            onChange={(ex) => {
              setPicked("custom");
              setExercise(ex);
              setCustomTitle(null);
            }}
          />
        </div>
      </div>

      {/* --- name and tempo ----------------------------------------------------- */}
      <div className="row" style={{ gap: 10, marginTop: 12, alignItems: "center" }}>
        <label className="a-ref" style={{ flex: 1, minWidth: 0 }}>
          Name
          <input
            type="text"
            value={title}
            placeholder={shaped ? defaultSheetTitle(shaped, instrumentId) : "Fundamentals"}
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
      {!sheet ? (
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
        <ListenButton
          ref={listenRef}
          timeline={timeline ?? undefined}
          a4={a4}
          disabled={!sheet}
          onBeat={setListenBeat}
        />
        <button
          type="button"
          className="primary"
          style={{ marginLeft: "auto" }}
          disabled={!sheet || saving}
          onClick={() => sheet && onSave(sheet)}
        >
          {saving ? "Saving…" : "Save to library"}
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

/**
 * Look an exercise up by name — the WHAT half.
 *
 * The corpus is built on first open and memoised per instrument (`catalogueFor`), so
 * the cost is paid once, by someone who has actually asked to browse, rather than by
 * everyone who opens the screen to tap a recommendation.
 */
function CatalogueSearch({
  instrumentId,
  pickedId,
  onPick,
}: {
  instrumentId: string;
  pickedId: string | null;
  onPick: (entry: CatalogueEntry) => void;
}) {
  const [text, setText] = useState("");
  const [group, setGroup] = useState<CatalogueGroup | null>(null);
  const entries = useMemo(() => catalogueFor(instrumentId), [instrumentId]);
  const hits = useMemo(() => searchCatalogue(entries, { text, group }), [entries, text, group]);

  return (
    <>
      <label className="a-ref" style={{ display: "block" }}>
        Search
        <input
          type="search"
          value={text}
          placeholder="g harmonic minor 2 oct"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="tonal"
          style={{ fontSize: 12, outline: group == null ? "2px solid var(--md-primary)" : undefined }}
          onClick={() => setGroup(null)}
        >
          All
        </button>
        {CATALOGUE_GROUPS.map((g) => (
          <button
            key={g}
            type="button"
            className="tonal"
            style={{ fontSize: 12, outline: group === g ? "2px solid var(--md-primary)" : undefined }}
            onClick={() => setGroup(group === g ? null : g)}
          >
            {g}
          </button>
        ))}
      </div>

      <p className="hint" style={{ marginTop: 8 }}>
        {hits.length === 0
          ? "Nothing matches — try a key, a quality, or a technique."
          : hits.length > MAX_HITS
            ? `${hits.length} exercises · showing the first ${MAX_HITS}`
            : `${hits.length} exercise${hits.length === 1 ? "" : "s"}`}
      </p>
      <div
        className="row"
        style={{ flexDirection: "column", alignItems: "stretch", gap: 4, marginTop: 4 }}
      >
        {hits.slice(0, MAX_HITS).map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="tonal"
            style={{
              display: "block",
              textAlign: "left",
              padding: "8px 12px",
              outline: pickedId === entry.id ? "2px solid var(--md-primary)" : undefined,
            }}
            onClick={() => onPick(entry)}
          >
            <strong style={{ display: "block" }}>{entry.name}</strong>
            <span className="hint" style={{ display: "block", margin: 0 }}>
              {entry.group}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

const SUBDIVISION_OPTIONS: { value: string; label: string }[] = [
  { value: "1", label: "Quarter notes" },
  { value: "2", label: "Eighths" },
  { value: "3", label: "Triplets" },
  { value: "4", label: "Sixteenths" },
];

const SEQUENCE_OPTIONS: { value: SequenceId; label: string }[] = [
  { value: "straight", label: "Straight up & down" },
  { value: "pairs", label: "Each note twice" },
  { value: "thirds", label: "Broken 3rds (1-3-2-4)" },
  { value: "turns", label: "Turns (1-2-3-1)" },
  { value: "fours", label: "Fours (1-2-3-4)" },
];

const SLUR_OPTIONS: { value: string; label: string }[] = [
  { value: "0", label: "Separate bows" },
  { value: "2", label: "Slur 2" },
  { value: "3", label: "Slur 3" },
  { value: "4", label: "Slur 4" },
  { value: "6", label: "Slur 6" },
  { value: "8", label: "Slur 8" },
];

const ARTICULATION_OPTIONS: { value: ShapedArticulation; label: string }[] = [
  { value: "none", label: "Normal" },
  { value: "staccato", label: "Staccato" },
  { value: "accent", label: "Accented" },
];

/** Note order is a property of a RUN. The derived families are already a pattern over
 *  the scale — broken thirds, shift & return, bariolage — so re-ordering them a second
 *  time would not describe anything a player does, and the control is hidden. */
const SEQUENCEABLE: ReadonlySet<ExerciseFamily> = new Set(["scales", "arpeggios"]);

/**
 * How to play it — the HOW half.
 *
 * Everything here applies to whatever exercise is selected, which is why it is one
 * panel rather than a second copy of the note-picking dials.
 */
function ShapingControls({
  shaping,
  family,
  onChange,
}: {
  shaping: ExerciseShaping;
  family: ExerciseFamily;
  onChange: (s: ExerciseShaping) => void;
}) {
  const s = { ...DEFAULT_SHAPING, ...shaping };
  const set = (patch: Partial<ExerciseShaping>) => onChange({ ...shaping, ...patch });

  return (
    <>
      <div className="scale-controls" style={{ marginTop: 0 }}>
        <label className="a-ref">
          Rhythm
          <Select
            value={String(s.subdivision)}
            onChange={(v) => set({ subdivision: Number(v) as Subdivision })}
            options={SUBDIVISION_OPTIONS}
          />
        </label>
        {SEQUENCEABLE.has(family) && (
          <label className="a-ref scale-type">
            Note order
            <Select
              value={s.sequence}
              onChange={(v) => set({ sequence: v as SequenceId })}
              options={SEQUENCE_OPTIONS}
            />
          </label>
        )}
        <label className="a-ref">
          Bowing
          <Select
            value={String(s.slur)}
            onChange={(v) => set({ slur: Number(v) as SlurGroup })}
            options={SLUR_OPTIONS}
          />
        </label>
        <label className="a-ref">
          Articulation
          <Select
            value={s.articulation}
            onChange={(v) => set({ articulation: v as ShapedArticulation })}
            options={ARTICULATION_OPTIONS}
          />
        </label>
        <label className="a-ref">
          Repeats
          <Select
            value={String(s.repeats)}
            onChange={(v) => set({ repeats: Number(v) })}
            // A ladder IS the repetition, so the count would be a second, conflicting
            // answer to the same question.
            disabled={s.ladder}
            options={[1, 2, 3, 4, 6, 8].map((n) => ({ value: String(n), label: `× ${n}` }))}
          />
        </label>
      </div>

      <div className="row" style={{ gap: 12, marginTop: 8, flexWrap: "wrap" }}>
        <label className="check" title="A bar of rest before it comes round again">
          <input
            type="checkbox"
            checked={s.restBar}
            onChange={(e) => set({ restBar: e.target.checked })}
          />
          Rest bar
        </label>
        <label
          className="check"
          title="Play it once at each rhythm up to the one chosen above"
        >
          <input
            type="checkbox"
            checked={s.ladder}
            onChange={(e) => set({ ladder: e.target.checked })}
          />
          Rhythm ladder
        </label>
        {!isPlainShaping(shaping) && (
          <button
            type="button"
            className="tonal"
            style={{ fontSize: 12, marginLeft: "auto" }}
            onClick={() => onChange({})}
          >
            Reset
          </button>
        )}
      </div>
      {s.ladder && (
        <p className="hint" style={{ marginTop: 6 }}>
          The same run written out at every rhythm up to {" "}
          {SUBDIVISION_OPTIONS.find((o) => o.value === String(s.subdivision))?.label.toLowerCase()}.
        </p>
      )}
    </>
  );
}

/**
 * The full note-picking control set — the escape hatch for a player who wants
 * something the catalogue deliberately does not enumerate.
 *
 * Kept a separate component so the lists above it do not re-render on every dropdown
 * change, and so the "no controls until you ask for them" rule is structural rather
 * than a promise.
 *
 * It reports the exercise as you turn the dials rather than behind an "add" button:
 * one sheet is one exercise, so there is nothing to collect — the preview below simply
 * follows the controls, which is what makes it a preview.
 */
function ExerciseComposer({
  instrumentId,
  strings,
  onChange,
}: {
  instrumentId: string;
  strings: readonly { name: string; midi: number }[];
  onChange: (ex: SheetExercise) => void;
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

  // Report the exercise these controls describe, whenever they change. `onChange` is
  // called from an effect rather than from each handler so no control can be added
  // later and quietly forget to report.
  //
  // THE FIRST RUN IS SKIPPED, which is not a detail. This panel is mounted (collapsed)
  // from the moment the screen opens, so an unconditional effect fires on mount and
  // replaces the seeded recommendation with these dials' defaults — the row above
  // stays highlighted while the preview quietly shows something else. Reporting only
  // on a real change also means opening "Build your own" to look does not silently
  // take over the selection; touching a control does.
  const report = useRef(onChange);
  report.current = onChange;
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    report.current({
      family,
      rootName,
      typeId,
      octaves,
      startOctave,
      direction,
      interval: family === "doubleStops" ? interval : undefined,
      shiftPattern: family === "shifting" ? shiftPattern : undefined,
      pedalMidi: family === "stringCrossing" ? pedalMidi : undefined,
    });
  }, [family, rootName, typeId, octaves, startOctave, direction, interval, shiftPattern, pedalMidi]);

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
    </>
  );
}
