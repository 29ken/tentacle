/**
 * A bench for Inky's built face — dev only, never imported by the app.
 *
 * The anchors in parts.ts are measured off his renders, but "measured" and
 * "lands right in a browser" are different claims: the parts are placed by CSS
 * percentages on a square canvas, and only a browser settles that. This mounts
 * the real InkyImage with the real deep.css so a screenshot is evidence about
 * the shipping path rather than about a Python compositor.
 *
 * Served by vite as /inky-fit.html — see the sibling HTML entry.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import "../skins/skins.css";
import "../skins/deep.css";
import { InkyImage, looksFor } from "../skins/deep/InkyHero.tsx";
import { InkyCustomize } from "../skins/deep/InkyCustomize.tsx";
import {
  CHEEK_PARTS,
  COSMETIC_PARTS,
  DEFAULT_LOOK,
  EYE_PARTS,
  HAT_PARTS,
  MOUTH_PARTS,
  faceLayers,
  facelessBase,
  type Face,
} from "../skins/deep/parts.ts";

const SIZE = "html[data-skin=\"deep\"] .fit-inky{height:190px}";
document.head.appendChild(Object.assign(document.createElement("style"), { textContent: SIZE }));
document.documentElement.dataset.skin = "deep";
document.documentElement.dataset.theme = "dark";

/** `built` forces the assembled path even for a look `looksFor` would answer
 *  with the photograph — that pair IS the regression this bench guards. */
function Cell({ label, face, built = false }: { label: string; face: Face; built?: boolean }) {
  const look = built
    ? { src: facelessBase("ink"), parts: faceLayers(face) }
    : looksFor(face, "ink");
  return (
    <figure style={{ margin: 0, display: "grid", justifyItems: "center", gap: 4 }}>
      <InkyImage className="fit-inky" src={look.src} parts={look.parts} />
      <figcaption style={{ color: "#9fb3c8", font: "11px system-ui" }}>{label}</figcaption>
    </figure>
  );
}

function Row({ title, cells }: { title: string; cells: { label: string; face: Face; built?: boolean }[] }) {
  return (
    <section data-row={title}>
      <h2 style={{ color: "#cfe3f5", font: "600 13px system-ui", margin: "18px 0 6px" }}>{title}</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {cells.map((c) => (
          <Cell key={c.label} {...c} />
        ))}
      </div>
    </section>
  );
}

const f = (over: Partial<Face>): Face => ({ ...DEFAULT_LOOK, ...over });

function Bench() {
  const params = new URLSearchParams(location.search);
  if (params.get("sheet") === "1") return <InkyCustomize onClose={() => {}} />;
  return (
    <main style={{ padding: 16, background: "#071726", minHeight: "100vh" }}>
      {/* His own face, photographed and rebuilt. These two must be the SAME
          picture: `round`/`smile`/`gold` are cut out of the render itself, so
          touching any slot — or dragging the size dial past 100% — must not
          change a feature the player did not touch. */}
      <Row
        title="his own face"
        cells={[
          { label: "photograph", face: DEFAULT_LOOK },
          { label: "rebuilt", face: DEFAULT_LOOK, built: true },
        ]}
      />
      <Row title="eyes" cells={EYE_PARTS.map((o) => ({ label: o.id, face: f({ eyes: o.id }) }))} />
      <Row title="mouths" cells={MOUTH_PARTS.map((o) => ({ label: o.id, face: f({ mouth: o.id }) }))} />
      <Row title="cheeks" cells={CHEEK_PARTS.map((o) => ({ label: o.id, face: f({ cheeks: o.id }) }))} />
      <Row title="hats" cells={HAT_PARTS.map((o) => ({ label: o.id, face: f({ hat: o.id }) }))} />
      <Row title="extras" cells={COSMETIC_PARTS.map((o) => ({ label: o.id, face: f({ cosmetic: o.id }) }))} />
      <Row
        title="sizes"
        cells={[0.6, 0.8, 1, 1.3, 1.6].map((k) => ({
          label: `hat ${k}`,
          face: f({ hat: "tophat", sizes: { ...DEFAULT_LOOK.sizes, hat: k } }),
        }))}
      />
      <Row
        title="eye sizes"
        cells={[0.6, 1, 1.6].map((k) => ({
          label: `eyes ${k}`,
          face: f({ sizes: { ...DEFAULT_LOOK.sizes, eyes: k } }),
        }))}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Bench />
  </StrictMode>,
);
