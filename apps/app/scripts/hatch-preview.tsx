/**
 * Hatchery preview harness — a dev page for LOOKING at the reveal, since the
 * real one needs a wallet, a den and a lucky roll to reach.
 *
 *   /hatch-preview.html?rarity=legendary&key=crown
 *
 * Dev only: vite serves it, `npm run build` emits index.html alone.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Reveal } from "../src/skins/deep/Hatchery.tsx";
import type { Pull, Rarity } from "../src/skins/deep/gacha.ts";
import "../src/skins/deep.css";

const q = new URLSearchParams(location.search);
const rarity = (q.get("rarity") ?? "legendary") as Rarity;
const key = q.get("key") ?? "crown";

const pull: Pull = {
  key,
  rarity,
  duplicate: q.get("dupe") === "1",
  refund: q.get("dupe") === "1" ? 45 : 0,
  pitied: q.get("pity") === "1",
};

document.documentElement.setAttribute("data-skin", "deep");
document.body.style.background = "#04080f";

// Stamped so the shot script can time beats from the MOUNT rather than from
// page load: a vite dev page settles its network long after React is running,
// which had every screenshot landing a beat or two late.
(window as unknown as { __mountedAt: number }).__mountedAt = performance.now();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Reveal pull={pull} onDone={() => location.reload()} />
  </StrictMode>,
);
