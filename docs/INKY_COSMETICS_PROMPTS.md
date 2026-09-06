# Inky cosmetics — image-generation prompt sheet

**What this is.** Everything ChatGPT needs to draw the next **109 cosmetics** for the Deep skin's
Hatchery, plus the 8 potion bottles that currently have no art at all.

**It is batched.** 117 items come out of **25 generations**, not 117 — each prompt asks for a *contact
sheet* of six to twelve parts laid out on a grid, and `apps/app/scripts/split-sprite-sheet.py` cuts
the sheet back into individually named, tight-cropped `.webp` sprites in one command. §2 shows why
this costs nothing in quality and actually **improves** the face parts.

Nothing here changes app code. §8 lists the tables to edit once the art exists; §9 flags three things
that break at this scale and should be settled before the art is commissioned.

---

## 1. Why this many

The Hatchery is a shuffled deck: `PULL_COST` is 150 glimmers a draw (five for 700), and today the whole deck is
**39 accessories + 8 potions**. A player who practises daily draws it out in a couple of months and
then the door has nothing left to say. The expansion below takes the deck to **148 accessories**,
split so the two banners stay balanced:

| Slot | Today | New | After | Banner |
|---|---:|---:|---:|---|
| Eyes | 7 | **16** | 23 | Crest |
| Cheeks | 5 | **12** | 17 | Crest |
| Hats | 8 | **28** | 36 | Crest |
| Mouths | 7 | **14** | 21 | Curio |
| Extras | 4 | **25** | 29 | Curio |
| Colourways | 8 | **14** | 22 | Curio |
| **Total priced** | **39** | **109** | **148** | |
| The Crest | 20 | 56 | **76** | |
| The Curio | 19 | 53 | **72** | |
| Potions (art gap) | 8 | 0 | 8 | both |

The banner split is **derived, never listed** (`banners.ts` → `bannerOf`): eyes, cheeks and hats are
Crest, everything else is Curio. Price a part and it is pullable — that is the whole registration
step.

**Rarity is also derived, from price** (`gacha.ts` → `rarityOf`), so the price column in §6 is not
decoration — it decides which shelf a thing sits on:

| Price | Rarity |
|---|---|
| ≤ 20 | common |
| 21–35 | rare |
| 36–50 | epic |
| > 50 | legendary |

---

## 2. Batching — and why it does not cost quality

### The plan

| Set | Items | Sheets | Solo runs |
|---|---:|---:|---:|
| Eyes | 16 (18 cells — two are asymmetric pairs) | 2 | — |
| Mouths | 14 | 2 | — |
| Cheeks | 12 | 1 | — |
| Hats | 28 | 4 | 6 legendaries |
| Extras | 25 | 5 | 2 legendaries |
| Colourways | 14 | 2 | — |
| Potions | 8 | 1 | — |
| **Total** | **117** | **17** | **8** |

**25 generations.** Drop the eight solo runs and it is 18 — see "where I would still go solo" below.

### Resolution: no cell is smaller than the sprite it becomes

This is the whole quality argument, and it is arithmetic rather than opinion. Every cell below is
*larger* than the asset it produces, so batching costs no detail that survives to the app:

| Sheet shape | Canvas | Cell | Final sprite | Headroom |
|---|---|---:|---|---:|
| 3 × 3 (eyes) | 1024² | 341 px | 141 × 151 | 2.4× |
| 4 × 3 (cheeks) | 1536 × 1024 | 384 × 341 | 48–92 px | 4×+ |
| 4 × 2 (mouths) | 1536 × 1024 | 384 × 512 | 240 × 123 | 1.6× |
| 3 × 2 (mouths, hats, extras) | 1536 × 1024 | 512 × 512 | 178–346 px | 1.5–2.1× |
| 5 × 1 rows (eyewear) | 1024 × 1536 | 1024 × 307 | 299 × 122 | 2.5× |

### Where batching is actively *better*

`parts.ts` requires that **the white lens is identical across every eye**: only the painted mark may
change, because all eight land on the same measured anchor. Eight separate generations give eight
subtly different lenses — different rim weight, different oval, different gloss — and the picker
would flicker as you scroll it. One sheet forces one lens by construction. The same holds for the
mouths' white vinyl weight, the cheeks' paint density, and the colourways' pose.

So for the face parts, batching is not a compromise made for credits. It is the right way to draw a
set that has to agree.

### Where I would still go solo

**The six legendary hats and two legendary extras** — Nautilus, Anemone, Maestro Wig, Jelly Crown,
Metronome, Diving Helm, Scanner, Tiny Violin. These are the most individually detailed objects in the
set, and the reveal cinematic shows epic-and-legendary prizes *on Inky at full size* (`LOOK` in
`HatcheryRun.tsx` sets `inky: true` for both tiers) after a 7.5-second build-up. A crown that
simplified because it was sharing a frame with five other hats is most visible exactly there.

Epics stay batched at the roomier 512 px cells. If a particular cell disappoints, promote that one
item to a solo run — §6 has every item's own line, which is exactly the re-run prompt.

### What batching genuinely risks

Honest list, with the recovery for each:

- **A dropped or miscounted object.** The splitter prints `MISS` and names the cell, and the exit
  code is non-zero. Re-run that one item alone from §6.
- **Captions creeping in.** The sheet block forbids text explicitly; if a sheet comes back labelled,
  re-run it — do not try to paint them out.
- **Two objects touching.** The splitter clusters blobs *by grid cell*, so touching neighbours become
  one sprite. The sheet block demands a clear gap; a sheet that ignores it needs a re-run.
- **Transparency failing.** Ask for magenta instead and pass `--key magenta` — the splitter keys it
  out and despills the edge (verified: zero magenta residue on soft edges, opaque cores untouched).

---

## 2b. Proportions — say the silhouette, or you get the wrong one

Subject and **proportions** fail separately. A lens drawn as a tall egg is still recognisably an eye
on the sheet and only goes wrong once it lands on his face — because the code fixes each part's
**width** (`MOUTH_W`, `HATS.w`, the eye anchor) and its **height simply follows the art's own
aspect**. A too-tall lens does not read as a slightly odd eye. It overhangs his brow.

Measured off the shipped sprites (tight alpha bounding boxes):

| Part | Shipped range (h ÷ w) | Reads as |
|---|---:|---|
| Eyes | 0.99 – 1.10 | a circle, at most 10% taller than wide |
| Cheeks | 0.90 – 1.12 | roughly square |
| Mouths | 0.23 – 1.10 | anything from a flat bar to a tall ring |
| Hats | 0.51 – 1.33 | mostly wider than tall; the party hat is the one cone |
| Extras | 0.31 – 0.59 | always wide and short |
| Whole figure | 0.93 | a touch wider than tall |

**The eyes are the trap.** The lens is very nearly a circle and all sixteen share it, so its shape is
stated in the slot block rather than per item — with the ratio, the plain-English shape, and an
explicit list of what it is not. Every other part carries its own target on its line; the per-slot
values are listed under each catalogue section in §6.

**And it is checked.** Every split command carries `--ar`, which compares what was actually drawn
against the target and prints **WRONG SHAPE** for anything more than 22% out. The files are still
written — re-run those solo if the silhouette matters.

---

## 3. The sheet house block

Paste this at the top of every sheet prompt, filling in the three bracketed values from §5.

> A contact sheet of exactly **[N]** toy accessory parts, all in one image, rendered in 3D as soft
> vinyl collectible figurine parts. Smooth rounded forms, thick and chunky, gentle bevels, no sharp
> corners and no thin fragile detail. Satin-matte vinyl finish: one broad soft highlight along the top
> edge, a soft ambient-occlusion darkening underneath, and no mirror specular, no chrome, no glitter
> grain, no fabric weave. Soft even studio lighting from front-and-above, slightly to the left, with
> enough fill that nothing falls to pure black. Colours are saturated but slightly milky — candy, not
> neon. Every object is drawn in straight-on front elevation at eye level: no perspective tilt, no
> three-quarter rotation, no foreshortening, each upright and left-right symmetrical unless its own
> line says otherwise.
>
> THE SHEET: arrange the **[N]** objects in **[R] rows of [C]**, in the numbered order below, reading
> left to right then top to bottom, one object per position. Exactly **[N]** objects — no more, no
> fewer, and none left out. Leave a clear empty gap between every object: nothing touches, overlaps or
> crosses into a neighbour's space, and there is a margin around the whole arrangement. All **[N]**
> objects are one product family photographed in a single shot — identical material, identical
> lighting direction, identical finish, identical level of detail and care.
>
> No labels, no numbers, no captions, no text of any kind, no grid lines, no boxes, no frames, no
> shelves, no pedestals, no hands, no heads, no mannequins, no character wearing anything, no
> packaging, no colour swatches, no ground plane, no cast shadows, no reflections, no background.
> Each object's silhouette must stay readable at 40 pixels wide.
>
> Output: **[CANVAS]** PNG with a fully transparent background.

**Attach references.** Every generation lands closer with two or three shipped sprites attached and
the line *“match the material, lighting and level of detail of these”*:

- `apps/app/src/skins/deep/img/pt-hat-crown.webp` — material and lighting
- `apps/app/src/skins/deep/img/pt-hat-straw.webp` — how much surface detail is allowed
- `apps/app/src/skins/deep/img/pt-eye-star-l.webp` — the face-part vocabulary
- `apps/app/src/skins/deep/img/blk-0.webp` — Inky himself, for anything that must sit on him

**If transparency comes back wrong**, re-run with: *“If a transparent background is not possible,
render everything on a perfectly flat, evenly lit pure magenta background (#FF00FF) with no gradient,
no vignette and no shadow touching the background.”* Then split with `--key magenta`. Magenta keys
cleanly off the white, black and gold that dominate this art; white does not.

---

## 4. The slot blocks

Paste the one matching the sheet, straight after the house block.

### 4.1 Eyes

> Every object on this sheet is a single eye of a toy character: a smooth white vinyl lens, very
> slightly domed, with a thin soft grey rim shadow around its outer edge, and an expression painted
> flat onto its front face.
>
> THE LENS SHAPE, which is the thing most often got wrong: it is very nearly a **circle** — a soft
> rounded disc only about 7% taller than it is wide (height ÷ width ≈ 1.07), with one smooth
> continuous outline and no taper, no point and no narrow end anywhere. It is NOT an egg, NOT an oval,
> NOT an almond, NOT a leaf and NOT a pointed teardrop. If in doubt, draw a circle. **The lens is
> identical in every one** — same shape, same proportions, same rim, same finish — and only the
> painted mark on it changes from object to object.
>
> No eyelashes, no eyebrows, no skin, no socket, no face around them. Each is seen dead-on. Each is
> the **left** eye (the viewer's left) unless its own line says it is the right.

For the eye sheets, attach `pt-eye-round-l.webp` as well and add *“the lens outline must match the
shape of this one exactly”* — a reference image pins a silhouette far harder than any wording.

### 4.2 Mouths

> Every object on this sheet is a single mouth of a toy character: a raised white vinyl lip shape,
> softly domed with a thin rim shadow, enclosing a matte-black opening — and where a mouth is closed
> it is solid white vinyl with no black at all. **The white vinyl is the same weight, thickness and
> finish in every one**; only the shape changes. No teeth unless an item asks for them, no lip colour,
> no chin, no face around them. Each seen dead-on.

Keep the **ink area** roughly constant across the set — a mouth twice as tall should be about half as
wide, or it reads as a different size on his face.

### 4.3 Cheeks

> Every object on this sheet is a small painted cheek mark for a toy character: a flat or
> barely-domed mark sitting on nothing, with soft edges, as if painted onto vinyl. Each is tiny and
> simple — three or four elements at most, no outline, no background disc, no face. **The paint
> density and edge softness are the same in every one.** Each is the **left** cheek (the viewer's
> left).

### 4.4 Hats

> Every object on this sheet is a hat or headpiece for a toy character, seen straight on from the
> front as it would be worn — the front elevation only, with the underside of a brim just visible
> where there is one. Each must read as a hollow wearable with an open bottom, not a solid closed
> lump: its lower edge is where a head would go in, so it is left open and unfinished. No head, no
> hair, no ears, no chin strap, no figure. Chunky toy proportions, each wide enough to sit on a big
> round head. They differ in real-world size — draw each at a size that reads true against the others,
> while keeping every one comfortably inside its own position.

**The seat matters more than the shape.** Inky's dome is 0.33 of the canvas wide at y = 0.23, 0.57 at
y = 0.27 and 0.61 at y = 0.31, so a hat that sits low needs a brim near the dome's width *there* or it
perches like a prop. Each item line in §6.4 says which it is.

### 4.5 Extras

> Every object on this sheet is a small accessory worn on the face of a toy character. Each is a
> physical object — vinyl, metal, cloth, glass — so each has real thickness, a soft top highlight and
> a soft shadow under its lower edge. Each seen dead-on from the front, drawn entirely on its own: no
> face, no head, no skin, no ears behind it, and no strap disappearing behind anything. Anything that
> would be held or clipped shows only the part visible from the front.

### 4.5b The painted marks (sheet X1 only)

Scar, War Paint and Note Tattoo are paint, not objects. Given the block above they come back with a
bevel and a drop shadow they must never have, so they get their own sheet and this block instead:

> Every object on this sheet is a painted mark worn on the face of a toy character — **paint, not an
> object**. Each is drawn flat with soft edges: no thickness, no rim highlight, no bevel and no shadow
> beneath it, exactly as if brushed straight onto smooth vinyl. **The paint density and edge softness
> are the same in every one.** Each is seen dead-on and drawn entirely on its own — no face, no head,
> no skin behind it. Each spans roughly the width of both eyes together.

Two placement notes, because the code positions these blind: an item over the **eyes** is drawn across
the full eye span (about 2.4× the width of one eye, centred); an item at the **mouth** is drawn about
a mouth wide and must not be tall enough to reach the eyes. §6.5 flags which each is.

### 4.6 Colourways — reference renders, not sprites

**Read this before generating any colour.** A colourway is *not* a shipped image. All nine existing
colours come off **one master render**, coloured by a per-colour luminance curve learned from a real
photograph of that vinyl — that is why every colour is identical to the pixel in silhouette, and why
changing colour never moves him (`useInkyLook.ts`).

A generated render is therefore **reference material**: it supplies the *colour mapping* — what this
vinyl does from deepest shadow to brightest highlight — and nothing else. The pose does not have to
match the master. It will not, and it does not matter. These sheets are not split into sprites.

> Every object on this sheet is the same small toy octopus figurine — a big smooth round dome-shaped
> head with eight short thick rounded tentacles splayed under it, and no face painted on it at all, a
> blank unpainted figure — rendered once per material. **The pose and silhouette are identical in
> every one; only the material changes.** Soft studio lighting from front-and-above so each figure
> shows its material's full tonal range in one image: deep shadow at the lower edges, mid-tone across
> the body, a broad soft highlight across the top of the dome.

Then number the materials from §6.6.

### 4.7 Potions

> Every object on this sheet is a small glass vessel from a set of collectible potions, in the same
> soft vinyl-toy style: chunky rounded glass with thick walls, a soft top highlight, a visible liquid
> inside with a flat surface line, and a simple stopper. **All eight share one glass thickness and one
> lighting direction.** Each seen straight on from the front, upright. No label with text, no scroll,
> no tag, no table, no ground, no hand.

---

## 5. The sheets

Each row: the grid to ask for, the items in reading order, and the command that cuts the result up.
Run the command from the repo root with the downloaded sheet's path.

Common tail for every command:

```
--out apps/app/src/skins/deep/img
# add --key magenta if the background came back magenta instead of transparent
```

### Eyes — 2 sheets · 3 × 3 · 1024 × 1024

**Sheet E1** — the plain set plus both asymmetric pairs (9 cells):
`content · shy (left) · shy (right) · squint · dizzy · bright · teary · fierce (left) · fierce (right)`

```bash
python3 apps/app/scripts/split-sprite-sheet.py E1.png --rows 3 --cols 3 --pair --width 150 --ar 1.07 \
  --names pt-eye-content-l,pt-eye-shy-l,pt-eye-shy-r,pt-eye-squint-l,pt-eye-dizzy-l,pt-eye-bright-l,pt-eye-teary-l,pt-eye-fierce-l,pt-eye-fierce-r \
  --out apps/app/src/skins/deep/img
```

**Sheet E2** — the special set (9 cells):
`pixel · heart · moon · clef · goldleaf · prism · nacre · lantern · galaxy`

```bash
python3 apps/app/scripts/split-sprite-sheet.py E2.png --rows 3 --cols 3 --pair --width 150 --ar 1.07 \
  --names pt-eye-pixel-l,pt-eye-heart-l,pt-eye-moon-l,pt-eye-clef-l,pt-eye-goldleaf-l,pt-eye-prism-l,pt-eye-nacre-l,pt-eye-lantern-l,pt-eye-galaxy-l \
  --out apps/app/src/skins/deep/img
```

`--pair` writes the mirrored `-r` twin of every `-l` sprite **the sheet did not draw itself**, so the
symmetric eyes are mirrored automatically while `shy` and `fierce` keep their hand-drawn right eyes.
Two sheets produce all 32 eye files.

**A gaze and a brow are opposites, and this cost a bug.** `fierce` is right to converge: two brows
sloping down toward the middle is the angry V, so its two halves are drawn as a mirrored pair.
`shy` was written the same way — left pupil pushed right, right pupil pushed left — and rendered
**cross-eyed**, both pupils aimed at his own nose. A gaze has to be *parallel*: both pupils on the
same side, or he is not looking away, he is going boss-eyed. So there are three cases, not two:

| Part | Right eye |
|---|---|
| symmetric (most) | mirror of the left — `--pair` does it |
| a brow, a wink (`fierce`) | its own drawn cell, mirrored in meaning |
| **a gaze (`shy`)** | **the same file as the left**, so the pupils stay parallel |

### Mouths — 2 sheets

**Sheet M1** — 4 × 2 · 1536 × 1024 (8 cells): `cat · pout · frown · bite · gasp · tooth · laugh · whistle`

```bash
python3 apps/app/scripts/split-sprite-sheet.py M1.png --rows 2 --cols 4 --width 250 --ar 0.30,0.55,0.32,0.24,1.20,0.52,0.65,1.00 \
  --names pt-mouth-cat,pt-mouth-pout,pt-mouth-frown,pt-mouth-bite,pt-mouth-gasp,pt-mouth-tooth,pt-mouth-laugh,pt-mouth-whistle \
  --out apps/app/src/skins/deep/img
```

**Sheet M2** — 3 × 2 · 1536 × 1024 (6 cells): `kiss · sing · fangs · hum · chirp · gleam`

```bash
python3 apps/app/scripts/split-sprite-sheet.py M2.png --rows 2 --cols 3 --width 250 --ar 0.60,1.35,0.52,0.57,0.63,0.55 \
  --names pt-mouth-kiss,pt-mouth-sing,pt-mouth-fangs,pt-mouth-hum,pt-mouth-chirp,pt-mouth-gleam \
  --out apps/app/src/skins/deep/img
```

### Cheeks — 1 sheet · 4 × 3 · 1536 × 1024

**Sheet C1** (12 cells): `bubbles · hearts · stars · stripes · teardrop · scales · spots · reef · notes · circuit · pearl · rune`

```bash
python3 apps/app/scripts/split-sprite-sheet.py C1.png --rows 3 --cols 4 --pair --width 100 --ar 1.15,1.00,0.95,1.20,1.45,0.85,0.95,1.00,1.20,1.15,1.00,1.05 \
  --names pt-cheek-bubbles-l,pt-cheek-hearts-l,pt-cheek-stars-l,pt-cheek-stripes-l,pt-cheek-teardrop-l,pt-cheek-scales-l,pt-cheek-spots-l,pt-cheek-reef-l,pt-cheek-notes-l,pt-cheek-circuit-l,pt-cheek-pearl-l,pt-cheek-rune-l \
  --out apps/app/src/skins/deep/img
```

One generation, 24 files.

### Hats — 4 sheets + 6 solo

**Sheet H1** — 3 × 2 · 1536 × 1024: `bandana · bow · visor · cap · beret · bucket`
**Sheet H2** — 3 × 2 · 1536 × 1024: `earmuffs · catears · propeller · ushanka · chef · finhat`
**Sheet H3** — 3 × 2 · 1536 × 1024: `mushroom · wizard · cowboy · mortarboard · santa · tricorn`
**Sheet H4** — 2 × 2 · 1024 × 1024: `antlers · laurel · knight · halo`

```bash
python3 apps/app/scripts/split-sprite-sheet.py H1.png --rows 2 --cols 3 --width 340 --ar 0.45,0.70,0.45,0.72,0.60,0.62 \
  --names pt-hat-bandana,pt-hat-bow,pt-hat-visor,pt-hat-cap,pt-hat-beret,pt-hat-bucket \
  --out apps/app/src/skins/deep/img
# H2: --ar 0.55,0.50,0.80,0.72,1.15,1.00  pt-hat-earmuffs,pt-hat-catears,pt-hat-propeller,pt-hat-ushanka,pt-hat-chef,pt-hat-finhat
# H3: --ar 0.60,0.90,0.52,0.55,0.85,0.60  pt-hat-mushroom,pt-hat-wizard,pt-hat-cowboy,pt-hat-mortarboard,pt-hat-santa,pt-hat-tricorn
# H4: --rows 2 --cols 2 --ar 0.65,0.40,1.30,0.39  pt-hat-antlers,pt-hat-laurel,pt-hat-knight,pt-hat-halo
```

**Solo (6):** `nautilus · anemone · wig · jellyhat · metronome · diver` — use the single-object house
block in §7 with that item's line from §6.4.

### Extras — 5 sheets + 2 solo

The eyewear is wide and short, so it stacks as full-width rows in a **portrait** canvas rather than a
grid — the cells then match the objects' proportions.

**Paint and objects do not share a sheet.** Three extras — Scar, War Paint and Note Tattoo — are
painted marks, and §4.5's block insists every object has real thickness, a top highlight and a
shadow. Asking for both in one frame is asking the sheet to contradict itself, so the marks get
their own sheet and their own block (§4.5b).

**Sheet X1** — 3 rows × 1 · 1024 × 1536 · **paint block**: `scar · warpaint · tattoo`
**Sheet X2** — 5 rows × 1 · 1024 × 1536: `tears · monocle · shades · bandit · sleepmask`
**Sheet X3** — 5 rows × 1 · 1024 × 1536: `starshades · domino · groucho · snorkel · vrvisor`
**Sheet X4** — 3 × 2 · 1536 × 1024: `bandaid · sweat · clownnose · goatee · whiskers · pacifier`
**Sheet X5** — 2 × 2 · 1024 × 1024: `beard · lolly · pipe · goldchain`

```bash
python3 apps/app/scripts/split-sprite-sheet.py X1.png --rows 3 --cols 1 --width 300 --ar 0.45,0.30,0.40 \
  --names pt-cos-scar,pt-cos-warpaint,pt-cos-tattoo \
  --out apps/app/src/skins/deep/img
# X2: --rows 5 --cols 1 --ar 1.30,0.75,0.38,0.35,0.40  pt-cos-tears,pt-cos-monocle,pt-cos-shades,pt-cos-bandit,pt-cos-sleepmask
# X3: --rows 5 --cols 1 --ar 0.50,0.42,0.75,0.85,0.35  pt-cos-starshades,pt-cos-domino,pt-cos-groucho,pt-cos-snorkel,pt-cos-vrvisor
# X4: --rows 2 --cols 3 --ar 0.35,1.45,1.00,1.00,0.25,0.90  pt-cos-bandaid,pt-cos-sweat,pt-cos-clownnose,pt-cos-goatee,pt-cos-whiskers,pt-cos-pacifier
# X5: --rows 2 --cols 2 --ar 1.20,1.30,0.80,0.40  pt-cos-beard,pt-cos-lolly,pt-cos-pipe,pt-cos-goldchain
```

**Solo (2):** `scanner · tinyviolin`.

### Colourways — 2 sheets · not split

**Sheet W1** — 4 × 2 · 1536 × 1024: `sand · mint · sky · bubblegum · lemon · cobalt · plum · ivory`
**Sheet W2** — 3 × 2 · 1536 × 1024: `copper · ember · silver · pearl · glow · aurora`

No split command: these are reference for deriving a luminance curve, not sprites (§4.6).

### Potions — 1 sheet · 4 × 2 · 1536 × 1024

**Sheet P1**: `Drift Tea · Spark Tea · Tide Charm · Ink Brew · Rest Shell · Sun Pearl · Moon Pearl · Anchor`

```bash
python3 apps/app/scripts/split-sprite-sheet.py P1.png --rows 2 --cols 4 --width 320 --ar 0.80,0.95,1.60,1.35,0.85,1.00,1.00,1.30 \
  --names pt-potion-driftTea,pt-potion-sparkTea,pt-potion-tideCharm,pt-potion-inkBrew,pt-potion-restShell,pt-potion-sunPearl,pt-potion-moonPearl,pt-potion-anchor \
  --out apps/app/src/skins/deep/img
```

Potions have no loader yet — `prizeOf` returns an empty thumb for all eight, so wiring these in is a
small change in `prize.ts` alongside dropping the files in.

---

## 6. The catalogue — 109 item lines

These are the numbered lines that go at the bottom of a sheet prompt, and they double as the solo
re-run prompt for any cell that comes back empty.

Each row: **file id · display name · price · rarity**.

### 6.1 Eyes — 16 new · Crest · key `eye:<id>`

**Target h ÷ w: 1.07 for every eye** — the lens is shared, so this is stated once in the slot block (§4.1) rather than per item.

| # | id | Name | Price | Rarity |
|---|---|---|---:|---|
| 1 | `content` | Content | 15 | common |
| 2 | `shy` | Shy | 15 | common |
| 3 | `squint` | Squint | 20 | common |
| 4 | `dizzy` | Dizzy | 20 | common |
| 5 | `bright` | Bright | 20 | common |
| 6 | `teary` | Teary | 25 | rare |
| 7 | `fierce` | Fierce | 25 | rare |
| 8 | `pixel` | Pixel | 30 | rare |
| 9 | `heart` | Heart | 30 | rare |
| 10 | `moon` | Moon | 30 | rare |
| 11 | `clef` | Clef | 40 | epic |
| 12 | `goldleaf` | Gold Leaf | 45 | epic |
| 13 | `prism` | Prism | 45 | epic |
| 14 | `nacre` | Nacre | 55 | legendary |
| 15 | `lantern` | Lantern | 60 | legendary |
| 16 | `galaxy` | Galaxy | 65 | legendary |

1. **content** — The painted mark is a single thick matte-black upward arc, like a closed happy eye, spanning most of the lens width and sitting just above its centre. Rounded ends. Nothing else on the lens.
2. **shy (left)** — A round matte-black pupil, smaller than usual, pushed hard toward the right side of this lens and slightly low, as if glancing away, with one small white catchlight.
2b. **shy (right)** — The same pupil, pushed hard toward the **left** side of the lens.
3. **squint** — A narrow horizontal matte-black slit with softly rounded ends, about two-thirds the lens width, at the vertical centre — a suspicious half-closed eye, tilting very slightly down at the outer end.
4. **dizzy** — A matte-black spiral of two and a half turns filling most of the lens, drawn with an even thick line and a rounded outer tail, centred.
5. **bright** — An oversized round matte-black pupil filling most of the lens, with two white catchlight dots — one large in the upper left, one small in the lower right.
6. **teary** — A normal round matte-black pupil with a large white catchlight, and a single translucent pale-blue teardrop welling at the bottom edge of the lens, softly glossy and about a quarter of the lens height.
7. **fierce (left)** — A round matte-black pupil with a thick matte-black angled brow bar across the top of the lens, sloping down to the right — a determined scowl.
7b. **fierce (right)** — The same, but the brow bar slopes down to the **left**.
8. **pixel** — A chunky 8-bit videogame pupil: one solid matte-black square block, hard-edged with no anti-aliasing, in the centre of the lens, with one smaller white square notched out of its upper-left corner.
9. **heart** — One large soft-cornered heart in place of the pupil, filling most of the lens, in deep warm rose-pink rather than black, with one small round white catchlight dot in its upper-left lobe.
10. **moon** — A thick crescent moon in place of the pupil, horns pointing up, in matte black, filling most of the lens, with one tiny white four-point star sparkle beside its upper horn.
11. **clef** — A treble clef in place of the pupil, simplified into a thick smooth toy shape with rounded ends, in matte black, standing upright and filling the height of the lens.
12. **goldleaf** — A round pupil of brushed metallic gold leaf, warm and slightly uneven with a hint of hammered facets, ringed by a thin darker gold outline, with a soft warm highlight in the upper left.
13. **prism** — A round pupil built from four concentric rings in rainbow order from the outside in — red, amber, teal, violet — flat and matte, with a black dot at the very centre and one white catchlight.
14. **nacre** — A round pupil of mother-of-pearl: a soft pearlescent iridescent surface shifting between pale pink, mint and lilac in smooth swirled bands, with a bright soft white bloom in the upper left.
15. **lantern** — A glowing deep-sea anglerfish lure in place of the pupil: a small bright warm-yellow orb with a soft outward glow bleeding onto the white lens around it, a slightly darker amber core, and one thin curved stalk arcing up from it.
16. **galaxy** — A round pupil filled with a deep indigo-and-violet nebula, a soft milky band running diagonally across it, and five or six tiny white stars scattered inside, rimmed with a thin darker indigo edge so it still reads as a pupil.

### 6.2 Mouths — 14 new · Curio · key `mouth:<id>`

**Target h ÷ w:** cat 0.30 · pout 0.55 · frown 0.32 · bite 0.24 · gasp 1.20 · tooth 0.52 · laugh 0.65 · whistle 1.00 · kiss 0.60 · sing 1.35 · fangs 0.52 · hum 0.57 · chirp 0.63 · gleam 0.55

| # | id | Name | Price | Rarity |
|---|---|---|---:|---|
| 1 | `cat` | Cat | 15 | common |
| 2 | `pout` | Pout | 15 | common |
| 3 | `frown` | Frown | 15 | common |
| 4 | `bite` | Bite | 20 | common |
| 5 | `gasp` | Gasp | 20 | common |
| 6 | `tooth` | Tooth | 20 | common |
| 7 | `laugh` | Laugh | 25 | rare |
| 8 | `whistle` | Whistle | 25 | rare |
| 9 | `kiss` | Kiss | 25 | rare |
| 10 | `sing` | Sing | 30 | rare |
| 11 | `fangs` | Fangs | 30 | rare |
| 12 | `hum` | Hum | 30 | rare |
| 13 | `chirp` | Chirp | 35 | rare |
| 14 | `gleam` | Gleam | 40 | epic |

1. **cat** — A closed cat mouth: two soft white vinyl arcs meeting at a raised point in the centre, making a wide flattened “w” that curves up at both outer ends. Solid white, no black opening.
2. **pout** — A small closed mouth pushed forward: a short white vinyl bar with a slight downward bow, and a thicker rounded lower lip below it. No black opening. Narrow — about half the width of a smile.
3. **frown** — A closed downturned mouth: one white vinyl arc curving downward with rounded thick ends. Solid white, no black opening. About the width of a smile.
4. **bite** — A straight closed mouth with the lower lip tucked under: a flat white vinyl bar, slightly thicker on its left half than its right, ends rounded, no black opening. Wide and flat.
5. **gasp** — A small tall surprised mouth: a raised white vinyl ring shaped like an upright oval, enclosing a matte-black opening. Taller than it is wide.
6. **tooth** — A wide open grin: a raised white vinyl lip ring around a matte-black opening, with one single chunky white square tooth hanging down from the upper lip, slightly off-centre to the left.
7. **laugh** — A big wide-open laughing mouth: a raised white vinyl lip ring around a large matte-black opening, widest at the top and rounding off at the bottom, with a soft rounded dusty-rose tongue filling the lower third.
8. **whistle** — A tiny pursed mouth: a small raised white vinyl ring, almost circular, enclosing a small matte-black hole, the lip thicker all the way round than a normal mouth. Very small — a quarter the width of a smile.
9. **kiss** — Puckered lips seen head on: a soft white vinyl shape like a rounded heart lying on its side, pinched at the centre, with a small matte-black slit across the middle. Slightly narrower than a smile.
10. **sing** — An opera mouth: a tall white vinyl ring shaped like a smooth upright oval, slightly wider at the bottom than the top, enclosing a deep matte-black opening, with a soft dusty-rose tongue just visible at the very bottom.
11. **fangs** — A wide grin: a raised white vinyl lip ring around a matte-black opening, with two small pointed white fangs hanging down from the upper lip, evenly spaced either side of centre.
12. **hum** — A closed contented smile: one thick white vinyl arc curving gently upward, with a small flat matte-black eighth note floating just off its upper-right end, tilted slightly. The note is part of the same piece.
13. **chirp** — A small open triangular mouth: a raised white vinyl rim around a matte-black triangular opening, flat along the top and coming to a soft rounded point at the bottom, with a small rounded dusty-rose tongue resting in the lower point. Clearly wider than it is tall, and the only triangle in the set.
14. **gleam** — A confident wide grin: a raised white vinyl lip ring around a matte-black opening, a row of three chunky white teeth along the top, and a small four-point white star sparkle sitting on the leftmost tooth.

### 6.3 Cheeks — 12 new · Crest · key `cheek:<id>`

**Target h ÷ w:** bubbles 1.15 · hearts 1.00 · stars 0.95 · stripes 1.20 · teardrop 1.45 · scales 0.85 · spots 0.95 · reef 1.00 · notes 1.20 · circuit 1.15 · pearl 1.00 · rune 1.05

| # | id | Name | Price | Rarity |
|---|---|---|---:|---|
| 1 | `bubbles` | Bubbles | 15 | common |
| 2 | `hearts` | Hearts | 20 | common |
| 3 | `stars` | Stars | 20 | common |
| 4 | `stripes` | Stripes | 20 | common |
| 5 | `teardrop` | Teardrop | 20 | common |
| 6 | `scales` | Scales | 25 | rare |
| 7 | `spots` | Spots | 25 | rare |
| 8 | `reef` | Reef | 25 | rare |
| 9 | `notes` | Notes | 30 | rare |
| 10 | `circuit` | Circuit | 30 | rare |
| 11 | `pearl` | Pearl | 35 | rare |
| 12 | `rune` | Rune | 40 | epic |

1. **bubbles** — Three small translucent pale-blue bubbles of different sizes, loosely clustered in a rising diagonal, each with a thin white rim highlight and a see-through centre.
2. **hearts** — Two small soft-cornered hearts in warm rose-pink, one slightly larger and lower than the other, tilted a little apart. Flat matte, no outline.
3. **stars** — Three small five-point stars in warm amber-gold with softly rounded points, of different sizes, scattered in a loose triangle. Flat matte, no outline.
4. **stripes** — Two short thick painted warpaint stripes side by side, running diagonally down and outward, in deep teal, with soft slightly ragged brush-like ends.
5. **teardrop** — One single painted teardrop in deep translucent blue, narrow at the top and round at the bottom, with a small white highlight near its top. Simple and clean.
6. **scales** — A small patch of five or six overlapping fish scales in soft blue-green in two staggered rows, each a rounded arc with a slightly lighter edge, the patch fading softly at its outer boundary.
7. **spots** — Three irregular leopard spots in warm dark amber, each a soft blobby ring with a slightly darker centre, of different sizes and loosely clustered.
8. **reef** — Three tiny flecks of branching coral in warm salmon-pink and pale orange, like miniature branching twigs, of different sizes, pointing outward from the cluster.
9. **notes** — Two small flat matte-black music notes — one eighth note, one beamed pair — of different sizes, tilted apart, as if drifting upward.
10. **circuit** — Three small glowing dots in bright cyan connected by two thin straight cyan lines, like a constellation or a circuit trace, with a soft glow bleeding a little way around each dot.
11. **pearl** — One single small pearl, perfectly round, pearlescent white with a soft pink-and-mint iridescent sheen and one bright white catchlight in the upper left. A physical bead, so it has a soft shadow underneath.
12. **rune** — One small glowing sigil: a simple angular symbol of four straight strokes in bright pale teal, drawn with even glowing lines, with a soft outward glow and a fainter circular halo behind it.

### 6.4 Hats — 28 new · Crest · key `<id>` (bare)

**Target h ÷ w:** bandana 0.45 · bow 0.70 · visor 0.45 · cap 0.72 · beret 0.60 · bucket 0.62 · earmuffs 0.55 · catears 0.50 · propeller 0.80 · ushanka 0.72 · chef 1.15 · finhat 1.00 · mushroom 0.60 · wizard 0.90 · cowboy 0.52 · mortarboard 0.55 · santa 0.85 · tricorn 0.60 · antlers 0.65 · laurel 0.40 · knight 1.30 · halo 0.39 · nautilus 0.95 · anemone 0.75 · wig 0.90 · jellyhat 1.00 · metronome 1.30 · diver 1.00

| # | id | Name | Price | Rarity | Sheet |
|---|---|---|---:|---|---|
| 1 | `bandana` | Bandana | 20 | common | H1 |
| 2 | `bow` | Bow | 20 | common | H1 |
| 3 | `visor` | Visor | 25 | rare | H1 |
| 4 | `cap` | Cap | 25 | rare | H1 |
| 5 | `beret` | Beret | 25 | rare | H1 |
| 6 | `bucket` | Bucket Hat | 30 | rare | H1 |
| 7 | `earmuffs` | Earmuffs | 30 | rare | H2 |
| 8 | `catears` | Cat Ears | 30 | rare | H2 |
| 9 | `propeller` | Propeller Cap | 35 | rare | H2 |
| 10 | `ushanka` | Ushanka | 35 | rare | H2 |
| 11 | `chef` | Chef's Hat | 35 | rare | H2 |
| 12 | `finhat` | Shark Fin | 35 | rare | H2 |
| 13 | `mushroom` | Mushroom Cap | 40 | epic | H3 |
| 14 | `wizard` | Wizard Hat | 40 | epic | H3 |
| 15 | `cowboy` | Cowboy Hat | 40 | epic | H3 |
| 16 | `mortarboard` | Mortarboard | 40 | epic | H3 |
| 17 | `santa` | Santa Hat | 45 | epic | H3 |
| 18 | `tricorn` | Tricorn | 45 | epic | H3 |
| 19 | `antlers` | Antlers | 45 | epic | H4 |
| 20 | `laurel` | Laurel | 45 | epic | H4 |
| 21 | `knight` | Knight's Helm | 50 | epic | H4 |
| 22 | `halo` | Halo | 50 | epic | H4 |
| 23 | `nautilus` | Nautilus | 55 | legendary | **solo** |
| 24 | `anemone` | Anemone | 55 | legendary | **solo** |
| 25 | `wig` | Maestro Wig | 60 | legendary | **solo** |
| 26 | `jellyhat` | Jelly Crown | 60 | legendary | **solo** |
| 27 | `metronome` | Metronome | 65 | legendary | **solo** |
| 28 | `diver` | Diving Helm | 70 | legendary | **solo** |

1. **bandana** — A folded cloth bandana tied across the top of a head: a wide low band of deep red vinyl with a soft white polka-dot pattern, a small knot at the right side with two short tails hanging from it. Wide — it would sit low across the whole top of a large round head.
2. **bow** — One large soft ribbon bow: two rounded loops and two short tails in glossy warm pink, with a small knot at the centre. Narrow — it would perch on the crown, not wrap the head.
3. **visor** — A sun visor: a wide curved brim in bright translucent green with a narrow soft white headband above it, open at the top where the crown of the head shows through. Wide brim, sitting low.
4. **cap** — A baseball cap worn forwards: a rounded six-panel crown in navy blue with a small button on top and a curved brim projecting toward the viewer, its underside a slightly darker shade. Medium width, sitting low.
5. **beret** — A soft artist's beret: a flat round disc of deep crimson felt slouching down to one side, with a small stub in the centre top and a thin darker band around its lower edge. Medium width, tilted to the left.
6. **bucket** — A bucket hat: a soft flat-topped cylinder in sandy khaki with a wide downward-sloping brim all the way round, and two small stitched eyelets on the side. Wide and low.
7. **earmuffs** — A pair of fluffy earmuffs: two large round soft cream-coloured pads joined by a thin padded band arcing over the top. Deliberately wider than the head — the pads reach out to either side, and the band is thin so most of the head would show between them.
8. **catears** — A pair of cat ears on a thin headband: two soft rounded triangular ears in dark grey vinyl with dusty-pink inner triangles, spaced well apart, joined by a very thin dark band arcing shallowly between them. Wide spacing, low profile.
9. **propeller** — A beanie propeller cap: a small round multicoloured panelled cap in red, yellow, blue and green with a tiny stem on top carrying a two-blade propeller in bright yellow, seen face-on and horizontal. Medium width.
10. **ushanka** — A Russian fur hat: a rounded crown in dark grey-blue with a thick pale cream fur band across the front and two fur ear flaps folded up at the sides. Wide and low.
11. **chef** — A chef's toque: a tall soft white pleated cylinder puffing outward at the top, with a smooth firm white band around its base. Narrow base, sitting on the crown.
12. **finhat** — A shark fin cap: a single large triangular dorsal fin in slate grey with a pale underside, curving slightly backward, mounted on a low thin grey band. Narrow — the fin perches on the crown.
13. **mushroom** — A mushroom cap worn as a hat: a wide domed cap in warm red with soft round cream spots, its underside showing pale cream gills just at the rim. Wide and low, sitting across the whole top of the head.
14. **wizard** — A wizard's hat: a tall soft cone in deep indigo-violet that leans and slumps a little to one side at the tip, with a wide soft circular brim that would rest across the whole top of a large round head. Three small flat gold stars and one small gold crescent moon painted on the cone. No buckle, no band.
15. **cowboy** — A cowboy hat: a tall creased crown in warm tan with a pinched front, a wide brim curling up sharply at both sides, and a thin dark brown band around the base. Wide.
16. **mortarboard** — A graduation cap: a flat square board in matte black on a shallow round skullcap, with a gold button at the centre and a gold tassel hanging down over the right side. Wide flat board.
17. **santa** — A Santa hat: a soft red cone flopping over to the right with a big fluffy white pompom at its tip, and a thick white fur band around the base. Medium-wide base.
18. **tricorn** — A pirate tricorn: a black three-cornered hat with the brim turned up on all sides, a gold rope edge along the brim, and a small white skull painted on the front. Wide.
19. **antlers** — A pair of deer antlers on a thin band: two branching antlers in warm pale bone-beige, each with three rounded tines, curving up and outward, joined by a very thin brown band arcing shallowly between them. Very wide spread, low profile.
20. **laurel** — A laurel wreath: two curved sprays of rounded golden leaves meeting at the front with a small gold clasp, forming an open circlet with nothing across the top. Wide and very low — it would sit around the head, not on it.
21. **knight** — A knight's helm: a rounded steel-grey helmet with a raised visor showing a dark horizontal eye slit, a vertical ridge down the centre of the face, and a short crimson plume rising from the top. Matte brushed metal, not chrome. Medium-wide, sitting low.
22. **halo** — A halo: a single flat ring of warm glowing gold, seen face-on as a slightly squashed ellipse, floating with nothing holding it up, with a soft warm glow around it and a faintly translucent lower edge. Narrow — it hovers above the crown.
23. **nautilus** — A nautilus shell worn as a hat: a spiral chambered shell seen from the side with its coil facing the viewer, in cream and warm russet stripes, softly pearlescent inside the opening. Medium width, sitting on the crown.
24. **anemone** — A sea anemone worn as a hat: a dense cluster of soft rounded tentacles in dusty coral-pink with pale glowing tips, rising and splaying outward, on a short thick stalk base. Wide and soft, sitting across the top of the head.
25. **wig** — A baroque powdered maestro's wig: a full head of tightly rolled pale grey-white curls, a stack of two horizontal roll curls above each ear, a low centre parting, and a small black ribbon-tied tail at the back just visible at the sides. Very wide — it wraps the whole head.
26. **jellyhat** — A live jellyfish worn as a crown: a translucent domed bell in pale violet-blue with a soft internal glow and faint radial lines, and four or five short frilled tentacles hanging from its rim, see-through enough that light passes through the dome. Medium-wide, sitting low so the tentacles hang beside the head.
27. **metronome** — A wind-up metronome worn as a hat: a small wooden pyramid case in warm mahogany with a brass pendulum rod standing upright inside an open front slot, a brass sliding weight two-thirds of the way up, and a small brass finial on top. Narrow — it perches on the crown.
28. **diver** — A brass deep-sea diving helmet: a heavy round helmet in warm aged brass with a large circular front porthole ringed with rivets, two smaller round side ports, and a broad bolted collar at the bottom. The porthole glass is dark green and reflective enough to read as glass, but no face is visible through it. Wide and heavy, sitting low over the whole head.

### 6.5 Extras — 25 new · Curio · key `<id>` (bare)

**Target h ÷ w:** bandaid 0.35 · scar 0.45 · sweat 1.45 · clownnose 1.00 · goatee 1.00 · whiskers 0.25 · warpaint 0.30 · pacifier 0.90 · tears 1.30 · monocle 0.75 · beard 1.20 · lolly 1.30 · tattoo 0.40 · shades 0.38 · bandit 0.35 · sleepmask 0.40 · pipe 0.80 · starshades 0.50 · domino 0.42 · groucho 0.75 · snorkel 0.85 · vrvisor 0.35 · goldchain 0.40 · scanner 0.45 · tinyviolin 0.80

| # | id | Name | Price | Rarity | Sits on | Sheet |
|---|---|---|---:|---|---|---|
| 1 | `bandaid` | Plaster | 20 | common | cheek | X4 |
| 2 | `scar` | Scar | 20 | common | eyes | X1 |
| 3 | `sweat` | Sweat Drop | 20 | common | brow | X4 |
| 4 | `clownnose` | Clown Nose | 20 | common | centre | X4 |
| 5 | `goatee` | Goatee | 25 | rare | mouth | X4 |
| 6 | `whiskers` | Whiskers | 25 | rare | mouth | X4 |
| 7 | `warpaint` | War Paint | 25 | rare | eyes | X1 |
| 8 | `pacifier` | Pacifier | 25 | rare | mouth | X4 |
| 9 | `tears` | Tears | 25 | rare | eyes | X1 |
| 10 | `monocle` | Monocle | 30 | rare | eyes | X1 |
| 11 | `beard` | Beard | 30 | rare | mouth | X5 |
| 12 | `lolly` | Lollipop | 30 | rare | mouth | X5 |
| 13 | `tattoo` | Note Tattoo | 30 | rare | eyes | X1 |
| 14 | `shades` | Shades | 35 | rare | eyes | X2 |
| 15 | `bandit` | Bandit Mask | 35 | rare | eyes | X2 |
| 16 | `sleepmask` | Sleep Mask | 35 | rare | eyes | X2 |
| 17 | `pipe` | Bubble Pipe | 35 | rare | mouth | X5 |
| 18 | `starshades` | Star Shades | 40 | epic | eyes | X2 |
| 19 | `domino` | Masquerade | 40 | epic | eyes | X2 |
| 20 | `groucho` | Disguise | 45 | epic | eyes | X3 |
| 21 | `snorkel` | Snorkel | 45 | epic | eyes | X3 |
| 22 | `vrvisor` | Deep Visor | 50 | epic | eyes | X3 |
| 23 | `goldchain` | Gold Chain | 50 | epic | mouth | X5 |
| 24 | `scanner` | Scanner | 55 | legendary | eyes | **solo** |
| 25 | `tinyviolin` | Tiny Violin | 70 | legendary | mouth | **solo** |

1. **bandaid** — One small adhesive plaster in warm pale beige with a lighter rectangular pad in the centre and two rows of tiny holes, lying flat and tilted about 20° from horizontal. Mouth-width, thin.
2. **scar** — A small stitched scar painted flat: one short vertical dark line with three short cross-stitches across it, in muted plum. Drawn across the full eye span, sitting off to the right so it would fall over one eye only. Flat paint — no thickness, no shadow.
3. **sweat** — One large anime-style sweat drop: a translucent pale-blue teardrop, round at the bottom and pointed at the top, glossy with a white rim highlight and a see-through centre. Small.
4. **clownnose** — One round clown nose: a perfect glossy sphere in bright vermilion red with a soft white catchlight in the upper left. Small, mouth-width, with real depth — it sticks out.
5. **goatee** — A small pointed goatee: a soft tuft of dark charcoal hair below the mouth, wider at the top and tapering to a rounded point, with a thin matching moustache line above it. About a mouth wide.
6. **whiskers** — Six thin cat whiskers, three sweeping out to each side from a central gap, in soft cream-white with slightly tapered ends and a gentle upward curve. About twice a mouth wide, and very flat — it must not reach toward the eyes.
7. **warpaint** — A single wide brushed band of deep teal paint, drawn alone on nothing, with slightly ragged brush edges and a taper at both ends. Wider than the eye span, and flat — no thickness, no shadow.
8. **pacifier** — A baby's pacifier: a round pale-pink shield with a small ring handle standing out from its centre, and a soft cream rubber teat just visible at the bottom. Mouth-width.
9. **tears** — Two streaming tears: two translucent pale-blue ribbons of water running straight down, each starting narrow and widening slightly, glossy with white rim highlights, spaced the width of two eyes apart. Across the full eye span, taller than it is wide.
10. **monocle** — A monocle: one circular lens in pale translucent glass ringed with a thick warm gold frame, with a short gold chain hanging from its lower-right edge in a loose curve. Across the eye span, weighted so the lens sits over the right eye.
11. **beard** — A full rounded beard, drawn on its own with nothing behind it: a broad soft mass of dark charcoal hair, curved along its top edge where it would meet the cheeks, tapering to a soft rounded point at the bottom, with a matching moustache across the top. About a mouth wide and clearly taller than wide.
12. **lolly** — A round swirl lollipop held in the mouth: a flat disc with a red-and-white spiral, glossy with a soft white highlight, on a short white paper stick angling down and to the right. Mouth-width.
13. **tattoo** — A small inked tattoo drawn flat: one beamed pair of eighth notes in soft matte indigo, tilted, with two tiny dots beside them. Narrow and low, about the eye span wide. Flat ink — no thickness, no shadow.
14. **shades** — A pair of sunglasses: two wide rounded rectangular lenses in near-black smoked glass with a slight blue sheen, joined by a short flat bridge, thick matte-black frames, short arms turning back at the outer corners. Across the full eye span.
15. **bandit** — A bandit's eye mask: a single wide band of matte black cloth across the eyes with two rounded eye holes cut out of it, softly waved upper and lower edges, tapering at both ends. Across the full eye span.
16. **sleepmask** — A sleep mask, drawn on its own: a soft rounded band of deep violet satin with a lighter piped edge, two small closed-eye arcs stitched onto it in cream thread, and a thin elastic strap disappearing at both ends. Across the full eye span.
17. **pipe** — A bubble pipe: a small pale-cream bowl on a short curved stem angling down to the left, with three small translucent bubbles floating up and to the right of the bowl. Mouth-width.
18. **starshades** — Novelty sunglasses with five-point star-shaped lenses: two chunky rounded stars in translucent rose-pink glass joined by a short gold bridge, with thin gold frames tracing each star's outline. Across the full eye span.
19. **domino** — A masquerade mask: a scalloped eye mask in deep violet with a soft gold filigree scroll pattern along its upper edge, two almond eye holes, and three tiny gold beads at each outer corner. Across the full eye span.
20. **groucho** — A novelty disguise: thick black-framed round glasses with clear lenses, a large soft bulbous flesh-pink nose hanging beneath the bridge, and a wide bushy black moustache below the nose. One connected object. Across the full eye span and taller than the other eyewear.
21. **snorkel** — A diving mask and snorkel: a rounded rectangular mask with a single pale blue-tinted glass front and a soft black rubber skirt, with a bright yellow snorkel tube running up the left side and curving forward at the top. Across the full eye span, asymmetric — the tube is on the left only.
22. **vrvisor** — A deep-sea visor: a single wraparound band with a smooth curved dark glass front, a thin bright cyan light strip along its lower edge, and matte slate-grey housings at each end. Across the full eye span.
23. **goldchain** — A short gold chain across the lower face: two rows of chunky rounded gold links swagging in a shallow curve, with a small round gold medallion hanging at the centre of the lower row. About a mouth wide, clearly wider than tall.
24. **scanner** — A single scanning eyepiece over one eye: a chunky matte-charcoal housing with a glowing cyan lens ring, a thin bright cyan beam fanning out horizontally from it, and two small brass adjustment dials on its side. Across the eye span, weighted so the eyepiece sits over the right eye.
25. **tinyviolin** — A tiny violin tucked under the chin: a small warm-amber violin body seen face-on and slightly angled, a dark ebony fingerboard rising to the left, two f-holes, a small bridge and four strings, and a slender bow crossing behind it at a diagonal. About one and a half mouths wide, scroll pointing up and to the left.

### 6.6 Colourways — 14 new · Curio · key `color:<id>`

Read §4.6 first — reference renders, not sprites. Number these as the materials on sheets W1/W2.

| # | id | Name | Price | Rarity | Material |
|---|---|---|---:|---|---|
| 1 | `sand` | Sand | 35 | rare | warm pale sandy-beige matte |
| 2 | `mint` | Mint | 35 | rare | soft pale mint-green satin |
| 3 | `sky` | Sky | 35 | rare | bright pale sky-blue satin |
| 4 | `bubblegum` | Bubblegum | 40 | epic | bright bubblegum-pink glossy |
| 5 | `lemon` | Lemon | 40 | epic | warm lemon-yellow satin |
| 6 | `cobalt` | Cobalt | 40 | epic | deep saturated cobalt-blue satin |
| 7 | `plum` | Plum | 45 | epic | deep rich plum-purple satin |
| 8 | `ivory` | Ivory | 45 | epic | warm off-white ivory matte |
| 9 | `copper` | Copper | 50 | epic | brushed warm copper metal — soft satin metal, not mirror chrome |
| 10 | `ember` | Ember | 55 | legendary | dark charcoal with a warm orange internal glow bleeding through from within, brightest at the lower edges |
| 11 | `silver` | Silver | 55 | legendary | brushed cool silver metal — soft satin metal, not mirror chrome |
| 12 | `pearl` | Pearl | 60 | legendary | pearlescent white with a soft pink-mint-lilac iridescent shift across the curve |
| 13 | `glow` | Glow | 65 | legendary | pale glow-in-the-dark green-white that emits its own soft light, with a faint halo and almost no shadow |
| 14 | `aurora` | Aurora | 85 | legendary | translucent iridescent glass shifting through teal, violet and rose in soft banded ribbons, with light passing through the body |

### 6.7 Potions — 8, art gap · key `potion:<id>`

**Target h ÷ w:** driftTea 0.80 · sparkTea 0.95 · tideCharm 1.60 · inkBrew 1.35 · restShell 0.85 · sunPearl 1.00 · moonPearl 1.00 · anchor 1.30

Already in the pool; `prizeOf` returns an empty thumb for every one, so they draw as a grey swatch.
Not cosmetics, not counted in the 109 — the cheapest visible win in the Hatchery.

| id | Name | Rarity | Item line |
|---|---|---|---|
| `driftTea` | Drift Tea | common | A small round teacup of pale amber tea with a wisp of soft steam curling above it, on a small saucer, in cream ceramic with a thin teal rim line. |
| `sparkTea` | Spark Tea | common | A short round-bellied cup of bright golden liquid with three small warm-yellow sparks rising above its surface, in cream ceramic with a small handle. |
| `tideCharm` | Tide Charm | rare | A small flat glass vial on a short cord, filled with layered blue-green liquid with a visible wave line across it, sealed with a smooth pale driftwood stopper. |
| `inkBrew` | Ink Brew | rare | A rounded bulbous glass bottle of deep near-black ink with a violet sheen at the surface, a fat cork stopper, and two small dark bubbles rising inside it. |
| `restShell` | Rest Shell | rare | A closed scallop shell in pale cream and blush pink, with a soft pearlescent glow escaping the seam where the two halves meet. |
| `sunPearl` | Sun Pearl | epic | A single large warm-golden pearl resting in a small open bronze cradle, glowing softly from within with a warm halo around it. |
| `moonPearl` | Moon Pearl | epic | A single large pale blue-white pearl resting in a small open silver cradle, glowing softly with a cool halo and a faint crescent shadow across its lower third. |
| `anchor` | Anchor | epic | A small stout ship's anchor in aged dark iron with a warm brass ring at the top and a short length of rope looped once through the ring. |

---

## 7. The single-object house block (solo runs)

For the 8 legendaries and for re-running any cell that came back empty. Same as §3 with the sheet
rules removed:

> A single toy accessory, rendered in 3D as a soft vinyl collectible figurine part. Smooth rounded
> forms, thick and chunky, gentle bevels, no sharp corners and no thin fragile detail. Satin-matte
> vinyl finish: one broad soft highlight along the top edge, a soft ambient-occlusion darkening
> underneath, and no mirror specular, no chrome, no glitter grain, no fabric weave. Soft even studio
> lighting from front-and-above, slightly to the left, with enough fill that nothing falls to pure
> black. Colours are saturated but slightly milky — candy, not neon. Straight-on front elevation at eye
> level: no perspective tilt, no three-quarter rotation, no foreshortening, object upright and
> left-right symmetrical unless the item says otherwise. The object floats completely alone on a fully
> transparent background — no ground plane, no cast shadow, no reflection, no stand, no pedestal, no
> hand, no head, no mannequin, no character wearing it, no packaging, no box, no label, no text, no
> watermark, no border, no colour swatch, no second view. One object only, centred, filling the frame
> with a small even margin. The silhouette must stay readable at 40 pixels wide. Output: 1024×1024 PNG
> with a transparent background.

Then the slot block from §4 (singular reading is fine) and the item's line from §6.

---

## 8. Splitting, and where the art lands

`apps/app/scripts/split-sprite-sheet.py` finds every blob of ink on the sheet, assigns each to the
nearest grid cell, unions the blobs that share a cell, and writes one tight-cropped `.webp` per name.
Layout decides the grouping; pixels decide the crop — which is why an object drawn off-centre still
lands in the right file, and why a part made of several pieces (three bubbles, six whiskers) stays one
sprite instead of becoming three.

```bash
# look before writing anything
python3 apps/app/scripts/split-sprite-sheet.py E1.png --rows 3 --cols 3 --ar 1.07 --names ... --dry-run
```

Flags worth knowing:

| Flag | What it does |
|---|---|
| `--pair` | also writes the mirrored `-r` twin of every `-l` sprite **the sheet did not draw itself** — so symmetric eyes and cheeks are mirrored automatically, while `shy` and `fierce` keep their hand-drawn right eyes |
| `--key magenta` | keys out a flat magenta background and despills the soft edge, for when transparency failed |
| `--ar R` | expected height ÷ width — one value for all, or a comma list matching `--names` (`-` skips one). Prints **WRONG SHAPE** for anything more than `--ar-tol` (default 22%) out, which is how a lens drawn as an egg gets caught by the run rather than by eye |
| `--width N` | resizes each sprite to N px wide (150 eyes · 100 cheeks · 250 mouths · 340 hats · 300 extras) |
| `--pad N` | keeps N transparent pixels around the ink; default 0, which is what the anchors expect |
| `--dry-run` | reports the cells and crops without writing |

A named cell that came back empty is printed as a **MISS** and makes the exit code non-zero — re-run
just that item solo from §6.

**Re-run, or rewrite?** Solo only helps when the *sheet* caused the problem: a cell that came back
empty, or a neighbour crowding it. If the solo reproduces the same result, the prompt is the bug and
re-rolling will never fix it — edit the item line instead. The tell is exact repetition.

The pattern that bites is asking for one element **in front of** another. "A large bubble rising in
front of the mouth" returns a bubble with a mouth hidden behind it; the model did as it was told.
Name the subject, make the extra small, and put it *clear of* the subject's edge — "a small note
floating just off its upper-right end, never overlapping it", which produced a clean Hum first time.

**And sometimes the answer is to cut the part.** That Bubble was the only mouth of twenty-one that
needed a *second object* to read at all, which is why every rewrite traded one fault for another: a
bubble big enough to see covers the mouth it came from, and one small enough not to reads as an
unrelated speck. Every other mouth is a single shape. When an item keeps fighting the format, the
format is usually right — Bubble became **Chirp**, a small open triangle, and the trouble went away.

**Then:** the files are already `.webp`, tight-cropped and correctly named, so they drop straight into
`apps/app/src/skins/deep/img/`. The glob picks them up — no import to add. Names the loader expects
(it throws `missing Inky part: …` on a miss):

- eyes `pt-eye-<id>-l.webp` / `pt-eye-<id>-r.webp`
- mouths `pt-mouth-<id>.webp`
- cheeks `pt-cheek-<id>-l.webp` / `pt-cheek-<id>-r.webp`
- hats `pt-hat-<id>.webp`
- extras `pt-cos-<id>.webp`
- optional nicer picker tile `pt-thumb-<same name>.webp`

### The tables that then need editing

| File | What to add |
|---|---|
| `skins/deep/parts.ts` | the id + display name in `EYE_PARTS` / `MOUTH_PARTS` / `CHEEK_PARTS` / `COSMETIC_PARTS`, or a row in `HATS` |
| `skins/deep/parts.ts` | `HATS` needs `w` (brim width as a fraction of the canvas) and `bottom` (where it seats) — **measure, don't guess**: his dome is 0.33 wide at y = 0.23, 0.57 at 0.27, 0.61 at 0.31 |
| `skins/deep/parts.ts` | `MOUTH_W` for every new mouth — seed by equal ink area against `smile` (0.1914), then nudge |
| `skins/deep/parts.ts` | `CHEEK_W_BY_ID` for every new cheek — seed off `gold` (0.0938) |
| `skins/deep/parts.ts` | `cosmeticLayer()` — a new extra that is not glasses/eyepatch/moustache falls into the lipstick branch and gets sized to the mouth. Anything eye-worn needs its own case |
| `skins/deep/glimmers.ts` | one line per item in `PRICES` — **this is what makes it pullable and what sets its rarity** |
| `skins/deep/refine.ts` | ⚠ `slotOf()` hard-codes the four extras by name and treats **every other bare key as a hat**. All 25 new extras must be added there or they will refine the Hat slot |
| `skins/deep/useInkyLook.ts` | for a colourway: a row in `COLORWAYS` (id, name, sprite, swatch, `lid` pair) and a derived render |
| `skins/deep/prize.ts` | for potions: they currently return `thumb: ""`, so give the eight bottles a thumb |

Tests that will fail until the tables agree: `parts.test.ts`, `glimmers.test.ts`, `banners.test.ts`
(it asserts `PITY_AT` sits below the smallest banner, and that the two pools partition `PRICES`).

---

## 9. Three things that break at 148 cards

Worth ruling on **before** commissioning the art, because each changes what to draw.

**9.1 The featured strip renders every epic-or-better key.** `crown()` returns legendary + epic
unsliced and `HatcheryDoor.tsx` maps the lot into `.hxb-featured`. That is 8 per banner today; after
this it is **31 on the Crest and 28 on the Curio**. The strip needs a slice (six or so) or a scroll
container before the art lands.

**9.2 The drop weights were tuned for a 20-part banner.** The comment in `gacha.ts` says so
explicitly — 7% legendary was chosen *because* a smaller number would mean the pool exhausts before
the tier ever rolls. Against a 76-part Crest holding 13 legendaries that pressure is gone, so a rarer
legendary rate is defensible now and would make the top of the ladder feel like the top. `PITY_AT`
(12) stays valid either way; it only has to sit below the smallest banner.

**9.3 One extra at a time.** `cosmetic` is a single slot, so a player wears glasses *or* a moustache,
never both. With 29 extras that gets much more visible. If a second slot is ever wanted, splitting
eye-worn from mouth-worn is the natural cut, and the "Sits on" column in §6.5 is already that split.

**9.4 The pacing checks out — no price change needed.** A perfect day pays exactly one draw:
`DAY_CAP` 50 + `OPEN_REWARD` 20 + three quests at 20 = **130 = `PULL_COST`**. About **1 draw in 5** is
a potion (fold `WEIGHTS` against `BOOST_SHARE`: 20.5%), so 148 accessories needs roughly **186
accessory-bearing draws** — six months of perfect days, a year or more of ordinary ones. Against
today's 39, which a daily player clears in about two months.
