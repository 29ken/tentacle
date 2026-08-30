/**
 * Hatchery preview harness — a dev page for LOOKING at the reveal and the door,
 * both of which otherwise need a wallet, a star and a lucky roll to reach.
 *
 *   /hatch-preview.html?app=1                    the REAL Hatchery, purse forced
 *   /hatch-preview.html?rarity=legendary&key=crown
 *   /hatch-preview.html?door=1&banner=curio
 *   /hatch-preview.html?rarity=epic&pace=brief   (a mid-run reveal)
 *
 * Dev only: vite serves it, `npm run build` emits index.html alone.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BannerId } from "../src/skins/deep/banners.ts";
import type { Draw, Rarity } from "../src/skins/deep/gacha.ts";
import { Hatchery } from "../src/skins/deep/Hatchery.tsx";
import { HatcheryDoor } from "../src/skins/deep/HatcheryDoor.tsx";
import { Reveal } from "../src/skins/deep/HatcheryRun.tsx";
import { usePreviewStats } from "../src/state/usePreviewStats.ts";
// styles.css first, as main.tsx loads it: it carries --ui-scale, the tablet
// rung that grows the whole rem layer, so without it this harness renders a
// tablet at phone type sizes and every measurement off it is 6-10% small.
import "../src/styles.css";
import "../src/skins/skins.css";
import "../src/skins/deep.css";

const q = new URLSearchParams(location.search);
const rarity = (q.get("rarity") ?? "legendary") as Rarity;
const banner = (q.get("banner") ?? "crest") as BannerId;
const key = q.get("key") ?? "crown";

const draw: Draw = {
  banner,
  key,
  rarity,
  guaranteed: q.get("pity") === "1",
  copies: Number(q.get("copies") ?? 0),
  rebate: Number(q.get("rebate") ?? 0),
};

document.documentElement.setAttribute("data-skin", "deep");
document.body.style.background = "#04080f";

// the app harness runs against a forced purse so a draw is always affordable
if (q.get("app") === "1") {
  usePreviewStats.getState().set({ walletOn: true, glimmers: Number(q.get("g") ?? 5000) });
}

function Harness() {
  const [b, setB] = useState<BannerId>(banner);
  if (q.get("app") === "1") return <Hatchery onClose={() => location.reload()} />;
  if (q.get("door") === "1") {
    return (
      <div className="hx">
        <HatcheryDoor banner={b} onBanner={setB} onRun={() => {}} />
      </div>
    );
  }
  return <Reveal draw={draw} brief={q.get("pace") === "brief"} solo onDone={() => location.reload()} />;
}

// Stamped so the shot script can time beats from the MOUNT rather than from
// page load: a vite dev page settles its network long after React is running,
// which had every screenshot landing a beat or two late.
(window as unknown as { __mountedAt: number }).__mountedAt = performance.now();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
