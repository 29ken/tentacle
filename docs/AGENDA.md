# Agenda — annotation, accompaniment, and reader parity

> **Status: active planning, nothing here is committed to.** Written 2026-07-20 by
> merging two independent analyses that ran separately and did not see each other's
> work. Where they agree, confidence is high. Where they disagree, the disagreement is
> recorded rather than resolved by fiat — see §2, which is the most useful section here.
> Open pedagogy/product decisions are flagged as **[DECISION]** for Ken's batch review,
> not silently settled.

## 1. Provenance — what each analysis actually looked at

| | Lens | Method |
|---|---|---|
| **Survey** (other session) | Tentacle against its own goals | Feature audit of the codebase; found two gaps |
| **Competitive** (this session) | Tentacle against Newzik + forScore | 9 agents, web research, adversarial fact-check, mapped onto a read-only code audit |

Neither lens is complete on its own. The survey asks *"what did we mean to build and
haven't?"*; the competitive lens asks *"why would someone pick the other app?"* They
return different answers for sound reasons, and §2 is about not flattening that.

## 2. Convergence and divergence

### Both analyses, independently — treat as settled

- **Annotation is the top gap.** The survey found no user markup exists anywhere
  (readers are view-only; `scoring/AnnotatedScore` is the *graded* overlay, not user
  marks). The competitive analysis reached the same conclusion from the other side:
  for a violin student, markup **is** how a score is used, and a teacher who cannot mark
  a bowing has no reason to open the app on a stand. Two lenses, one answer, highest
  confidence item in this document.
- **Do not rebuild OMR.** Independently reached. See `docs/future/OMR.md` for why it was
  cut. The competitive research adds a specific, cheaper target: Newzik's own documented
  limitation is that **you cannot fix a recognition error inside the app**, and the most
  recent independent evaluation (Scoring Notes, Dec 2024) already puts their engine in
  the top tier alongside Soundslice. Matching their *recognition rate* is a research
  programme with a data-acquisition problem. Beating them on *correctability* is a
  modest feature. If OMR is ever revived, integrate someone else's engine and build the
  error-correction UI they lack.

### Where they disagree — unresolved, and worth Ken's ruling

The survey concluded there were **only two** real gaps (accompaniment, annotation). The
competitive analysis found a third of comparable severity that the survey did not flag:

- **Organization.** No setlists, folders, tags, favourites, or custom ordering. The only
  grouping primitives are a capped flat Repertoire list, a flat Downloads list, a flat
  Imports list, and auto-derived movements; deleting is the only management operation.

**Why the two disagree, and why both are right.** An internal survey does not flag
organization as a *gap* because Tentacle never set out to be a library manager — nothing
is missing relative to its own plan. The competitive lens flags it immediately because it
is table stakes for anything calling itself a reader, and its absence is the single
biggest reason the app reads as a demo beside forScore's ~15 years of accumulated
organization.

They are also **different kinds of item**, which is the part worth holding onto:

- Organization is **table stakes** — it removes a reason to leave. Ceiling: parity.
- Accompaniment is **differentiating** — neither competitor does any audio analysis at
  all, so graded accompaniment is not a feature either of them can answer.

**[DECISION] Does table-stakes work earn a slot before differentiating work?** The
competitive read says yes for organization specifically, because Track D (§6) is blocked
on the same identity-unification work anyway.

## 3. Blocking gate — the catalogue measurement has NOT been run

The agreed next step for accompaniment was to measure what fraction of library entries
have ≥2 parts, since that bounds the feature's reach. **It cannot be run in this
checkout:**

- `apps/server/_library/library.db` — the FTS5 `scores` table has **0 rows**.
- `apps/server/_library/pdmx/` — **empty**, no corpus files.

So the catalogue is not ingested locally; it lives on the hosted server or must be
re-ingested. **Track B stays scoped-but-unstarted until this is measured.** This is
exactly the failure mode `docs/future/OMR.md` records — accuracy was only ever measured
on a synthetic corpus, never on real input — and the same discipline applies: do not size
accompaniment against a corpus nobody has counted.

**[DECISION] Where does the real catalogue live, and can it be counted without a
redeploy?** Options: query the hosted library API, re-ingest PDMX locally, or measure the
public PDMX dataset directly (valid if the library is PDMX-derived).

## 4. Track A — Annotation *(highest confidence; start here)*

Carried forward from the survey session, which had already done the hard design thinking.
The competitive research did not change the approach; it sharpened the scope.

**The core insight (survey session, verified):** you do not need a PDF to get a fixed
layout — you need a **frozen** one. `omr/ScoreView.tsx` computes
`page-units = containerPx / zoom / 10`, so zoom triggers a full OSMD re-layout and any
pixel-anchored mark drifts on every zoom, rotate and resize. Render once at a canonical
scale, persist the layout map, and make zoom a **viewport transform over a fixed canvas**.
Stable coordinates, stable page turns, no OMR, full musical structure retained.

**Better still for structured marks: anchor semantically** (measure, staff, note index).
The machinery exists — the playback cursor already maps musical position → screen
position, so if the app can put a cursor on a note it can put a down-bow on that note.
Scale-independent by construction, and *machine-readable*: a marked down-bow can later
inform the bowing analysis already in the deep report. **This is the version nobody else
can build, because nobody else has the note-level engine underneath.**

Three layers, matching the three display modes:

| Mark type | Anchor | Notes |
|---|---|---|
| Structured (bowings, fingerings, positions) | musical (measure/staff/note) | scale-independent, machine-readable |
| Freehand ink | measure + relative offset | survives re-layout approximately |
| Marks on IMSLP scans / camera scans | pixel | safe — scans never reflow |

Work items (all `library`):

- **A1** Layout freeze + viewport-transform zoom in `ScoreView`.
- **A2** Semantic anchor model + persistence (content-hash join key already exists in
  `state/useImports.ts`).
- **A3** Violin palette: fingerings 0–4, up/down bow, string indications (sul G/D/A/E),
  position numbers, bow placement (tip/frog/whole).
- **A4** Freehand ink: pen, highlighter, eraser, undo/redo, Apple Pencil + palm rejection.
- **A5** Pixel-anchored marks on scans — connects to the camera scanner already shipped
  in `library/scan/`.
- **A6** Export flattened annotated PDF, so a student can send marked music to a teacher
  *before* sync exists.

**Scope discipline, from the competitive research:** do **not** chase forScore's feel.
It has ~15 years of polish (object-level erase, ruler snapping, pressure/tilt line width,
score-wide layers, Scribble), and even well-funded Newzik is still described as "not as
slick". Assume Tentacle's annotation feels worse for a long time and win on *violin
fitness* instead. Two specifics:

- forScore ships 80 general stamps and sells ~400 more, and third parties sell
  instrument-specific packs — evidence that a general set fits no idiom well. A tight
  violin palette beats thousands of generic symbols for this audience.
- Newzik's whole-stroke eraser is singled out by users as a real irritant for exactly the
  small fingering/bowing edits this audience makes. **Object-level erase matters more
  than presets, ruler, or layers.**
- **Skip layers in v1.** They only earn their cost at D4 (teacher→student marks).

**[DECISION]** canonical render scale · page-break policy (the note timeline already
knows where rests are, so breaking at rests/phrase boundaries can beat a publisher's
choice) · exact stamp set.

## 5. Track B — Accompaniment *(scoped, gated on §3)*

Today you cannot have the app play the piano part while you play the violin line and get
graded: `live/accompaniment.ts` offers `{ metronome, melody }`, and "melody" means your
own line played back as a guide.

**Already built — do not rebuild.** `scoring/score_pipeline.py:132` `list_parts()`
returns every part in score order; `:140` `solo_part_index()` picks the default. The
Listen preview already has a part picker. Multi-part parsing, synth voice player, tempo
control and headphone gating all exist. **The gap is surfacing parts in the library and
routing a non-solo part into a graded run.**

- **B0** *(gate)* Measure ≥2-part fraction — **blocked, see §3**.
- **B1** Per-piece honesty about what is possible: full multi-part MusicXML / single-part
  MusicXML (no accompaniment) / PDF-or-scan (not playable at all). `library`.
- **B2** Route non-solo parts into a graded run. `karaoke`.
- **B3** Part picker surfaced in the library, not just Listen. `library`.
- **B4** Piano reduction first. Orchestral behind an explicit quality caveat.

**Two honest constraints on orchestral** (survey session, and I agree): a synthesized
orchestra sounds notably worse than a synthesized piano reduction, and a full score is
dozens of simultaneous WebAudio voices on an iPad — it needs a voice budget.

**[DECISION] Is orchestral accompaniment a real need or an assumed one?** Precedent says
sanity-check before chasing: "play against a pro" was cut (`docs/future/COMPARE.md`) and
release-fall detection was abandoned because the fault does not occur in real playing. A
student practising a concerto may be well served by a piano reduction — which is what
they will meet in every lesson and most auditions anyway.

**[DECISION]** voice budget · default part selection · accompaniment mix level.

**The deeper payoff, worth stating:** real string intonation is contextual — you tune to
the harmony. The existing drone mode teaches that in miniature; accompaniment is the
real-world version, and could eventually let grading account for harmonic context instead
of a fixed reference. That is a genuine research direction, not a UI feature.

## 6. Track C — Reader table stakes *(from competitive research only)*

Ordered so the blocking item comes first.

- **C1** **Unify the three flat stores** (local PDFs, server MusicXML, repertoire) behind
  one piece identity. Unglamorous; everything below and D4 depend on it. `library`.
- **C2** Setlists / folders / tags / custom ordering — built so an **assignment** is a
  first-class kind of list, not a gig setlist. `library`.
- **C3** Share-sheet / Files import path. Today there is **no route from an emailed PDF
  into the app**, which is how teachers actually distribute music. `library` (+ `infra`
  for any Info.plist declaration).
- **C4** Half-page turns — a signature feature of *both* competitors, and it matters more
  for students than pros: beginners cannot manage a fast turn. `library`.
- **C5** Free pinch zoom in `FullscreenScore` (3 presets today; `usePinchZoom` already
  exists in `ScoreView`). `library`.
- **C6** Search over your own imports — the FTS infrastructure exists, point it at local
  records. `library`.
- **C7** Favourites/starring across library, repertoire, imports. `library`.

## 7. Track D — The loop nobody else has

The strategic argument from the competitive research: every parity feature above can be
bought for $24.99 of forScore. Nothing in this track can be bought anywhere. Neither
competitor has a teacher→student loop, and neither can grade playing — forScore's
"practice tracking" is *screen time* on a 90-day window and cannot distinguish practice
from an iPad left open on a stand.

- **D1** **Take history per piece** — every graded run saved, browsable, report attached.
  Cheapest genuinely differentiating item in this document; mostly plumbing over parts
  that exist. "Your Bach three weeks ago vs today" is a demo neither competitor can
  produce. `karaoke` + `practice`.
- **D2** Teacher dashboard — per-student week: what was practised, how long, how well,
  from real grading. `community` / `student-model`.
- **D3** Assignments as pieces + targets, completion driven by **graded performance**, not
  a checkbox. `community` + `practice`.
- **D4** Teacher→student annotation push — the 1-to-1 form of Newzik's orchestral moat.
  **Depends on A2 + C1.** `library` + `community`.
- **D5** Cloud sync of annotations and library — hardest item here. Newzik's
  conflict-resolution policy is undocumented; that is not an accident. Budget months, not
  weeks, and design conflict resolution explicitly.

**Distribution note:** teachers are the only realistic channel for a student app. Track D
is what makes a teacher *require* Tentacle for their studio.

## 8. In flight

- **Camera page scanner** — `origin/library`, shipped through several rounds
  (perspective recovery, sub-pixel corner refinement, full-screen capture, live
  auto-shoot). Open: Ken's verdict on capture sharpness; the on-screen capture-resolution
  readout has not been reported back yet. Feeds A5.

## 9. Explicitly not doing

Recorded so they are not re-proposed:

- **OMR rebuild.** §2.
- **Orchestra/ensemble infrastructure** (Newzik Ensemble — permissions matrices,
  librarian workflows, org libraries). Built for opera houses, not a 12-year-old and
  their Saturday teacher.
- **Publisher/retailer integrations.** Business development gated on user numbers, not an
  engineering line item.
- **Bluetooth pedals early.** Essential for gigging pros, near-irrelevant for a student
  who has both hands free between exercises.
- **Transposition / clef change.** Useful to a band director; a violinist reads treble.
- **Annotation parity with forScore.** §4.
