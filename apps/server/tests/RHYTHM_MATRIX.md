# Rhythm-grading matrix — synthetic takes, both engines

Piece: 24 notes / 2 rests, 24 beats of 4/4 at 96 bpm (beat = 625 ms). Timing credit: 100 within ±50 ms, 0 at ±250 ms, linear between — the same curve on both sides.

`expect abs` = the rhythm score the take DESERVES against the click (the client's definition); `expect rel` = against the best single tempo through the take (the server's). Each engine is marked on its own definition: ✓ within 8, ~ within 20, ✗ beyond. `timed` = notes that got a timing at all; `med err` = median |engine − truth| over those, ms.

Client per-cue onset delay removed before matching (ms; + = the cue fires after the note starts). The phone's `CUE_DELAY_MS` was measured on Ken's on-click bundles; the synthetic figure is measured the same way on the `ontime` take here and used for every client number below — synthetic notes change pitch in one sample and attack in 20 ms, so the pitch cue in particular sits elsewhere:

| cue | phone | synthetic | samples |
|---|---|---|---|
| attack | -70 | -70 | 3 |
| pitch | +45 | -24 | 17 |
| reattack | -25 | -66 | 4 |

| take | what | tempo | expect abs | expect rel | CLIENT rhythm | timed | med err | trend | SERVER rhythm | fit bpm | timed | med err |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `ontime` | control — exactly on the click | ×1.00 (96) | 100.0 | 100.0 | **100** ✓ | 24/24 | 6 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 12 |
| `fast_5` | whole take 5% fast, uniform | ×1.05 (101) | 28.2 | 100.0 | **28** ✓ | 24/24 | 6 | rushing ✓ | **100.0** ✓ | 101 | 24/24 | 12 |
| `fast_10` | 10% fast, uniform | ×1.10 (106) | 16.6 | 100.0 | **63** ✗ | 15/24 | 285 | dragging ✗ | **100.0** ✓ | 106 | 24/24 | 11 |
| `fast_20` | 20% fast, uniform | ×1.20 (115) | 10.0 | 100.0 | **22.5** ~ | 16/24 | 388 | rushing ✓ | **100.0** ✓ | 115 | 24/24 | 10 |
| `slow_5` | 5% slow, uniform | ×0.95 (91) | 26.0 | 100.0 | **25.8** ✓ | 24/24 | 6 | dragging ✓ | **100.0** ✓ | 91 | 24/24 | 15 |
| `slow_10` | 10% slow, uniform | ×0.90 (86) | 14.2 | 100.0 | **14.7** ✓ | 24/24 | 6 | dragging ✓ | **100.0** ✓ | 87 | 24/24 | 15 |
| `slow_20` | 20% slow, uniform | ×0.80 (77) | 6.4 | 100.0 | **9.4** ✓ | 17/24 | 396 | dragging ✓ | **100.0** ✓ | 77 | 24/24 | 10 |
| `accel` | on tempo at the start, 20% fast by the end | ×1.10 (102) | 38.9 | 73.8 | **69.8** ✗ | 20/24 | 7 | rushing ✓ | **67.0** ✓ | 110 | 19/24 | 78 |
| `rit` | on tempo at the start, 20% slow by the end | ×0.90 (89) | 37.9 | 58.9 | **38.1** ✓ | 24/24 | 7 | dragging ✓ | **76.4** ~ | 94 | 22/24 | 140 |
| `accel_rit` | 15% fast mid-take, back on tempo by the end | ×1.10 (105) | 28.0 | 84.8 | **33** ✓ | 20/24 | 10 | rushing | **84.2** ✓ | 106 | 24/24 | 23 |
| `lag_100` | every note 100 ms late — a player behind the beat, or an uncalibrated route | ×1.00 (96) | 75.0 | 100.0 | **74.8** ✓ | 24/24 | 6 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 32 |
| `jitter_40` | random per-note scatter, σ 40 ms, no drift | ×1.00 (96) | 98.6 | 99.4 | **98.8** ✓ | 24/24 | 6 | steady ✓ | **99.5** ✓ | 96 | 24/24 | 4 |
| `jitter_100` | random per-note scatter, σ 100 ms, no drift | ×1.00 (96) | 81.9 | 81.9 | **82.3** ✓ | 24/24 | 7 | steady ✓ | **83.2** ✓ | 96 | 23/24 | 16 |
| `alt_late` | every other note 120 ms late (uneven) | ×1.00 (95) | 82.5 | 91.2 | **82.9** ✓ | 24/24 | 6 | steady ✓ | **89.4** ✓ | 96 | 24/24 | 19 |
| `swing` | off-beat eighths 80 ms late (swung) | ×1.00 (96) | 97.5 | 98.1 | **97.5** ✓ | 24/24 | 6 | steady ✓ | **96.3** ✓ | 96 | 24/24 | 19 |
| `rush_rests` | entries after a rest 150 ms early | ×1.00 (96) | 95.8 | 96.6 | **95.9** ✓ | 24/24 | 6 | steady ✓ | **96.5** ✓ | 96 | 24/24 | 3 |
| `hold_hiccup` | one note held half a beat too long (bar 4), then in tempo | ×1.00 (93) | 50.0 | 84.3 | **50** ✓ | 24/24 | 7 | dragging | **83.5** ✓ | 93 | 24/24 | 16 |
| `drop_hiccup` | half a beat dropped (bar 4), then in tempo | ×1.00 (99) | 50.0 | 84.3 | **72.7** ✗ | 22/24 | 9 | steady | **84.3** ✓ | 99 | 24/24 | 8 |
| `late_half` | second half of the take 150 ms late | ×1.00 (95) | 75.0 | 98.4 | **74.6** ✓ | 24/24 | 6 | dragging | **95.6** ✓ | 94 | 24/24 | 27 |
| `rush_recover` | first five notes pull ahead 40→200 ms, then back on the click | ×1.00 (96) | 92.5 | 92.6 | **92.3** ✓ | 24/24 | 6 | steady | **92.8** ✓ | 96 | 24/24 | 7 |
| `ontime_detached` | control, 60 ms of silence before every note (détaché) | ×1.00 (96) | 100.0 | 100.0 | **100** ✓ | 24/24 | 11 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 11 |
| `ontime_pp` | control at pp (peak 0.075) | ×1.00 (96) | 100.0 | 100.0 | **100** ✓ | 24/24 | 6 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 12 |
| `ontime_noisy` | control + room noise at 20 dB SNR | ×1.00 (96) | 100.0 | 100.0 | **97.3** ✓ | 23/24 | 6 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 7 |
| `ontime_vibrato` | control with 5.5 Hz / 35¢ vibrato on every note | ×1.00 (96) | 100.0 | 100.0 | **100** ✓ | 24/24 | 6 | steady ✓ | **100.0** ✓ | 96 | 24/24 | 12 |
| `fast_10_detached` | 10% fast, détaché | ×1.10 (106) | 16.6 | 100.0 | **61.1** ✗ | 15/24 | 263 | dragging ✗ | **100.0** ✓ | 106 | 24/24 | 7 |
| `accel_vibrato` | accel. to 20% fast, with vibrato | ×1.10 (102) | 38.9 | 73.8 | **69.8** ✗ | 20/24 | 7 | rushing ✓ | **71.4** ✓ | 110 | 21/24 | 81 |
