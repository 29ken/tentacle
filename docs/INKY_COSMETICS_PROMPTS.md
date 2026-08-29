# Inky cosmetics — image-generation prompt sheet

**What this is.** Everything ChatGPT needs to draw the next **109 cosmetics** for the Deep skin's
Hatchery, plus the 8 potion bottles that currently have no art at all. It is written to be
copy-pasted: one **house style block** (§2), one **slot block** per kind of part (§3), and then one
**item line** per cosmetic (§5). A finished prompt is always

```
[house style block] + [slot block] + [item line]
```

Nothing here changes code. §6 lists exactly which tables have to be edited once the art exists, and
§7 flags three things that break at this scale and should be decided before the art is commissioned.

---

## 1. Why this many

The Hatchery is a shuffled deck: `PULL_COST` is 130 glimmers a draw, and today the whole deck is
**39 accessories + 8 potions**. A player who practises daily draws it out in a few months and then
the door has nothing left to say. The expansion below takes the deck to **148 accessories**, split
so the two banners stay balanced:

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

The banner split is **derived, never listed** (`banners.ts` → `bannerOf`): eyes and cheeks and hats
are Crest, everything else is Curio. Price a part and it is pullable — that is the whole
registration step.

**Rarity is also derived, from price** (`gacha.ts` → `rarityOf`), so the price column in §5 is not
decoration — it is what decides which shelf a thing sits on:

| Price | Rarity |
|---|---|
| ≤ 20 | common |
| 21–35 | rare |
| 36–50 | epic |
| > 50 | legendary |

---

## 2. The house style block

Paste this **once at the top of every prompt**. It is written from the existing art
(`apps/app/src/skins/deep/img/`), not invented.

> A single toy accessory, rendered in 3D as a soft vinyl collectible figurine part. Smooth rounded
> forms, thick and chunky, gentle bevels, no sharp corners and no thin fragile detail. Satin-matte
> vinyl finish: one broad soft highlight along the top edge, a soft ambient-occlusion darkening
> underneath, and no mirror specular, no chrome, no glitter grain, no fabric weave. Soft even studio
> lighting from front-and-above, slightly to the left, with enough fill that nothing falls to pure
> black. Colours are saturated but slightly milky — candy, not neon. Straight-on front elevation at
> eye level: no perspective tilt, no three-quarter rotation, no foreshortening, object upright and
> left-right symmetrical unless the item says otherwise. The object floats completely alone on a
> fully transparent background — no ground plane, no cast shadow, no reflection, no stand, no
> pedestal, no hand, no head, no mannequin, no character wearing it, no packaging, no box, no label,
> no text, no watermark, no border, no colour swatch, no second view. One object only, centred,
> filling the frame with a small even margin. The silhouette must stay readable at 40 pixels wide.
> Output: 1024×1024 PNG with a transparent background.

**Attach reference images.** Every generation goes much closer with 2–3 of the shipped sprites
attached and the line *"match the material, lighting and level of detail of these"*. Use:

- `apps/app/src/skins/deep/img/pt-hat-crown.webp` — the material and lighting reference
- `apps/app/src/skins/deep/img/pt-hat-straw.webp` — how much surface detail is allowed
- `apps/app/src/skins/deep/img/pt-eye-star-l.webp` — the face-part vocabulary
- `apps/app/src/skins/deep/img/blk-0.webp` — Inky himself, for anything that has to sit on him

**If transparency comes back wrong**, re-run with: *"If a transparent background is not possible,
render the object on a perfectly flat, evenly lit pure magenta background (#FF00FF) with no
gradient, no vignette and no shadow touching the background."* Magenta keys cleanly off the white,
black and gold that dominate this art; white does not.

---

## 3. The slot blocks

Paste the one that matches the item, after the house style block.

### 3.1 Eyes — `pt-eye-<id>-l.webp` / `pt-eye-<id>-r.webp`

> The object is **one eye of a toy character**: an upright egg-shaped white vinyl lens, very slightly
> domed, with a thin soft grey rim shadow around its outer edge, and the expression painted flat onto
> its front face in matte black. The white lens shape is identical for every eye in the set and never
> changes — only the painted mark on it changes. No eyelashes, no eyebrows, no skin, no socket, no
> face around it. Seen dead-on, filling the frame. This is the **left** eye (the viewer's left).

Then the item line. **Every eye is two files.** For a symmetric eye, generate the left and mirror it
horizontally for `-r`. For an asymmetric eye (marked ▸ in §5.1) generate both, and append to the
right-hand run: *"…and now the matching **right** eye of the same pair"* plus that item's right-eye
clause.

Reference proportions: shipped eyes are ~141 × 151 px, aspect ≈ 1.077 tall.

### 3.2 Mouths — `pt-mouth-<id>.webp`

> The object is **one mouth of a toy character**: a raised white vinyl lip shape, softly domed with a
> thin rim shadow, enclosing a matte-black opening. Where the mouth is closed, it is a solid white
> vinyl bar or curve with no black at all. No teeth unless the item asks for them, no lips colour, no
> chin, no face around it. Seen dead-on, filling the frame, left-right symmetrical unless the item
> says otherwise.

Reference proportions: shipped mouths run 240 × 120 px for a wide one, ~120 × 140 for a tall one.
Keep the **ink area** roughly constant across the set — a mouth twice as tall should be about half as
wide, or it will read as a different size on his face.

### 3.3 Cheeks — `pt-cheek-<id>-l.webp` / `pt-cheek-<id>-r.webp`

> The object is **one small painted cheek mark** for a toy character: a flat or barely-domed mark
> sitting on nothing, with soft edges, as if painted onto vinyl. It is tiny and simple — three or four
> elements at most, no outline, no background disc, no face. Seen dead-on, filling the frame. This is
> the **left** cheek (the viewer's left).

Two files again, mirrored, same rule as the eyes. Shipped cheeks run 48–92 px — these are the
smallest things in the set, so the shape has to survive being 20 px on a phone.

### 3.4 Hats — `pt-hat-<id>.webp`

> The object is **one hat or headpiece** for a toy character, seen straight on from the front as it
> would be worn — the front elevation only, with the underside of the brim just visible if the item
> has a brim. It must read as a hollow wearable with an open bottom, not a solid closed lump: the
> lower edge of the hat is where a head would go in, so it is left open and unfinished, and the very
> bottom of the frame is where it meets the head. No head, no hair, no ears, no chin strap on a
> figure. Chunky toy proportions, wide enough to sit on a big round head.

**The seat matters more than the shape.** Inky's dome is 0.33 of the canvas wide at y = 0.23, 0.57
at y = 0.27 and 0.61 at y = 0.31. A hat that sits low needs a brim near the dome's width *there* or
it perches like a prop. So say which it is in the item line: *"a wide brim that would rest across the
whole top of a large round head"* vs *"a narrow cone that would perch on the crown"*. Shipped hats
run 178–346 px wide.

### 3.5 Extras — `pt-cos-<id>.webp`

> The object is **one small accessory worn on the face** of a toy character. It is a physical object —
> vinyl, metal, cloth — not a painted mark, so it has real thickness, a soft top highlight and a soft
> shadow under its lower edge. Seen dead-on from the front. No face, no head, no ears, no strap
> disappearing behind anything. Anything that would be held or clipped shows only the part that is
> visible from the front.

Two placement notes worth putting in the item line, because the code positions these blind:

- an item that sits over the **eyes** is drawn across the full eye span — about 2.4× the width of one
  eye, centred (glasses, masks, visors);
- an item that sits at or over the **mouth** is drawn about the width of a mouth (moustache,
  lipstick, lollipop, whiskers) and must not be so tall it reaches the eyes.

### 3.6 Colourways — reference renders, not sprites

**Read this before generating any colour.** A colourway is *not* a shipped image. All nine existing
colours come off **one master render** and are produced by a per-colour luminance curve learned from
a real photograph of that colour of vinyl — that is why every colour is identical to the pixel in
silhouette and why changing colour never moves him (see the header of `useInkyLook.ts`).

So a generated colour render is **reference material**: it supplies the *colour mapping* (what this
vinyl does from its deepest shadow to its brightest highlight) and nothing else. The pose does not
have to match — it will not, and it does not matter. What matters is that the render shows the full
tonal range of that material on a rounded form.

> A whole small toy octopus figurine made of **[MATERIAL]** vinyl, seen straight on from the front: a
> big smooth round dome-shaped head and eight short thick rounded tentacles splayed under it, no face
> painted on it at all — a blank unpainted figure. Soft studio lighting from front-and-above so the
> full tonal range of the material is visible in one image: deep shadow at the lower edges, mid-tone
> across the body, and a broad soft highlight across the top of the dome. Transparent background, no
> shadow, no ground.

Substitute `[MATERIAL]` from the item line in §5.6.

---

## 4. Two fully assembled examples

So the shape is unambiguous.

**Example A — the Wizard hat (`pt-hat-wizard.webp`, 40 glimmers, epic, Crest):**

> A single toy accessory, rendered in 3D as a soft vinyl collectible figurine part. Smooth rounded
> forms, thick and chunky, gentle bevels, no sharp corners and no thin fragile detail. Satin-matte
> vinyl finish: one broad soft highlight along the top edge, a soft ambient-occlusion darkening
> underneath, and no mirror specular, no chrome, no glitter grain, no fabric weave. Soft even studio
> lighting from front-and-above, slightly to the left, with enough fill that nothing falls to pure
> black. Colours are saturated but slightly milky — candy, not neon. Straight-on front elevation at
> eye level: no perspective tilt, no three-quarter rotation, no foreshortening, object upright and
> left-right symmetrical unless the item says otherwise. The object floats completely alone on a fully
> transparent background — no ground plane, no cast shadow, no reflection, no stand, no pedestal, no
> hand, no head, no mannequin, no character wearing it, no packaging, no box, no label, no text, no
> watermark, no border, no colour swatch, no second view. One object only, centred, filling the frame
> with a small even margin. The silhouette must stay readable at 40 pixels wide. Output: 1024×1024 PNG
> with a transparent background.
>
> The object is one hat or headpiece for a toy character, seen straight on from the front as it would
> be worn — the front elevation only, with the underside of the brim just visible if the item has a
> brim. It must read as a hollow wearable with an open bottom, not a solid closed lump: the lower edge
> of the hat is where a head would go in, so it is left open and unfinished, and the very bottom of
> the frame is where it meets the head. No head, no hair, no ears, no chin strap on a figure. Chunky
> toy proportions, wide enough to sit on a big round head.
>
> **A wizard's hat: a tall soft cone in deep indigo-violet that leans and slumps a little to one side
> at the tip, with a wide soft circular brim that would rest across the whole top of a large round
> head. Three small flat gold stars and one small gold crescent moon painted on the cone. No buckle,
> no band, no face.**

**Example B — the Heart eyes (`pt-eye-heart-l.webp` + mirrored `-r`, 30 glimmers, rare, Crest):**

> [house style block] …
>
> The object is one eye of a toy character: an upright egg-shaped white vinyl lens, very slightly
> domed, with a thin soft grey rim shadow around its outer edge, and the expression painted flat onto
> its front face in matte black. The white lens shape is identical for every eye in the set and never
> changes — only the painted mark on it changes. No eyelashes, no eyebrows, no skin, no socket, no
> face around it. Seen dead-on, filling the frame. This is the left eye (the viewer's left).
>
> **The painted mark is one large soft-cornered heart in place of the pupil, filling most of the lens,
> in a deep warm rose-pink rather than black, with one small round white catchlight dot inside its
> upper-left lobe.**

---

## 5. The catalogue — 109 item lines

Each row: **file id · display name · price · rarity**, then the clause to paste after the slot block.

### 5.1 Eyes — 16 new · Crest · key `eye:<id>`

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
2. **shy** ▸ *asymmetric* — The painted mark is a round matte-black pupil, smaller than usual, pushed hard toward the **inner** edge of the lens (the right side of this left eye) and slightly low, as if glancing away, with one small white catchlight. *Right-eye clause:* the same pupil pushed hard toward the **left** side of the lens.
3. **squint** — The painted mark is a narrow horizontal matte-black slit with softly rounded ends, about two-thirds the lens width, sitting at the vertical centre — a suspicious half-closed eye. A very slight downward tilt at the outer end.
4. **dizzy** — The painted mark is a matte-black spiral of two and a half turns filling most of the lens, drawn with an even thick line and a rounded outer tail, centred.
5. **bright** — The painted mark is an oversized round matte-black pupil filling most of the lens, with two white catchlight dots — one large in the upper left, one small in the lower right.
6. **teary** — The painted mark is a normal round matte-black pupil with a large white catchlight, and a single translucent pale-blue teardrop welling at the bottom edge of the lens, softly glossy and about a quarter of the lens height.
7. **fierce** ▸ *asymmetric* — The painted mark is a round matte-black pupil with a thick matte-black angled brow bar across the top of the lens, sloping **down toward the inner edge** (down to the right on this left eye) — a determined scowl. *Right-eye clause:* the brow bar slopes down to the left.
8. **pixel** — The painted mark is a chunky 8-bit videogame pupil: one solid matte-black square block, hard-edged with no anti-aliasing, occupying the centre of the lens, with one smaller white square notched out of its upper-left corner.
9. **heart** — The painted mark is one large soft-cornered heart in place of the pupil, filling most of the lens, in deep warm rose-pink rather than black, with one small round white catchlight dot in its upper-left lobe.
10. **moon** — The painted mark is a thick crescent moon in place of the pupil, horns pointing up, in matte black, filling most of the lens, with one tiny white four-point star sparkle beside its upper horn.
11. **clef** — The painted mark is a treble clef in place of the pupil, simplified into a thick smooth toy shape with rounded ends, in matte black, standing upright and filling the height of the lens.
12. **goldleaf** — The painted mark is a round pupil made of brushed metallic gold leaf, warm and slightly uneven with a hint of hammered facets, ringed by a thin darker gold outline, with a soft warm highlight in the upper left.
13. **prism** — The painted mark is a round pupil built from four concentric rings in rainbow order from the outside in — red, amber, teal, violet — flat and matte with a black dot at the very centre and one white catchlight.
14. **nacre** — The painted mark is a round pupil made of mother-of-pearl: a soft pearlescent iridescent surface shifting between pale pink, mint and lilac in smooth swirled bands, with a bright soft white bloom in the upper left.
15. **lantern** — The painted mark is a glowing deep-sea anglerfish lure in place of the pupil: a small bright warm-yellow orb with a soft outward glow bleeding onto the white lens around it, a slightly darker amber core, and one thin curved stalk arcing up from it.
16. **galaxy** — The painted mark is a round pupil filled with a deep indigo-and-violet nebula, a soft milky band running diagonally across it, and five or six tiny white stars scattered inside. Rim it with a thin darker indigo edge so it still reads as a pupil.

### 5.2 Mouths — 14 new · Curio · key `mouth:<id>`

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
| 13 | `bubble` | Bubble | 35 | rare |
| 14 | `gleam` | Gleam | 40 | epic |

1. **cat** — A closed cat mouth: two soft white vinyl arcs meeting at a raised point in the centre, making a wide flattened "w" that curves up at both outer ends. Solid white, no black opening at all.
2. **pout** — A small closed mouth pushed forward: a short white vinyl bar with a slight downward bow, and a thicker rounded lower lip below it. No black opening. Narrow — about half the width of a smile.
3. **frown** — A closed downturned mouth: one white vinyl arc curving downward with rounded thick ends, solid white, no black opening. About the width of a smile.
4. **bite** — A straight closed mouth with the lower lip tucked under: a flat white vinyl bar, slightly thicker on its left half than its right, ends rounded, no black opening. Wide and flat.
5. **gasp** — A small tall surprised mouth: a raised white vinyl ring shaped like an upright oval, enclosing a matte-black opening. Taller than it is wide.
6. **tooth** — A wide open grin: a raised white vinyl lip ring around a matte-black opening, with one single chunky white square tooth hanging down from the upper lip, slightly off-centre to the left.
7. **laugh** — A big wide-open laughing mouth: a raised white vinyl lip ring around a large matte-black opening that is widest at the top and rounds off at the bottom, with a soft rounded dusty-rose tongue filling the lower third of the opening.
8. **whistle** — A tiny pursed mouth: a small raised white vinyl ring, almost circular, enclosing a small matte-black hole, with the lip thicker all the way round than a normal mouth. Very small — a quarter the width of a smile.
9. **kiss** — Puckered lips seen head on: a soft white vinyl shape like a rounded heart lying on its side, pinched at the centre, with a small matte-black slit across the middle. Slightly narrower than a smile.
10. **sing** — An opera mouth: a tall rounded white vinyl ring, egg-shaped and vertical, enclosing a deep matte-black opening, with a soft dusty-rose tongue just visible at the very bottom. Clearly taller than wide.
11. **fangs** — A wide grin: a raised white vinyl lip ring around a matte-black opening, with two small pointed white fangs hanging down from the upper lip, evenly spaced left and right of centre.
12. **hum** — A closed contented smile: one thick white vinyl arc curving gently upward, and a small flat matte-black eighth note floating just off its upper-right end, tilted slightly. The note is part of the same piece.
13. **bubble** — A small closed white vinyl smile with a large translucent pale bubble blown from its centre, the bubble rising above and in front of the mouth, glassy with a soft white rim highlight and a faint pink-blue iridescence, and see-through in the middle.
14. **gleam** — A confident wide grin: a raised white vinyl lip ring around a matte-black opening, a row of three chunky white teeth along the top, and a small four-point white star sparkle sitting on the leftmost tooth.

### 5.3 Cheeks — 12 new · Crest · key `cheek:<id>`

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
3. **stars** — Three small five-point stars in warm amber-gold with softly rounded points, different sizes, scattered in a loose triangle. Flat matte, no outline.
4. **stripes** — Two short thick painted warpaint stripes side by side, running diagonally down and outward, in deep teal, with soft slightly ragged brush-like ends.
5. **teardrop** — One single painted teardrop in deep translucent blue, narrow at the top and round at the bottom, with a small white highlight near its top. Simple and clean.
6. **scales** — A small patch of five or six overlapping fish scales in soft blue-green, arranged in two staggered rows, each scale a rounded arc with a slightly lighter edge. The patch fades softly at its outer boundary.
7. **spots** — Three irregular leopard spots in warm dark amber, each a soft blobby ring with a slightly darker centre, of different sizes and loosely clustered.
8. **reef** — Three tiny flecks of branching coral in warm salmon-pink and pale orange, like miniature branching twigs, of different sizes and pointing outward from the cluster.
9. **notes** — Two small flat matte-black music notes — one eighth note, one beamed pair — of different sizes, tilted apart, as if drifting upward.
10. **circuit** — Three small glowing dots in bright cyan connected by two thin straight cyan lines, like a constellation or a circuit trace, with a soft glow bleeding a little way around each dot.
11. **pearl** — One single small pearl, perfectly round, pearlescent white with a soft pink-and-mint iridescent sheen and one bright white catchlight in the upper left. It is a physical bead, so it has a soft shadow underneath it.
12. **rune** — One small glowing sigil: a simple angular symbol of four straight strokes in bright pale teal, drawn with even glowing lines, with a soft outward glow and a fainter circular halo behind it.

### 5.4 Hats — 28 new · Crest · key `<id>` (bare)

| # | id | Name | Price | Rarity |
|---|---|---|---:|---|
| 1 | `bandana` | Bandana | 20 | common |
| 2 | `bow` | Bow | 20 | common |
| 3 | `visor` | Visor | 25 | rare |
| 4 | `cap` | Cap | 25 | rare |
| 5 | `beret` | Beret | 25 | rare |
| 6 | `bucket` | Bucket Hat | 30 | rare |
| 7 | `earmuffs` | Earmuffs | 30 | rare |
| 8 | `catears` | Cat Ears | 30 | rare |
| 9 | `propeller` | Propeller Cap | 35 | rare |
| 10 | `ushanka` | Ushanka | 35 | rare |
| 11 | `chef` | Chef's Hat | 35 | rare |
| 12 | `finhat` | Shark Fin | 35 | rare |
| 13 | `mushroom` | Mushroom Cap | 40 | epic |
| 14 | `wizard` | Wizard Hat | 40 | epic |
| 15 | `cowboy` | Cowboy Hat | 40 | epic |
| 16 | `mortarboard` | Mortarboard | 40 | epic |
| 17 | `santa` | Santa Hat | 45 | epic |
| 18 | `tricorn` | Tricorn | 45 | epic |
| 19 | `antlers` | Antlers | 45 | epic |
| 20 | `laurel` | Laurel | 45 | epic |
| 21 | `knight` | Knight's Helm | 50 | epic |
| 22 | `halo` | Halo | 50 | epic |
| 23 | `nautilus` | Nautilus | 55 | legendary |
| 24 | `anemone` | Anemone | 55 | legendary |
| 25 | `wig` | Maestro Wig | 60 | legendary |
| 26 | `jellyhat` | Jelly Crown | 60 | legendary |
| 27 | `metronome` | Metronome | 65 | legendary |
| 28 | `diver` | Diving Helm | 70 | legendary |

1. **bandana** — A folded cloth bandana tied across the top of a head: a wide low band of deep red vinyl with a soft white polka-dot pattern, a small knot at the right side with two short tails hanging from it. Wide — it would sit low across the whole top of a large round head.
2. **bow** — One large soft ribbon bow: two rounded loops and two short tails, in glossy warm pink with a small knot at the centre. Narrow — it would perch on the crown, not wrap the head.
3. **visor** — A sun visor: a wide curved brim in bright translucent green with a narrow soft white headband above it, open at the top where the crown of the head shows through. Wide brim, sitting low.
4. **cap** — A baseball cap worn forwards: a rounded six-panel crown in navy blue with a small button on top and a curved brim projecting toward the viewer, its underside a slightly darker shade. Medium width, sitting low.
5. **beret** — A soft artist's beret: a flat round disc of deep crimson felt slouching down to one side, with a small stub in the centre top and a thin darker band around its lower edge. Medium width, tilted to the left.
6. **bucket** — A bucket hat: a soft flat-topped cylinder in sandy khaki with a wide downward-sloping brim all the way round, and two small stitched eyelets on the side. Wide and low.
7. **earmuffs** — A pair of fluffy earmuffs: two large round soft cream-coloured pads joined by a thin padded band that arcs over the top. Deliberately **wider than the head** — the pads have to reach out to either side. The band is thin so most of the head shows between the pads.
8. **catears** — A pair of cat ears on a thin headband: two soft rounded triangular ears in dark grey vinyl with dusty-pink inner triangles, spaced well apart, joined by a very thin dark band that arcs shallowly between them. Wide spacing, low profile.
9. **propeller** — A beanie propeller cap: a small round multicoloured panelled cap in red, yellow, blue and green with a tiny stem on top carrying a two-blade propeller in bright yellow, seen face-on and horizontal. Medium width.
10. **ushanka** — A Russian fur hat: a rounded crown in dark grey-blue with a thick pale cream fur band across the front and two fur ear flaps folded up at the sides. Wide and low.
11. **chef** — A chef's toque: a tall soft white pleated cylinder puffing outward at the top, with a smooth firm white band around its base. Narrow base, sitting on the crown.
12. **finhat** — A shark fin cap: a single large triangular dorsal fin in slate grey with a pale underside, curving slightly backward, mounted on a low thin grey band. Narrow — the fin perches on the crown.
13. **mushroom** — A mushroom cap worn as a hat: a wide domed cap in warm red with soft round cream spots, its underside showing pale cream gills just at the rim. Wide and low, sitting across the whole top of the head.
14. **wizard** — A tall soft cone in deep indigo-violet that leans and slumps a little to one side at the tip, with a wide soft circular brim that would rest across the whole top of a large round head. Three small flat gold stars and one small gold crescent moon painted on the cone. No buckle, no band.
15. **cowboy** — A cowboy hat: a tall creased crown in warm tan with a pinched front, and a wide brim curling up sharply at both sides, with a thin dark brown band around the base. Wide.
16. **mortarboard** — A graduation cap: a flat square board in matte black sitting on a shallow round skullcap, with a gold button at the centre and a gold tassel hanging down over the right side. Wide flat board.
17. **santa** — A Santa hat: a soft red cone flopping over to the right with a big fluffy white pompom at its tip, and a thick white fur band around the base. Medium-wide base.
18. **tricorn** — A pirate tricorn: a black three-cornered hat with the brim turned up on all sides, a gold rope edge along the brim and a small white skull painted on the front. Wide.
19. **antlers** — A pair of deer antlers on a thin band: two branching antlers in warm pale bone-beige, each with three rounded tines, curving up and outward, joined by a very thin brown band that arcs shallowly between them. Very wide spread, low profile.
20. **laurel** — A laurel wreath: two curved sprays of rounded golden leaves meeting at the front with a small gold clasp, forming an open circlet with nothing across the top. Wide and very low — it would sit around the head, not on it.
21. **knight** — A knight's helm: a rounded steel-grey helmet with a raised visor showing a dark horizontal eye slit, a vertical ridge down the centre of the face, and a short crimson plume rising from the top. Matte brushed metal, not chrome. Medium-wide, sitting low.
22. **halo** — A halo: a single flat ring of warm glowing gold, seen face-on as a slightly squashed ellipse, floating with nothing holding it up, with a soft warm glow around it and a faintly translucent lower edge. Narrow — it hovers above the crown.
23. **nautilus** — A nautilus shell worn as a hat: a spiral chambered shell seen from the side with its coil facing the viewer, in cream and warm russet stripes, softly pearlescent inside the opening. Medium width, sitting on the crown.
24. **anemone** — A sea anemone worn as a hat: a dense cluster of soft rounded tentacles in dusty coral-pink with pale glowing tips, rising and splaying outward, on a short thick stalk base. Wide and soft, sitting across the top of the head.
25. **wig** — A baroque powdered maestro's wig: a full head of tightly rolled pale grey-white curls, with a stack of two horizontal roll curls above each ear and a low centre parting, gathered into a small black ribbon-tied tail at the back just visible at the sides. Very wide — it wraps the whole head.
26. **jellyhat** — A live jellyfish worn as a crown: a translucent domed bell in pale violet-blue with a soft internal glow and faint radial lines, and four or five short frilled tentacles hanging from its rim. See-through enough that the light passes through the dome. Medium-wide, sitting low so the tentacles hang beside the head.
27. **metronome** — A wind-up metronome worn as a hat: a small wooden pyramid case in warm mahogany with a brass pendulum rod standing upright inside an open front slot, a brass sliding weight two-thirds of the way up, and a small brass finial on top. Narrow — it perches on the crown.
28. **diver** — A brass deep-sea diving helmet: a heavy round helmet in warm aged brass with a large circular front porthole ringed with rivets, two smaller round side ports, and a broad bolted collar at the bottom. The porthole glass is dark green and reflective enough to read as glass but you cannot see a face through it. Wide and heavy, sitting low over the whole head.

### 5.5 Extras — 25 new · Curio · key `<id>` (bare)

| # | id | Name | Price | Rarity | Sits on |
|---|---|---|---:|---|---|
| 1 | `bandaid` | Plaster | 20 | common | cheek |
| 2 | `scar` | Scar | 20 | common | eye |
| 3 | `sweat` | Sweat Drop | 20 | common | brow |
| 4 | `clownnose` | Clown Nose | 20 | common | centre |
| 5 | `goatee` | Goatee | 25 | rare | mouth |
| 6 | `whiskers` | Whiskers | 25 | rare | mouth |
| 7 | `warpaint` | War Paint | 25 | rare | eye |
| 8 | `pacifier` | Pacifier | 25 | rare | mouth |
| 9 | `tears` | Tears | 25 | rare | eye |
| 10 | `monocle` | Monocle | 30 | rare | eye |
| 11 | `beard` | Beard | 30 | rare | mouth |
| 12 | `lolly` | Lollipop | 30 | rare | mouth |
| 13 | `tattoo` | Note Tattoo | 30 | rare | eye |
| 14 | `shades` | Shades | 35 | rare | eye |
| 15 | `bandit` | Bandit Mask | 35 | rare | eye |
| 16 | `sleepmask` | Sleep Mask | 35 | rare | eye |
| 17 | `pipe` | Bubble Pipe | 35 | rare | mouth |
| 18 | `starshades` | Star Shades | 40 | epic | eye |
| 19 | `domino` | Masquerade | 40 | epic | eye |
| 20 | `groucho` | Disguise | 45 | epic | eye |
| 21 | `snorkel` | Snorkel | 45 | epic | eye |
| 22 | `vrvisor` | Deep Visor | 50 | epic | eye |
| 23 | `goldchain` | Gold Chain | 50 | epic | mouth |
| 24 | `scanner` | Scanner | 55 | legendary | eye |
| 25 | `tinyviolin` | Tiny Violin | 70 | legendary | mouth |

1. **bandaid** — One small adhesive plaster, in warm pale beige with a lighter rectangular pad in the centre and two rows of tiny holes, lying flat and tilted about 20° from horizontal. Mouth-width, thin.
2. **scar** — A small stitched scar: one short vertical dark line with three short cross-stitches across it, in muted plum, sitting over one eye. Drawn across the full eye span, offset so it lands over the right eye only.
3. **sweat** — One large anime-style sweat drop: a translucent pale-blue teardrop, round at the bottom and pointed at the top, glossy with a white rim highlight and a see-through centre. Small, sits above and to one side.
4. **clownnose** — One round clown nose: a perfect glossy sphere in bright vermilion red with a soft white catchlight in the upper left. Small, mouth-width, and it has real depth — it sticks out.
5. **goatee** — A small pointed goatee: a soft tuft of dark charcoal hair below the mouth, wider at the top and tapering to a rounded point, with a thin matching moustache line above it. Drawn about the width of a mouth.
6. **whiskers** — Six thin cat whiskers, three sweeping out to each side from a central gap, in soft cream-white with slightly tapered ends and a gentle upward curve. Drawn about twice the width of a mouth, and very flat — it must not reach up toward the eyes.
7. **warpaint** — A single wide painted band across the face at eye level, in deep teal with slightly ragged brushed edges, wider than the eye span and tapering at both ends.
8. **pacifier** — A baby's pacifier: a round pale-pink shield with a small ring handle standing out from its centre, and a soft cream rubber teat just visible at the bottom. Mouth-width.
9. **tears** — Two streaming tears: two translucent pale-blue ribbons of water running straight down, each starting narrow and widening slightly, glossy with white rim highlights, spaced the width of two eyes apart. Drawn across the full eye span and taller than it is wide.
10. **monocle** — A monocle: one circular lens in pale translucent glass ringed with a thick warm gold frame, with a short gold chain hanging from its lower-right edge in a loose curve. Drawn across the eye span but weighted so the lens sits over the right eye.
11. **beard** — A full rounded beard: a broad soft mass of dark charcoal hair covering the lower face, curved along the top where it meets the cheeks, tapering to a soft rounded point at the bottom, with a matching moustache across the top. Drawn about the width of a mouth and clearly taller than it is wide.
12. **lolly** — A round swirl lollipop held in the mouth: a flat disc with a red-and-white spiral, glossy with a soft white highlight, on a short white paper stick angling down and to the right. Mouth-width.
13. **tattoo** — A small flat music-note tattoo inked across the bridge between the eyes: one beamed pair of eighth notes in soft matte indigo, tilted, with two tiny dots beside it. Drawn across the eye span, narrow and low.
14. **shades** — A pair of sunglasses: two wide rounded rectangular lenses in near-black smoked glass with a slight blue sheen, joined by a short flat bridge, with thick matte-black frames and short arms turning back at the outer corners. Drawn across the full eye span.
15. **bandit** — A bandit's eye mask: a single wide band of matte black cloth across the eyes with two rounded eye holes cut out of it and softly waved upper and lower edges, tapering at both ends. Drawn across the full eye span.
16. **sleepmask** — A sleep mask pushed over the eyes: a soft rounded band of deep violet satin with a lighter piped edge, two small closed-eye arcs stitched onto it in cream thread, and a thin elastic strap disappearing at both ends. Drawn across the full eye span.
17. **pipe** — A bubble pipe: a small pale-cream bowl on a short curved stem angling down to the left, with three small translucent bubbles floating up and to the right of the bowl. Mouth-width.
18. **starshades** — A pair of novelty sunglasses with five-point star-shaped lenses: two chunky rounded stars in translucent rose-pink glass, joined by a short gold bridge, with thin gold frames tracing each star's outline. Drawn across the full eye span.
19. **domino** — A masquerade mask: a scalloped eye mask in deep violet with a soft gold filigree scroll pattern along its upper edge, two almond eye holes, and three tiny gold beads at each outer corner. Drawn across the full eye span.
20. **groucho** — A novelty disguise: thick black-framed round glasses with clear lenses, a large soft bulbous flesh-pink nose hanging beneath the bridge, and a wide bushy black moustache below the nose. One connected object. Drawn across the full eye span and taller than the other eyewear.
21. **snorkel** — A diving mask and snorkel: a rounded rectangular mask with a single pale blue-tinted glass front and a soft black rubber skirt, with a bright yellow snorkel tube running up the left side and curving forward at the top. Drawn across the full eye span, and asymmetric — the tube is on the left only.
22. **vrvisor** — A deep-sea visor: a single wraparound band with a smooth curved dark glass front, a thin bright cyan light strip running along its lower edge, and matte slate-grey housings at each end. Drawn across the full eye span.
23. **goldchain** — A short gold chain across the lower face: two rows of chunky rounded gold links swagging in a shallow curve, with a small round gold medallion hanging at the centre of the lower row. Drawn about the width of a mouth and clearly wider than it is tall.
24. **scanner** — A single scanning eyepiece over one eye: a chunky matte-charcoal housing with a glowing cyan lens ring, a thin bright cyan beam of light fanning out horizontally from it, and two small brass adjustment dials on its side. Drawn across the eye span, weighted so the eyepiece sits over the right eye, and asymmetric.
25. **tinyviolin** — A tiny violin tucked under the chin: a small warm-amber violin body seen face-on and slightly angled, with a dark ebony fingerboard rising to the left, two f-holes, a small bridge and four strings, and a slender bow crossing behind it at a diagonal. Drawn about one and a half times the width of a mouth. This one is deliberately asymmetric — the scroll points up and to the left.

### 5.6 Colourways — 14 new · Curio · key `color:<id>`

Read §3.6 first: these are **reference renders used to learn a colour curve**, not shipped sprites.
Substitute the material text into the §3.6 block.

| # | id | Name | Price | Rarity | `[MATERIAL]` |
|---|---|---|---:|---|---|
| 1 | `sand` | Sand | 35 | rare | warm pale sandy-beige matte |
| 2 | `mint` | Mint | 35 | rare | soft pale mint-green satin |
| 3 | `sky` | Sky | 35 | rare | bright pale sky-blue satin |
| 4 | `bubblegum` | Bubblegum | 40 | epic | bright bubblegum-pink glossy |
| 5 | `lemon` | Lemon | 40 | epic | warm lemon-yellow satin |
| 6 | `cobalt` | Cobalt | 40 | epic | deep saturated cobalt-blue satin |
| 7 | `plum` | Plum | 45 | epic | deep rich plum-purple satin |
| 8 | `ivory` | Ivory | 45 | epic | warm off-white ivory matte |
| 9 | `copper` | Copper | 50 | epic | brushed warm copper metal (soft satin metal, not mirror chrome) |
| 10 | `ember` | Ember | 55 | legendary | dark charcoal with a warm orange internal glow bleeding through from within, brightest at the lower edges |
| 11 | `silver` | Silver | 55 | legendary | brushed cool silver metal (soft satin metal, not mirror chrome) |
| 12 | `pearl` | Pearl | 60 | legendary | pearlescent white with a soft pink-mint-lilac iridescent shift across the curve |
| 13 | `glow` | Glow | 65 | legendary | pale glow-in-the-dark green-white that emits its own soft light, with a faint halo and almost no shadow |
| 14 | `aurora` | Aurora | 85 | legendary | translucent iridescent glass shifting through teal, violet and rose in soft banded ribbons, with light passing through the body |

### 5.7 Potions — 8, art gap · both banners · key `potion:<id>`

These already exist in the pool and `prizeOf` returns `thumb: ""` for every one of them, so today
they draw as a grey swatch. They are **not** cosmetics and are not counted in the 109, but they are
the cheapest visible win in the Hatchery.

Slot block for all eight:

> The object is **one small glass vessel** from a set of collectible potions, rendered in the same soft
> vinyl-toy style: chunky rounded glass with thick walls, a soft top highlight, a visible liquid inside
> with a flat surface line, and a simple stopper. Seen straight on from the front, upright, centred.
> No label with text, no scroll, no tag, no table, no ground, no hand.

| id | Name | Rarity | Item line |
|---|---|---|---|
| `driftTea` | Drift Tea | common | A small round teacup of pale amber tea with a wisp of soft steam curling above it, on a small saucer, in cream ceramic with a thin teal rim line. |
| `sparkTea` | Spark Tea | common | A short round-bellied cup of bright golden liquid with three small warm-yellow sparks rising above its surface, in cream ceramic with a small handle. |
| `tideCharm` | Tide Charm | rare | A small flat glass vial on a short cord, filled with layered blue-green liquid that has a visible wave line across it, sealed with a smooth pale driftwood stopper. |
| `inkBrew` | Ink Brew | rare | A rounded bulbous glass bottle of deep near-black ink with a violet sheen at the surface, a fat cork stopper, and two small dark bubbles rising inside it. |
| `restShell` | Rest Shell | rare | A closed scallop shell in pale cream and blush pink, with a soft pearlescent glow escaping the seam where the two halves meet. |
| `sunPearl` | Sun Pearl | epic | A single large warm-golden pearl resting in a small open bronze cradle, glowing softly from within with a warm halo around it. |
| `moonPearl` | Moon Pearl | epic | A single large pale blue-white pearl resting in a small open silver cradle, glowing softly with a cool halo and a faint crescent shadow across its lower third. |
| `anchor` | Anchor | epic | A small stout ship's anchor in aged dark iron with a warm brass ring at the top and a short length of rope looped once through the ring. |

---

## 6. Post-processing and where the art lands

Same pipeline for every sprite.

1. **Cut out** the background if it came back magenta — key on the flat colour, then despill the
   edge, or the outline goes pink on his dark body.
2. **Trim to the ink.** Shipped sprites are cropped tight to the drawing with no padding; the code
   positions them by their own centre and scales them by width, so padding shifts a part off its
   anchor. The one exception is a part whose art is deliberately off-centre (the eyepatch), which is
   nudged in code, not in the file.
3. **Resize** to roughly the reference sizes given in §3 — nothing is bigger than about 350 px.
4. **Save as `.webp`, lossy, quality ~85, alpha kept.** Shipped sprites are 1–15 KB.
5. **Name it exactly** — the loader throws on a miss (`missing Inky part: …`):
   - eyes `pt-eye-<id>-l.webp` / `pt-eye-<id>-r.webp`
   - mouths `pt-mouth-<id>.webp`
   - cheeks `pt-cheek-<id>-l.webp` / `pt-cheek-<id>-r.webp`
   - hats `pt-hat-<id>.webp`
   - extras `pt-cos-<id>.webp`
   - optional nicer picker tile `pt-thumb-<same name>.webp`
6. Drop into `apps/app/src/skins/deep/img/`. The glob picks them up — no import to add.

### The tables that then need editing

| File | What to add |
|---|---|
| `skins/deep/parts.ts` | the id + display name in `EYE_PARTS` / `MOUTH_PARTS` / `CHEEK_PARTS` / `COSMETIC_PARTS`, or a row in `HATS` |
| `skins/deep/parts.ts` | `HATS` needs `w` (brim width as a fraction of the canvas) and `bottom` (where it seats) — **measure, don't guess**: his dome is 0.33 wide at y = 0.23, 0.57 at 0.27, 0.61 at 0.31 |
| `skins/deep/parts.ts` | `MOUTH_W` for every new mouth — seed it by equal ink area against `smile` (0.1914), then nudge |
| `skins/deep/parts.ts` | `CHEEK_W_BY_ID` for every new cheek — seed off `gold` (0.0938) |
| `skins/deep/parts.ts` | `cosmeticLayer()` — a new extra that is not glasses/eyepatch/moustache falls into the lipstick branch and gets sized to the mouth. Anything eye-worn needs its own case |
| `skins/deep/glimmers.ts` | one line per item in `PRICES` — **this is what makes it pullable and what sets its rarity** |
| `skins/deep/refine.ts` | ⚠ `slotOf()` hard-codes the four extras by name and treats **every other bare key as a hat**. All 25 new extras must be added there or they will refine the Hat slot |
| `skins/deep/useInkyLook.ts` | for a colourway: a row in `COLORWAYS` (id, name, sprite, swatch, `lid` pair) and a derived render |

Tests that will fail until the tables agree: `parts.test.ts`, `glimmers.test.ts`, `banners.test.ts`
(it asserts `PITY_AT` sits below the smallest banner, and that the two pools partition `PRICES`).

---

## 7. Three things that break at 148 cards

Worth ruling on **before** commissioning the art, because each one changes what to draw.

**7.1 How long the deck now lasts — this one checks out.** A perfect day pays exactly one draw:
`DAY_CAP` 50 + `OPEN_REWARD` 20 + three quests at 20 = **130 = `PULL_COST`**. About **1 draw in 5**
is a potion (fold `WEIGHTS` against `BOOST_SHARE`: 20.5%), so 148 accessories needs roughly **186
accessory-bearing draws**. That is **six months of perfect days, and a year or more of ordinary
ones** — against today's 39, which a daily player clears in about two months. No price change is
needed; 109 is the right size, and there is room to ship it in two waves if the art is slow.

**7.2 The featured strip renders every epic-or-better key.** `crown()` returns legendary + epic
unsliced and `HatcheryDoor.tsx` maps the lot into `.hxb-featured`. That is 8 per banner today; after
this it is **31 on the Crest and 28 on the Curio**. The strip needs a slice (six or so) or a scroll
container before the art lands, or the door blows out.

**7.3 The drop weights were tuned for a 20-part banner.** The comment in `gacha.ts` says so
explicitly — 7% legendary was chosen *because* a smaller number would mean the pool exhausts before
the tier ever rolls. Against a 76-part Crest holding 13 legendaries that pressure is gone, so a rarer
legendary rate is defensible now and would make the top of the ladder feel like the top. Note that
`PITY_AT` (12) stays valid either way; it only has to sit below the smallest banner.

**7.4 One extra at a time.** `cosmetic` is a single slot, so a player can wear glasses *or* a
moustache, never both. With 29 extras that constraint gets much more visible. If a second extras
slot is ever wanted, splitting eye-worn from mouth-worn is the natural cut, and the "Sits on" column
in §5.5 is already that split.
