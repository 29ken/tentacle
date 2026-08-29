/**
 * DEV HARNESS ONLY — mount the real `PageOrganizer` with no reader around it.
 *
 * There is no jsdom in this project, so the organizer's drag gesture (hold to lift, the carried
 * copy tracking the finger, live reorder, edge auto-scroll) can only be observed in a real
 * engine. `/organizer-harness.html?pages=N` mounts it over N numbered stand-in thumbnails; drive
 * it with `probeOrganizerDrag.mjs`. Vite serves extra root HTML in dev but never builds it, so
 * this can't leak into the app.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { PageOrganizer, type PageOp } from "../library/reader/PageOrganizer.tsx";
import "../styles.css";

const params = new URLSearchParams(location.search);
const PAGES = Number(params.get("pages") ?? 24);

declare global {
  interface Window {
    /** The last export the organizer asked for — its page order, as the probe reads it back. */
    __organizerOps?: PageOp[];
  }
}

/** A stand-in page thumbnail: white sheet, big page number, so a tile is recognisable. */
function thumb(n: number): string {
  const c = document.createElement("canvas");
  c.width = 150;
  c.height = 200;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = "#ccc";
    for (let y = 40; y < 200; y += 24) {
      ctx.beginPath();
      ctx.moveTo(16, y);
      ctx.lineTo(134, y);
      ctx.stroke();
    }
    ctx.fillStyle = "#222";
    ctx.font = "bold 64px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(n), 75, 100);
  }
  return c.toDataURL("image/png");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PageOrganizer
      pageCount={PAGES}
      renderThumb={async (n) => thumb(n)}
      onExport={async (ops) => {
        window.__organizerOps = ops;
        return `harness: ${ops.length} pages`;
      }}
      onClose={() => {}}
    />
  </StrictMode>,
);
