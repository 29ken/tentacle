# Scan pipeline eval — real photographs

Runs the REAL scanner pipeline (detectPageQuad → deskew → warp → enhance →
sharpnessScore) on real photos of sheet music, in the WKWebView engine, and
writes side-by-side panels + a score report for human judgement. This is the
middle layer between vitest (proves the arithmetic on synthetic fixtures) and a
device test (proves the experience): it validates the CONSTANTS — illumination
floor, tone gamma, deskew confidence, and the blur gate's `BLURRY_BELOW` —
against reality.

## Run it

```bash
cd apps/app
npx vite --port 5199 --strictPort          # terminal 1
node src/dev/probeScanEval.mjs             # terminal 2 (webkit; or: chromium 5199)
```

Outputs land in `eval/scan/out/` (git-ignored): one `<photo>.panel.png` per
photo — original with the detected quad drawn, plain warp, document finish,
color finish — plus `report.json` with detection, timings, and sharpness scores
for the original and progressively re-blurred variants (radius 1–4 at the
1200px working scale).

## Reading the sharpness table

The probe prints one row per photo: the original's score and the re-blurred
scores. `BLURRY_BELOW` in `src/library/scan/sharpness.ts` must sit in the gap
between every readable original and every unreadable variant — if a new photo
set narrows that gap, move the constant and note it there. The metric and the
threshold are calibrated at the 1200px scale (`PREVIEW_SRC_EDGE`); re-calibrate
if that scale changes.

## Photos (`eval/scan/photos/`, git-ignored)

Real photographs of printed music in situ — on desks, stands, pianos; angled,
shadowed, imperfect. Phone photos dropped in this folder work; so do freely
licensed photos (Wikimedia Commons has plenty — search "sheet music" and prefer
photos of paper in a scene over flatbed scans). Keep them out of git: they are
large and some licenses require attribution we don't want to track in-repo.
The eval needs nothing else — filenames become panel names.
