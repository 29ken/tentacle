import { describe, expect, it } from "vitest";

import { WARM_TINT, unwarmPicked } from "./useReaderPrefs.ts";

/** What the warm overlay does to a colour: `mix-blend-mode: multiply` against WARM_TINT. */
function warm(hex: string): string {
  const tint = [1, 3, 5].map((i) => parseInt(WARM_TINT.slice(i, i + 2), 16));
  return `#${tint
    .map((t, i) => {
      const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
      return Math.round((c * t) / 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

describe("unwarmPicked", () => {
  it("turns eyedroppered paper back into real white", () => {
    // The bug: white paper LOOKS like WARM_TINT under the overlay, so the OS eyedropper
    // returns that beige. Stored raw it would be tinted a second time on the way back out.
    expect(unwarmPicked(WARM_TINT)).toBe("#ffffff");
  });

  it("round-trips anything the tinted screen can actually show", () => {
    // The invariant the fix exists for: draw with the un-warmed colour and the overlay puts
    // exactly the sampled pixel back on the page.
    for (const truth of ["#ffffff", "#000000", "#ff0000", "#3366cc", "#a0c8ff", "#7f7f7f"]) {
      const sampled = warm(truth);
      expect(warm(unwarmPicked(sampled))).toBe(sampled);
    }
  });

  it("leaves black alone and passes non-hex through untouched", () => {
    expect(unwarmPicked("#000000")).toBe("#000000");
    expect(unwarmPicked("rebeccapurple")).toBe("rebeccapurple");
  });
});
