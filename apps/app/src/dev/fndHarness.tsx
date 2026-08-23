/**
 * DEV HARNESS ONLY — mount the real `FundamentalsBuilder` with no app around it, to
 * eyeball the find-an-exercise screen. `/fnd-harness.html` in vite dev. `?dark=1` for
 * the dark theme (the app's own theme store applies `html.dark`; here we just set it).
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { FundamentalsBuilder } from "../scales/FundamentalsBuilder.tsx";
import "../styles.css";

if (new URLSearchParams(location.search).get("dark")) {
  document.documentElement.classList.add("dark");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Mirror the real shell (`main`: width 100% + max-width + auto margins) — the
        explicit width is load-bearing: without it this flex item sizes to fit-content
        and a nowrap scroll rail's min-content blows the layout past the viewport. */}
    <main style={{ padding: "14px 16px" }}>
      <div className="library-new">
        <FundamentalsBuilder onSave={() => {}} />
      </div>
    </main>
  </StrictMode>,
);
