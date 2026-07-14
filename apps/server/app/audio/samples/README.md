# Instrument samples (Listen preview)

Recorded notes used by the Listen preview instead of the oscillator synth.

**Source:** FluidR3_GM soundfont by Frank Wen, as pre-rendered per-note MP3s from
[gleitz/midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts).
**Licence:** MIT — free to use and redistribute, including commercially, with attribution.

## What's here

A **pitch grid**, not every key: one sample every 3 semitones. The client picks the nearest
sample and resamples by playback rate, so each one only ever stretches ±1 semitone — far
too little to sound seasick, and a quarter of the bytes of a full 88-key set.

- `piano/` — C1…C7 (25 files). Goes low deliberately: the left hand is the whole point.
- `violin/` — C3…C7 (17 files). Below G3 a violin has no notes anyway.

Total ~1.1 MB, baked into the server image and served from `/audio/samples/...`.

## Why the API serves these, not a CDN

iOS's WKWebView rejects CloudFront's wildcard CORS — the same thing that forced MusicXML
onto the API path. Served from the API origin, they just work.

## Adding an instrument

Drop `<note>.mp3` files in a new folder (flat names: `C4`, `Eb3` — never `Ds3`), then add the
folder name to `INSTRUMENTS` in `../api.py`. The client discovers the grid from
`/audio/samples`, so nothing else needs to change.
