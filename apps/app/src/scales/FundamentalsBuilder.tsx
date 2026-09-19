import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { fetchStudentModel } from "../api/student.ts";
import { useA4 } from "../state/useA4.ts";
import { useHistory } from "../state/useHistory.ts";
import { instrumentSpec, useInstrument } from "../state/useInstrument.ts";
import { useFoundation } from "../practice/useFoundation.ts";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { useTf } from "../i18n.ts";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import { Select } from "../ui/Select.tsx";
import {
  FAMILY_OPTIONS,
  INTERVAL_OPTIONS,
  SHIFT_OPTIONS,
  baseTypeLabel,
  defaultPedal,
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
  settleDirection,
  sheetMeasures,
  sheetSummary,
  sheetToTimeline,
  sheetXml,
  type FundamentalsSheet,
  type SheetExercise,
} from "./sheet.ts";
import { ROOTS, playableStartOctaves, instrumentById, rootByName } from "./scales.ts";
import type { ScaleDirection } from "./scales.ts";
import { hasDirection, type DoubleStopInterval, type ExerciseFamily, type ShiftPattern } from "./exercises.ts";

// OSMD is heavy — lazy, sharing the chunk every other notation surface pulls.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);

const MIN_BPM = 40;
const MAX_BPM = 208;

/** How many search hits are rendered at once. The corpus is ~500 per instrument and
 *  nobody scrolls past the first screen; the count line says what was left off. */
const MAX_HITS = 40;

/** The offered start octave nearest `want`, since not every register fits every
 *  instrument. `ExerciseComposer` clamps the same way when the dials move. */
function nearestOctave(options: readonly number[], want: number): number {
  if (options.length === 0) return want;
  return options.reduce((best, o) => (Math.abs(o - want) < Math.abs(best - want) ? o : best));
}

/**
 * The exercise the "Build your own" dials describe the moment they open.
 *
 * Shared with `ExerciseComposer`'s own initial state, on purpose: the composer only
 * reports itself when a control actually moves (see the note on its effect), so if these
 * two disagreed the preview would show one exercise while the dials read another until
 * something was touched.
 */
function composerDefaults(instrumentId: string): SheetExercise {
  const rootName = instrumentSpec(instrumentId).defaultRoot;
  const octaves = 1;
  const fits = playableStartOctaves(rootByName(rootName), octaves, instrumentById(instrumentId));
  return {
    family: "scales",
    rootName,
    typeId: defaultTypeFor("scales"),
    octaves,
    startOctave: nearestOctave(fits, 4),
    direction: "up",
  };
}

/**
 * Generate a fundamentals SHEET and save it to the library.
 *
 * THE SHAPE OF THIS SCREEN, and the reasoning it is built on.
 *
 * 1. IT OPENS ON THE SEARCH (Ken, 2026-08-17: "it straight up goes to the find an
 *    exercise search bar kind of place"). Fundamentals is a thing you come here to LOOK
 *    UP, so the box you type into is the first thing on screen rather than a disclosure
 *    you have to notice and open. It still never opens as a *form*: an empty search box
 *    is the emptiest possible first screen, so while nothing has been typed a strip of
 *    at most three suggestion pills (see `recommend.ts`, which reads the foundation
 *    ladder, the routines and the student model) sits above the corpus itself, so there
 *    is always something to tap — but only a strip: the corpus, not the suggestions,
 *    is the screen.
 *
 * 2. FIND AND SHEET ARE TWO STEPS, not one long page. Picking swaps the list for the
 *    sheet it made — preview, tempo, shaping, Save — so the save button is never forty
 *    search hits below the row you tapped, and "← Find another" comes back to the same
 *    query you left. (`step`.)
 *
 * 3. WHAT AND HOW ARE DIFFERENT QUESTIONS, and this is the split the screen turns on.
 *    *What* to play — root, type, octaves, register — is a lookup: there is a finite,
 *    named corpus of them (`catalogue.ts`) and you find yours by typing "g maj 3".
 *    *How* to play it — rhythm, note order, bowing, repeats (`shaping.ts`) — is not a
 *    lookup at all; it is a shaping laid over whatever you found. Splitting them that
 *    way is what stops the two halves from being the same form twice: search does not
 *    duplicate the dials, and the dials do not have to re-enumerate the corpus.
 *
 * 4. "BUILD YOUR OWN" IS THE ESCAPE HATCH, not the main road — and it is phrased as one:
 *    it sits under the results as *"Can't find what you're looking for?"*, which is the
 *    only moment anyone wants it. The catalogue enumerates what a teacher assigns; the
 *    full dials reach what it deliberately left out (a Locrian arpeggio, a five-octave
 *    run). It marks itself when the search comes back empty.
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

  // WHICH STEP you are on: the search, or the sheet a pick made. Opens on the search —
  // see point 1 in this file's header.
  const [step, setStep] = useState<"find" | "sheet">("find");
  // Whether this sheet came from the dials rather than the list. The dials then stay on
  // screen above the preview, because in that case they ARE the choice.
  const [built, setBuilt] = useState(false);

  // The query you left behind, held here rather than inside the list so that coming back
  // from a sheet lands on the same hits instead of an empty box.
  const [text, setText] = useState("");
  const [group, setGroup] = useState<CatalogueGroup | null>(null);

  // What is on the sheet right now. Nothing until something is picked: the first screen
  // is the search, so there is no selection to seed and no form to default.
  const [picked, setPicked] = useState<string | null>(null);
  const [exercise, setExercise] = useState<SheetExercise | null>(null);
  const [bpm, setBpm] = useState(80);
  // Null = "whatever this sheet is called by default"; typing pins a name.
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  // HOW to play it. Deliberately NOT reset when the exercise changes: having settled
  // on "slurred in fours, in triplets", you try it on the next scale too.
  const [shaping, setShaping] = useState<ExerciseShaping>({});

  // The exercise is the WHAT; the shaping rides on top of it. Keeping them apart in
  // state (and merging only here) is what lets a search hit stay a pure catalogue
  // entry while still being shapeable.
  // Every way onto the sheet — a search hit, a recommendation, the dials — passes
  // through here, so this is where a direction the drill ignores is settled before
  // it can reach the id (see settleDirection).
  const shaped = useMemo<SheetExercise | null>(
    () => (exercise ? { ...settleDirection(exercise), shaping } : null),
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
    setBuilt(false);
    setStep("sheet");
  };

  const applyEntry = (entry: CatalogueEntry) => {
    setPicked(`cat:${entry.id}`);
    setExercise(entry.exercise);
    setBpm(entry.bpm);
    setCustomTitle(null);
    setBuilt(false);
    setStep("sheet");
  };

  // "Can't find what you're looking for?" — the dials, seeded with exactly what they
  // themselves open on (`composerDefaults`) so the preview is right from the first frame
  // rather than blank until a control is touched.
  const buildYourOwn = () => {
    setPicked("custom");
    setExercise(composerDefaults(instrumentId));
    setBpm(80);
    setCustomTitle(null);
    setBuilt(true);
    setStep("sheet");
  };

  // The preview copy omits the tempo mark, so dragging the slider does not re-engrave
  // on every frame; the SAVED document carries it (see sheetXml's `withTempo`). The
  // NAME is left out for the same reason and then some: the reader draws with
  // `drawTitle: false`, so the engraving is identical whatever it says, but the name
  // is in the XML — so every character typed into the Name field used to re-parse and
  // re-engrave the whole sheet for pixel-identical output. `sheet` keeps the real
  // title for saving and for Listen.
  const xml = useMemo(
    () => (shaped ? sheetXml({ title: "", bpm, instrumentId, exercise: shaped }, false) : ""),
    [shaped, bpm, instrumentId],
  );
  const timeline = useMemo(() => (sheet ? sheetToTimeline(sheet) : null), [sheet]);
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);

  const [shapeOpen, setShapeOpen] = useState(false);
  const howSummary = shapingSummary(shaping);

  // --- STEP 1: find it ------------------------------------------------------------
  if (step === "find") {
    return (
      <div className="panel">
        <FindExercise
          instrumentId={instrumentId}
          recos={recos}
          picked={picked}
          text={text}
          onText={setText}
          group={group}
          onGroup={setGroup}
          onPickReco={applyReco}
          onPickEntry={applyEntry}
          onBuildYourOwn={buildYourOwn}
        />
      </div>
    );
  }

  // --- STEP 2: the sheet it made --------------------------------------------------
  return (
    <div className="panel">
      {/* Back to the list, with the query intact. The screen's own bar steps out to the
          library, so this one has to say what it goes back TO, not just "Back". Wrapped in
          a block because both `.text-btn` and `.advanced-toggle` are inline-flex — left
          bare, the "How to play it" pill sits beside it on the same line. */}
      <div>
        <button
          type="button"
          className="text-btn"
          style={{ padding: 0 }}
          onClick={() => setStep("find")}
        >
          ← Find another exercise
        </button>
      </div>

      {/* Built by hand: the dials sit above the preview, since they are the choice. */}
      {built && (
        <>
          <p className="hint" style={{ marginTop: 6, marginBottom: 8 }}>
            Your own exercise — turn the dials and the sheet below follows.
          </p>
          <ExerciseComposer
            instrumentId={instrumentId}
            strings={strings}
            onChange={(ex) => {
              setPicked("custom");
              setExercise(ex);
              setCustomTitle(null);
            }}
          />
        </>
      )}

      {/* --- HOW: shape what you found ------------------------------------------- */}
      <button
        type="button"
        className={`advanced-toggle ${shapeOpen ? "open" : ""}`}
        aria-expanded={shapeOpen}
        style={{ marginTop: 10 }}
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
 * Look an exercise up by name — the WHAT half, and the screen you land on.
 *
 * The corpus is built on first render and memoised per instrument (`catalogueFor`), and
 * a cellist never pays for the violin one. That cost moved from "someone opened the
 * browser" to "someone opened Fundamentals" when the search became the landing screen;
 * it is ~500 arithmetic-only entries, no notation, so it is a frame at most.
 *
 * While the box is empty the list is not: a strip of suggestion pills sits under the
 * filters (an empty search box is a terrible first screen, and a beginner who does not
 * know what a Dorian mode is still has something to tap), then the corpus in its own
 * musically-sensible order. The pills are deliberately one line each — they are a nudge
 * toward the list, not a hero card in front of it, and the corpus stays on the first
 * screen. So nothing here requires you to know the name of the thing you want.
 *
 * The screen wears the library search's shapes on purpose — full-width box, chip
 * filters, a quiet card list (`.fnd-*` in styles.css) — because it IS that screen's
 * sibling: both are "type a name, tap the row", one over the world's scores and one
 * over the exercise corpus.
 */
function FindExercise({
  instrumentId,
  recos,
  picked,
  text,
  onText,
  group,
  onGroup,
  onPickReco,
  onPickEntry,
  onBuildYourOwn,
}: {
  instrumentId: string;
  recos: Recommendation[];
  /** The current selection, so returning from a sheet shows which row made it. */
  picked: string | null;
  text: string;
  onText: (t: string) => void;
  group: CatalogueGroup | null;
  onGroup: (g: CatalogueGroup | null) => void;
  onPickReco: (reco: Recommendation) => void;
  onPickEntry: (entry: CatalogueEntry) => void;
  onBuildYourOwn: () => void;
}) {
  const tf = useTf();
  const entries = useMemo(() => catalogueFor(instrumentId), [instrumentId]);
  const hits = useMemo(() => searchCatalogue(entries, { text, group }), [entries, text, group]);
  const pickedId = picked?.startsWith("cat:") ? picked.slice(4) : null;
  // Nothing asked for yet — only then are the suggestions worth a line above the corpus.
  const browsing = text.trim() === "" && group == null;

  return (
    <>
      {/* The panel's title row carries the count, like the library search's does — so
          the list below needs no counter line of its own. */}
      <div className="row">
        <strong>Find an exercise</strong>
        <span className="hint" style={{ margin: 0 }}>
          {/* Through tf(): a count assembled in a template is one text node no
              dictionary key equals, so the tally read English in every locale. */}
          {hits.length === 0 ? "No matches" : hits.length === 1 ? "1 exercise" : tf("{n} exercises", { n: hits.length })}
        </span>
      </div>
      <div className="library-search">
        <input
          type="search"
          value={text}
          aria-label="Find an exercise"
          placeholder="g harmonic minor 2 oct"
          onChange={(e) => onText(e.target.value)}
        />
      </div>

      {/* The headings as filter chips, directly over the list they scope. */}
      <div className="fnd-groups">
        <button
          type="button"
          className={`chip ${group == null ? "chip-active" : ""}`}
          onClick={() => onGroup(null)}
        >
          All
        </button>
        {CATALOGUE_GROUPS.map((g) => (
          <button
            key={g}
            type="button"
            className={`chip ${group === g ? "chip-active" : ""}`}
            onClick={() => onGroup(group === g ? null : g)}
          >
            {g}
          </button>
        ))}
      </div>

      {/* One pill per suggestion: the kind-word says why, the rest says what. The
          long reason (`reco.why`) survives as the tooltip — the strip must stay one
          quiet line, not three cards in front of the corpus. */}
      {browsing && recos.length > 0 && (
        <div className="fnd-suggested">
          {recos.map((reco) => (
            <button
              key={reco.kind}
              type="button"
              className={`fnd-reco ${picked === reco.kind ? "selected" : ""}`}
              title={reco.why}
              onClick={() => onPickReco(reco)}
            >
              <span className="fnd-reco-kind">{reco.label}</span>
              {reco.detail}
            </button>
          ))}
        </div>
      )}

      {hits.length === 0 ? (
        <p className="hint">Nothing matches — try a key, a quality, or a technique.</p>
      ) : (
        <ul className="fnd-list">
          {hits.slice(0, MAX_HITS).map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className={`fnd-row ${pickedId === entry.id ? "selected" : ""}`}
                onClick={() => onPickEntry(entry)}
              >
                <span className="fnd-row-name">{entry.name}</span>
                {/* The heading tag earns its width only while headings are mixed —
                    with a group chip lit, forty copies of its own name is noise. */}
                {group == null && <span className="fnd-row-group">{entry.group}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {hits.length > MAX_HITS && (
        <p className="hint" style={{ marginTop: 8 }}>
          Showing the first {MAX_HITS} — keep typing to narrow it down.
        </p>
      )}

      {/* The escape hatch, at the one moment anyone wants it: under the results, phrased
          as the question you are asking by then. It marks itself when nothing matched —
          a failed search is exactly when the dials stop being an advanced option. */}
      <button
        type="button"
        className={`fnd-build ${hits.length === 0 ? "selected" : ""}`}
        onClick={onBuildYourOwn}
      >
        <strong>Can't find what you're looking for?</strong>
        <span className="hint">
          Build your own — any root, type, register, direction and pattern.
        </span>
      </button>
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
            style={{ fontSize: "0.75rem", marginLeft: "auto" }}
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
  // Open on the player's own instrument's key and register, so a cellist composing a
  // sheet starts from cello-register C, not violin A. The same defaults the caller seeds
  // the preview with — see `composerDefaults`.
  const initial = useMemo(() => composerDefaults(instrumentId), [instrumentId]);
  const [family, setFamily] = useState<ExerciseFamily>(initial.family);
  const [rootName, setRootName] = useState(initial.rootName);
  const [typeId, setTypeId] = useState(initial.typeId);
  const [octaves, setOctaves] = useState(initial.octaves);
  const [startOctave, setStartOctave] = useState(initial.startOctave);
  const [direction, setDirection] = useState<ScaleDirection>(initial.direction);
  const [interval, setInterval] = useState<DoubleStopInterval>("thirds");
  const [shiftPattern, setShiftPattern] = useState<ShiftPattern>("shiftReturn");
  const [pedalMidi, setPedalMidi] = useState<number | null>(null);

  const root = rootByName(rootName);
  const instrument = instrumentById(instrumentId);
  // The pedal string, derived exactly as ScalePractice derives it. Null — nothing
  // picked — has to resolve to the string the dropdown is SHOWING: reporting
  // `undefined` let the generator fall back to the scale's TONIC, so for any root
  // that isn't an open string the saved sheet alternated against a stopped note in
  // the same hand position (no crossing at all) while the control read "D (open)".
  const pedal =
    pedalMidi != null && strings.some((s) => s.midi === pedalMidi)
      ? pedalMidi
      : defaultPedal(strings, root);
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
  // THE FIRST RUN IS SKIPPED, which is not a detail: reporting on mount would mean the
  // dials take over the selection merely by being rendered. That mattered when this panel
  // was mounted collapsed behind a disclosure (it silently replaced the seeded
  // recommendation, so the highlighted row and the preview disagreed) and it still
  // matters — the caller seeds the preview with the SAME defaults these dials open on
  // (`composerDefaults`), so there is nothing for a mount report to add, and a clamp of
  // `startOctave` below still reports because that is a real change.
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
      pedalMidi: family === "stringCrossing" ? pedal : undefined,
    });
  }, [family, rootName, typeId, octaves, startOctave, direction, interval, shiftPattern, pedal]);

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
              value={String(pedal)}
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
        {/* Not offered for a drill that is up-and-back by nature (the pulse, shift &
            return): the control would change nothing but the sheet's id. */}
        {hasDirection(family, shiftPattern) && (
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
        )}
      </div>
    </>
  );
}
