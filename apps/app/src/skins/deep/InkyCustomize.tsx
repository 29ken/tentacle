/**
 * "Your Inky" — the customization sheet, and the only place glimmers are spent.
 *
 * SHAPED LIKE A CHARACTER SCREEN (Ken, 2026-08-15): he stays big at the top,
 * and under him is ONE row of categories — eyes, mouth, cheeks, hat, extras,
 * colour — shown as the PICTURE of what that slot is wearing, with the slot's
 * name captioned under it. The row doubles as a read-out of the face you have
 * built. Press one and the options for it fill the space below in a grid that
 * wraps freely, instead of six stacked strips you had to scroll sideways.
 *
 * The options come in the order that helps: what's already yours first, then
 * everything else cheapest-first, so the next thing you can afford is the next
 * thing you see rather than something buried at the end of a row.
 *
 * WHAT IS FREE IS THE INKY HE ARRIVES AS (Ken, 2026-08-15): round eyes, his own
 * smile, gold cheeks, bare head, ink. Everything else — every other eye, mouth,
 * cheek, colourway, hat and extra — is bought with glimmers, which come from
 * practice and practice alone (the den's treasures are prestige, not money).
 *
 * TRY IT ON BEFORE IT IS YOURS (Ken, 2026-08-15; back by request 2026-09-02):
 * tapping something you have not won puts it ON him instead of refusing the
 * tap, and you can look as long as you like. The Hatchery is the only way to
 * own it, so trying is the only honest answer to "what would he look like" —
 * and unlike the old for-sale try-on there is no purchase to disambiguate, so
 * try-ons STACK: one per slot, dress him in a whole unowned outfit if you like.
 * The try-on is component state and the look store is never touched, so it
 * simply ends when you leave — you cannot walk out of here wearing something
 * you did not win, and looking costs nothing.
 *
 * TAKING IT OFF IS THE SAME TAP AS PUTTING IT ON (Ken, 2026-08-20): there is no
 * "take it off" button. Press what you already own in that slot — the ink you
 * were wearing before you tried abyss — and that slot's try-on ends, because
 * that is what you were reaching for anyway.
 *
 * Never a shop in the bad sense: nothing is priced in money, timed, or
 * randomised, and an accessory bought is owned forever.
 *
 * Anything already being worn keeps working whatever the wallet says — the
 * gate is on CHOOSING, not on rendering, so nobody's Inky is undressed by an
 * update.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon } from "../../ui/icons.tsx";
import { Segmented, type SegmentedOption } from "../../ui/Segmented.tsx";
import { selectionChanged, tapLight } from "../../ui/haptics.ts";
import { lockBodyScroll } from "../../ui/bodyScrollLock.ts";
import { useModalDialog } from "../../ui/useFocusTrap.ts";
import { useBackButton } from "../../ui/hardwareBack.ts";
import { InkyImage, looksFor } from "./InkyHero.tsx";
import { partKey, pickerOrder, priceOf, useGlimmers } from "./glimmers.ts";
import { ownedSet, useGacha } from "./gacha.ts";
import { useGlimmerBalance } from "./useGlimmerBalance.ts";
import { COLORWAYS, useInkyLook } from "./useInkyLook.ts";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  SIZE_MAX,
  SIZE_MIN,
  isCustomised,
  partThumb,
  sizeOf,
  type PartOption,
  type PartSlot,
} from "./parts.ts";
import { useTf } from "../../i18n.ts";
import { announce } from "../../ui/announcer.ts";

type Kind = "eye" | "mouth" | "cheek" | "hat" | "cos";
/** Colour is a category like any other here, but its tiles are dots, not art. */
type Tab = Kind | "color";
/** The "None" tile in an optional slot — a key no part id can be (they are all
 *  plain words), so the grid can hold it as a choice like any other. */
const NONE = "-none-";
/** The one panel the category rail swaps the contents of (aria-controls). */
const PANEL_ID = "ink-cust-panel";

interface PartCat {
  tab: Kind;
  label: string;
  slot: PartSlot;
  options: PartOption[];
  /** adds a "None" tile — a hat can be taken off, and taking it off is free */
  optional?: boolean;
  /** what the category tile shows while the slot is empty */
  bare?: string;
}

const PART_CATS: PartCat[] = [
  { tab: "eye", label: "Eyes", slot: "eyes", options: EYE_PARTS },
  { tab: "mouth", label: "Mouth", slot: "mouth", options: MOUTH_PARTS },
  { tab: "cheek", label: "Cheeks", slot: "cheeks", options: CHEEK_PARTS },
  { tab: "hat", label: "Hat", slot: "hat", options: HAT_PARTS, optional: true, bare: "crown" },
  { tab: "cos", label: "Extras", slot: "cosmetic", options: COSMETIC_PARTS, optional: true, bare: "glasses" },
];

/**
 * How big this slot is worn — the one control here that changes a part you
 * already have rather than swapping it for another.
 *
 * KEN'S BRIEF (2026-08-24): the sizes below are measured off his own face, but
 * a bigger hat or smaller eyes is a matter of taste, so let the player drag it.
 * It is a `range`, which means it drags with a finger, nudges with the arrow
 * keys and reads out to a screen reader without any of that being rebuilt here.
 *
 * The middle of the dial is sticky: anything within a couple of per cent of
 * the measured fit snaps to it, so 100% is somewhere a thumb can actually land
 * — and the read-out doubles as the way back, since a number you have dragged
 * away from is the obvious thing to press to undo that.
 *
 * Resizing is FREE and never a purchase. It only ever fits what is already on
 * him, so it is deliberately outside the try-on and the wallet: dragging spends
 * nothing, and the slot's own size travels with the look to the account.
 */
function SizeDial({ cat }: { cat: PartCat }) {
  const face = useInkyLook((s) => s.face);
  const setSize = useInkyLook((s) => s.setSize);
  const size = sizeOf(face, cat.slot);
  const bare = face[cat.slot] === null; // nothing on: nothing to resize
  const pct = Math.round(size * 100);
  return (
    <div className="ink-size">
      <span className="ink-size-label" id={`sz-${cat.tab}`}>
        Size
      </span>
      <input
        className="ink-size-range"
        type="range"
        min={SIZE_MIN}
        max={SIZE_MAX}
        step={0.01}
        value={size}
        disabled={bare}
        aria-labelledby={`sz-${cat.tab}`}
        aria-valuetext={`${pct} per cent${pct === 100 ? ", his own fit" : ""}`}
        onChange={(e) => {
          const n = Number(e.target.value);
          setSize(cat.slot, Math.abs(n - 1) < 0.03 ? 1 : n);
        }}
      />
      <button
        className="ink-size-val"
        disabled={bare || pct === 100}
        aria-label={pct === 100 ? `${cat.label} at his own fit` : `Put ${cat.label} back to his own fit`}
        onClick={() => {
          selectionChanged();
          setSize(cat.slot, 1);
        }}
      >
        {pct}%
      </button>
    </div>
  );
}

/**
 * The options for one category: every tile is the art, ordered yours-first.
 *
 * Every slot is priced now — the free look is the one he arrives in, and the
 * table simply has no price for those (see PRICES), so they fall out as owned
 * without a special case here.
 */
function PartGrid({
  cat,
  trying,
  onTry,
}: {
  cat: PartCat;
  /** the unowned option this slot is wearing on approval, if any */
  trying: string | null;
  onTry: (id: string | null) => void;
}) {
  const chosen = useInkyLook((s) => s.face[cat.slot]);
  const setPart = useInkyLook((s) => s.setPart);
  const unlocked = useGlimmers((s) => s.unlocked);
  const draws = useGacha((s) => s.draws);
  const ownedDrawn = ownedSet([], draws);
  const keyOf = (id: string) => partKey(cat.tab, id);
  // free, bought, WON, or already being worn — a look never undresses itself,
  // and a part the Hatchery handed over is owned just as firmly as a bought one
  // (it simply lives in its own ledger, so the glimmer purse keeps meaning
  // "what you paid for")
  const owns = (id: string) =>
    priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || ownedDrawn.has(keyOf(id)) || chosen === id;
  const options: SegmentedOption<string>[] = pickerOrder(cat.options, owns, keyOf).map((o) => {
    const owned = owns(o.id);
    return {
      key: o.id,
      ariaLabel: owned ? o.name : `${o.name} — not yours yet, tap to try it on`,
      className: ["ink-part", trying === o.id ? "is-trying" : "", owned ? "" : "is-locked"].join(" ").trim(),
      label: (
        <>
          <img className="ink-part-art" src={partThumb(cat.tab, o.id)} alt="" draggable={false} />
          <span className="ink-part-name">{o.name}</span>
          {/* No price: accessories are not for sale any more. The Hatchery is
              the only way to one, so a locked tile says what it is waiting on
              rather than quoting a number nothing can pay. */}
          {!owned && (
            <span className="ink-part-price" aria-hidden="true">
              ★
            </span>
          )}
        </>
      ),
    };
  });
  if (cat.optional) {
    options.unshift({
      key: NONE,
      className: "ink-part",
      label: (
        <>
          <span className="ink-part-none" aria-hidden="true" />
          <span className="ink-part-name">None</span>
        </>
      ),
    });
  }
  // A locked tile is NOT the choice: the arrows and a tap both put it on him
  // on approval, and the chosen (owned) tile keeps the check — so `value` stays
  // what he owns and the try-on is the tile's own state.
  return (
    <Segmented
      className="ink-parts"
      label={cat.label}
      value={chosen ?? NONE}
      options={options}
      onChange={(id) => {
        selectionChanged();
        if (id === NONE) {
          setPart(cat.slot, null);
          onTry(null); // bare is owned by everyone, so it ends a try-on too
          return;
        }
        if (owns(id)) {
          setPart(cat.slot, id);
          onTry(null); // pressing what is yours is how a try-on comes off
          return;
        }
        // not yours yet: he wears it while you look, and nothing changes hands
        onTry(id);
      }}
    />
  );
}

/** The colourways, in the same tile — and on the same terms — as every other
 *  option: ink is his own, the other eight are bought. */
function ColorGrid({ trying, onTry }: { trying: string | null; onTry: (id: string | null) => void }) {
  const colorway = useInkyLook((s) => s.colorway);
  const setColorway = useInkyLook((s) => s.setColorway);
  const unlocked = useGlimmers((s) => s.unlocked);
  const draws = useGacha((s) => s.draws);
  const ownedDrawn = ownedSet([], draws);
  const keyOf = (id: string) => partKey("color", id);
  const owns = (id: string) =>
    priceOf(keyOf(id)) === 0 || unlocked.includes(keyOf(id)) || ownedDrawn.has(keyOf(id)) || colorway === id;
  return (
    <Segmented
      className="ink-parts"
      label="Colour"
      value={colorway}
      options={pickerOrder(COLORWAYS, owns, keyOf).map((c) => {
        const owned = owns(c.id);
        return {
          key: c.id,
          ariaLabel: owned ? c.name : `${c.name} — not yours yet, tap to try it on`,
          className: ["ink-part", trying === c.id ? "is-trying" : "", owned ? "" : "is-locked"].join(" ").trim(),
          style: { ["--sw" as string]: c.swatch },
          label: (
            <>
              <span className="ink-part-dot" aria-hidden="true" />
              <span className="ink-part-name">{c.name}</span>
              {/* No price: accessories are not for sale any more. The Hatchery is
                  the only way to one, so a locked tile says what it is waiting on
                  rather than quoting a number nothing can pay. */}
              {!owned && (
                <span className="ink-part-price" aria-hidden="true">
                  ★
                </span>
              )}
            </>
          ),
        };
      })}
      onChange={(id) => {
        selectionChanged();
        if (owns(id)) {
          setColorway(id);
          onTry(null); // pressing what is yours is how a try-on comes off
          return;
        }
        onTry(id);
      }}
    />
  );
}

export function InkyCustomize({ onClose }: { onClose: () => void }) {
  const tf = useTf();
  const worn = useInkyLook((s) => s.face);
  const wornColorway = useInkyLook((s) => s.colorway);
  const resetFace = useInkyLook((s) => s.resetFace);
  const balance = useGlimmerBalance();
  const [tab, setTab] = useState<Tab>("eye");
  const cat = PART_CATS.find((c) => c.tab === tab) ?? null;

  // THE TRY-ON (Ken, 2026-08-15; restored 2026-09-02). Tapping something you
  // have not won puts it ON him rather than refusing the tap: the whole point
  // of a cosmetic is what it looks like on him, and the draw being random is
  // all the more reason to let you look first.
  //
  // It lives in component state ON PURPOSE — the look store is never touched,
  // so leaving the sheet is all it takes to put everything back. One try-on
  // per slot, and they stack: with no purchase to keep unambiguous (the old
  // one-at-a-time rule existed for its "keep it" button) you can dress him in
  // a whole outfit of things you might yet win.
  const [tryOn, setTryOn] = useState<Partial<Record<PartSlot, string>>>({});
  const [tryColorway, setTryColorway] = useState<string | null>(null);
  const trySlot = (slot: PartSlot, id: string | null) =>
    setTryOn((cur) => {
      const next = { ...cur };
      if (id === null) delete next[slot];
      else next[slot] = id;
      return next;
    });

  // what he shows: everything you own, plus whatever is on approval
  const face = { ...worn, ...tryOn };
  const colorway = tryColorway ?? wornColorway;
  const built = isCustomised(face);
  const tryingAny = tryColorway !== null || Object.keys(tryOn).length > 0;
  // the bar names what he has on approval, in rail order, colour last
  const tryingNames = [
    ...PART_CATS.flatMap((c) => {
      const id = tryOn[c.slot];
      return id ? [c.options.find((o) => o.id === id)?.name ?? id] : [];
    }),
    ...(tryColorway ? [COLORWAYS.find((c) => c.id === tryColorway)?.name ?? tryColorway] : []),
  ];
  // Spoken through the app's one permanent live region (ui/announcer.ts), not by
  // aria-live on the bar: the bar mounts with its first try-on already inside,
  // which a screen reader does not reliably announce, so the first thing put on
  // approval was the one never heard. "Trying on" and the names are the bar's own
  // text nodes, so their dictionary entries serve the announcement; a change to
  // the list is a new announcement, the same words again or not.
  const trying = tryingNames.join(", ");
  useEffect(() => {
    if (trying) announce("Trying on", trying);
  }, [trying]);

  // ONCE REBUILT, STAY REBUILT (Ken, 2026-08-28). His own parts are cut from
  // his own render, so the photograph and the rebuild are the same picture —
  // but crossing between them still swaps the base image and mounts or drops
  // five layers, and the size dial's sticky 100% crosses that line twice in a
  // single drag. Latched, a drag from small to big re-mounts nothing.
  // "Reset face" clears it: that is an explicit ask for the photograph back.
  const [everBuilt, setEverBuilt] = useState(false);
  if (built && !everBuilt) setEverBuilt(true);
  const look = looksFor(face, colorway, everBuilt);
  // a try-on alone is enough to reset: a tried colourway is not "customised",
  // but Reset face still reads as the way back to how he really looks
  const canReset = built || tryingAny;
  const swatch = COLORWAYS.find((c) => c.id === colorway)?.swatch ?? "#23272d";


  const rootRef = useRef<HTMLDivElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Android Back closes the sheet, like Escape and the ← in the corner. Without a
  // claim the press was swallowed (ui/hardwareBack keeps the shell off it under
  // any aria-modal surface) and did nothing at all.
  useBackButton(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    // Any travel that reached the den behind slid this sheet off its own edges
    // and showed it through. The CSS contains the overscroll; this is the half
    // that cannot be flicked past (counted, so the Hatchery beside it cannot
    // strand it — see ui/bodyScrollLock).
    const unlock = lockBodyScroll();
    return () => {
      window.removeEventListener("keydown", onKey);
      unlock();
    };
  }, []);
  // Moving focus in and putting it back is only two thirds of it: the den behind
  // is still in the tab order, so Tab walked out of the sheet onto controls no
  // one can see under it. All three together, for every dialog that asks.
  useModalDialog(rootRef, backRef);

  return createPortal(
    <div className="sk-collection ink-cust" role="dialog" aria-modal="true" aria-label="Your Inky" ref={rootRef}>
      <header className="sk-collection-top">
        <button
          ref={backRef}
          className="sk-iconbtn"
          aria-label="Back"
          onClick={() => {
            tapLight();
            onClose();
          }}
        >
          <ArrowLeftIcon />
        </button>
        <div className="sk-collection-heading">
          <span className="sk-label">The Deep</span>
          <h1 className="sk-collection-title">Your Inky</h1>
        </div>
        <span className="ink-purse" aria-label={tf("{n} glimmers", { n: balance })}>
          <i aria-hidden="true">✦</i>
          {balance}
        </span>
      </header>

      {/* him, wearing what you have chosen */}
      <div className="ink-cust-stage">
        <InkyImage className="ink-cust-preview" src={look.src} parts={look.parts} />
        {/* Reset keeps its place in the stage whether or not there is anything
            to reset: it used to be added and removed, and every first change
            (or try-on) grew the stage by a row and shoved the whole rail and
            grid below it down the screen. Hidden, it still holds the row. */}
        <button
          className={["ink-cust-reset", canReset ? "" : "is-idle"].join(" ")}
          disabled={!canReset}
          tabIndex={canReset ? undefined : -1}
          aria-hidden={canReset ? undefined : true}
          onClick={() => {
            tapLight();
            resetFace();
            setTryOn({});
            setTryColorway(null);
            setEverBuilt(false);
          }}
        >
          Reset face
        </button>
      </div>

      {/* the try-on bar: what he has on approval. Taking one off is a tap on
          the tile you already own in that slot, so the bar teaches the tap
          instead of carrying a button of its own — and leaving does the rest. */}
      {tryingAny && (
        <div className="ink-tryon">
          <span className="ink-tryon-what">
            Trying on <strong>{tryingNames.join(", ")}</strong>
            <small className="ink-tryon-back">
              Yours to win in the Hatchery &mdash; tap what you own to take one off, and it all comes
              off when you leave
            </small>
          </span>
        </div>
      )}

      {/* row 1: what to change, each shown as the thing itself */}
      <Segmented<Tab>
        role="tablist"
        className="ink-cat-rail"
        label="What to change"
        value={tab}
        onChange={(t) => {
          selectionChanged();
          setTab(t);
        }}
        options={[
          ...PART_CATS.map((c) => {
            const worn = face[c.slot];
            return {
              key: c.tab,
              ariaLabel: c.label,
              panelId: PANEL_ID,
              className: ["ink-cat", worn ? "" : "is-bare"].join(" ").trim(),
              label: (
                <>
                  <img
                    className="ink-cat-art"
                    src={partThumb(c.tab, worn ?? c.bare ?? c.options[0].id)}
                    alt=""
                    draggable={false}
                  />
                  <span className="ink-cat-name">{c.label}</span>
                </>
              ),
            };
          }),
          {
            key: "color" as const,
            ariaLabel: "Colour",
            panelId: PANEL_ID,
            className: "ink-cat",
            style: { ["--sw" as string]: swatch },
            label: (
              <>
                <span className="ink-cat-dot" aria-hidden="true" />
                <span className="ink-cat-name">Colour</span>
              </>
            ),
          },
        ]}
      />

      {/* the rail's own caption names the slot, so the panel doesn't repeat it */}
      <section id={PANEL_ID} className="ink-cust-section" role="tabpanel" aria-label={cat?.label ?? "Colour"}>
        {cat ? (
          <>
            <SizeDial cat={cat} />
            <PartGrid cat={cat} trying={tryOn[cat.slot] ?? null} onTry={(id) => trySlot(cat.slot, id)} />
          </>
        ) : (
          <ColorGrid trying={tryColorway} onTry={setTryColorway} />
        )}
      </section>

      <p className="den-hint">
        Glimmers come from practising &mdash; fifteen minutes earns the day, and the longer you play
        the more you earn.
      </p>
    </div>,
    document.body,
  );
}
