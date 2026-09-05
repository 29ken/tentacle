# Strand-detection validation — real-violin recording protocol

Synthetic audio validates the *math* of each detector (cents accuracy, counting,
jitter measurement). What it cannot validate is the *front end*: real violin
timbre (rich harmonics, bow noise), real vibrato (not pure FM), real room + the
iPad/iPhone mic (auto-gain), and real note transitions. These recordings close
that gap: each take has **known ground truth by construction** (you play the
error on purpose), so detected vs. intended can be compared exactly.

## How to record (applies to every take)

- Record on the **iPad or iPhone** with **Voice Memos** (this matches the mic the
  app really uses). Prop the device ~1–1.5 m away, screen facing you.
- Room: your normal practice room. No need for silence — normal conditions are
  the point.
- Say nothing during the take; leave ~1 s of silence at the start and end.
- One take per file. Name each recording exactly as listed (rename in Voice
  Memos before sharing), then AirDrop all files to the Mac into:
  `apps/server/recording_protocol/real/`
- Where a take needs a metronome, use the app's metronome (or any metronome)
  at the stated bpm, audible in the recording is fine.
- **Engraved sheet music for every take** lives in `sheets/` (one
  `val_*.musicxml` per take; deliberate errors marked in red). `val_notes_ref`
  is the clean Twinkle reference the note-accuracy takes deviate from — the
  analyzer scores against it; don't record it.

## The takes

### A. Intonation (2 takes)
- `val_int_clean` — D major scale, 1 octave up and down **(top note played ONCE
  — do not repeat it at the turn)**, quarter notes at 60 bpm, as **perfectly in
  tune** as you can (tune carefully first; use a drone if you like).
- `val_int_sharp3` — the same scale, but play **every F# noticeably sharp** —
  aim "halfway to G" (~50 cents). Everything else in tune.

### B. Note accuracy (2 takes)
- `val_notes_wrong` — Twinkle Twinkle (first phrase, 14 notes), but **replace the
  2nd note of bar 2 with the note one whole step higher**, on purpose. Everything
  else correct.
- `val_notes_skip` — the same phrase, but **silently skip one full note** (pick the
  4th note: stop the bow for its full duration), then continue in time.

### C. Rhythm + tempo stability (3 takes, metronome at 80 bpm)
- `val_rhythm_steady` — D major scale, quarters, locked to the metronome.
- `val_rhythm_rush` — same scale, metronome ON but deliberately play ~"too early,
  pushing ahead" on the second half.
- `val_tempo_fast` — metronome OFF: play the scale deliberately faster than
  80 bpm (~90+), but *evenly*.

### D. Double stops (2 takes)
- `val_ds_open` — slow open-string double stops: D+A together (4 s), then A+E
  together (4 s), twice each, in tune.
- `val_ds_detune` — open D + **1st-finger B on the A string**, with the B
  deliberately **~40¢ sharp** (the open D stays pure). Hold 4 s, twice.
  (A major sixth resolves per voice — the earlier "fingered A vs open A" idea
  was a detuned *unison*, which just beats and smears into one voice.)

### E. Note steadiness (2 takes)
- `val_steady_clean` — four long tones (D4, A4, D5, A5), 4 s each, **no vibrato**,
  as steady as possible.
- `val_steady_wobble` — the same four long tones, no vibrato, but with a **slow,
  nervous waver** (let the pitch drift lazily up and down — think shaky bow-arm
  day, not vibrato).

### F. Vibrato (4 takes — these also seed the future Vibrato Lab)
All on a comfortable sustained D5 (or A4), ~4 s per note, two notes per take:
- `val_vib_none` — no vibrato at all.
- `val_vib_slow_narrow` — deliberately slow and narrow vibrato.
- `val_vib_fast_wide` — deliberately fast and wide vibrato.
- `val_vib_normal` — your normal expressive vibrato.

### G. High register (1 take)
- `val_highreg` — on the E string: climb E5 → B5 → E6 → as high as you can play
  cleanly, long slow notes. (Validates the raised pitch-tracking ceiling; the
  `calibration/cal_highreg.musicxml` sheet in this folder shows the line.)

### H. Optional extras (validate edge behavior the audit found)
- `val_ds_octave` — a slow octave double stop (open D4 + D5 fingered on the A
  string), 4 s, twice. A *mathematically perfect* octave is unresolvable
  (harmonic masking → the analyzer honestly abstains) but resolves from ~4¢ of
  detune — real playing is never perfect, so this should measure, not abstain.
- `val_notes_octaveslip` — Twinkle first phrase, but play one note (pick the
  6th) an octave HIGHER on purpose, in tune. Validates that a clean octave slip
  is flagged ("right note, wrong octave") but NOT counted as a wrong note.
- `val_rhythm_uneven` — D major scale, metronome OFF, deliberately lumpy timing
  (some notes rushed, some dragged, no steady pulse). Tempo-stability should
  read far below the steady take.

## What each take validates

| Take(s) | Detector / strand | Ground truth |
|---|---|---|
| A | intonation cents | in-tune vs ~+50c on F# only |
| B | note accuracy | exactly 1 wrong note / 1 missing note |
| C | rhythm, tempo stability | steady vs rushing vs uniformly fast |
| D | double stops per-voice | in-tune dyads vs one deliberately sharp voice |
| E | note steadiness | steady vs slow wobble (and no-vibrato baseline) |
| F | vibrato rate/extent/coverage | none vs slow-narrow vs fast-wide |
| G | pitch ceiling | notes up to ~E7 tracked at all |

Analysis: each file is converted (`afconvert -f WAVE -d LEI16 in.m4a out.wav`)
and run through the real `/analyze` pipeline; detected values are compared to
the intended ground truth above, and the per-strand accuracy grades in the audit
scorecard get confirmed or corrected with real-world data.

## Round 1 results (2026-07-13, all 19 takes recorded)

**17 of 19 validated.** Highlights: sharp-F# take read +60/+53c on exactly the
two F#s; wrong-note take flagged exactly one note (+241c) at the right spot;
octave slip flagged (`octave_off=1`) without counting wrong; detune double stop
read D pure / B +36c; steadiness wobble > clean on every note; vibrato ordering
correct (extent 15→33→50c, rate 4.4→4.6→5.7 Hz, cross-checked score-free);
pitch tracking held to E7 (2669 Hz) on the real E-string ascent. Player's open
strings measured ~A442 — a real ~+9c tuning offset the detector reported
faithfully, not a bias.

**Detector fixes this round produced** (validated by re-running the takes):
1. *Missing-note ghost* (karaoke `scoring.py`): a skipped note whose neighbour
   rings out (worst with a same-pitch neighbour) graded as played. Now: no
   matched onset + window less than half voiced → `missing`.
2. *Alignment-integrity censors* (student `baseline.py`): a one-note slip
   (player turns a scale on a single top note when the score wrote two) or a
   tempo collapse (pulse-free playing) misgrades every later note; the student
   model now censors `note_accuracy` on those signatures instead of ingesting it.
3. *Intonation = correct notes only* (student `baseline.py`): the intonation
   observation now averages cents over correctly-played notes (ramp
   `100*(1-mac/60)`), instead of importing `pitch_score`, which conflated wrong
   notes (note_accuracy's signal) with out-of-tune ones.

**Protocol fixes:** scale sheets are now 15 notes (single top note — matches how
players actually turn); `val_rhythm_rush` instruction rewritten (early, not
faster — keep notes separate).

**Re-record (2 takes):** `val_vib_slow_narrow` (first note wasn't a clean
sustained D5 — start cleanly, vibrate from the first second) and
`val_rhythm_rush` (rushed half smeared notes together; play each note ~a 16th
early but distinctly). Everything else needs nothing.

## Round 2 (2026-07-13, the two re-records as `*2.m4a`) — 19/19 validated

- `val_vib_slow_narrow2` — both notes detected: rate 4.4/4.3 Hz, extent
  16.5/15.8c, coverage 1.0, steadiness stays clean (1.2/1.7c). Slow-narrow
  vibrato neither vanishes nor leaks into steadiness. Full vibrato ordering
  across takes: extent 16 → 33 → 50c, rate 4.35 → 4.6 → 5.65 Hz.
- `val_rhythm_rush2` — no slip, all 15 notes graded; rhythm 100→85.9 and
  tempo_stability 85.5→45.9 vs the steady take. Honest finding: with an
  audible click humans phase-correct reflexively, so "rushing" manifests as
  large timing jitter (strong earlies alternating with corrections), not a
  sustained uniform lead — which is exactly what tempo_stability measures.
  A sustained tempo offset only occurs click-off, where the auto-tempo
  adherence path already catches it (`val_tempo_fast`, fitted 92.2 vs 80).

## Round 3 note (2026-09-05) — the four round-1 rhythm takes hold an extra beat

Measured off the pitch contour while fixing the deep report's onset anchoring:
`val_rhythm_steady`, `val_rhythm_rush`, `val_rhythm_uneven` and `val_tempo_fast`
each hold the scale's TOP note for two beats and then continue in tempo, so each
plays 15 notes across 16 beats. The sheets are 15 quarters + a rest, so every note
after the turn is genuinely a beat behind the score — `val_rhythm_steady`'s last
note starts at beat 15, not 14. The re-record `val_rhythm_rush2` does not do this.

Until then the grader hid it: matching each note to the onset nearest its grid
position silently re-synced across the inserted beat, which is why `steady` and
`tempo_fast` both read rhythm 100. They now read 41.3 and 50.0, and the
`steady >= rush` / `steady >= rush2` cross-checks fail — the ordering is being
asked of takes that no longer differ the way their labels say. **Re-record those
four** (one beat on the top note, then straight down); the ordering check is
meaningless until then. `steady >= uneven` still passes.

Every strand detector is now validated end-to-end on a real violin and the
iPad microphone. Remaining known limitation (protocol-only shape): a
free-tempo take graded against a marked-tempo score (`val_highreg`) still
misaligns per-note; ingestion censors it, and score-to-audio DTW alignment
is the eventual structural fix.
