import { describe, expect, it } from "vitest";
import { fileStem } from "./share.ts";

describe("fileStem", () => {
  it("keeps a clean title intact", () => {
    expect(fileStem("Allegro", "x")).toBe("Allegro");
  });

  it("replaces runs of unsafe characters with a single underscore", () => {
    expect(fileStem("Bach: Air on the G String", "x")).toBe("Bach_Air_on_the_G_String");
  });

  it("trims leading/trailing underscores left by punctuation", () => {
    expect(fileStem("  ¡Vamos!  ", "x")).toBe("Vamos");
  });

  it("falls back when the name is empty or all-unsafe", () => {
    expect(fileStem("", "annotated-score")).toBe("annotated-score");
    expect(fileStem(undefined, "recording")).toBe("recording");
    expect(fileStem("///", "recording")).toBe("recording");
  });

  it("preserves dots and dashes (already filename-safe)", () => {
    expect(fileStem("G-major.scale", "x")).toBe("G-major.scale");
  });
});
