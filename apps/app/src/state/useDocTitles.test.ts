import { beforeEach, describe, expect, it } from "vitest";
import { useDocTitles } from "./useDocTitles.ts";

// vitest's node env has no functional localStorage — the store's load/save swallow that,
// so what's under test here is the naming rule itself, not the persistence.
describe("library doc titles", () => {
  beforeEach(() => useDocTitles.setState({ titles: {} }));

  it("names a document, trimming what was typed", () => {
    useDocTitles.getState().retitle("piece:pdmx:x9", "  Recital piece  ");
    expect(useDocTitles.getState().titles["piece:pdmx:x9"]).toBe("Recital piece");
  });

  it("clears the name when it's blanked — the catalogue title is the way back", () => {
    const { retitle } = useDocTitles.getState();
    retitle("piece:pdmx:x9", "Recital piece");
    retitle("piece:pdmx:x9", "   ");
    expect(useDocTitles.getState().titles).toEqual({});
  });

  it("forgets a deleted document, and no-ops for one that was never named", () => {
    useDocTitles.getState().retitle("piece:pdmx:x9", "Recital piece");
    useDocTitles.getState().forget("piece:pdmx:x9");
    expect(useDocTitles.getState().titles).toEqual({});

    const before = useDocTitles.getState().titles;
    useDocTitles.getState().forget("piece:never:1");
    expect(useDocTitles.getState().titles).toBe(before); // same object → no re-render
  });
});
