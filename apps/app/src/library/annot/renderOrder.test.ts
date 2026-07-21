import { describe, expect, it } from "vitest";
import { inRenderOrder, type Mark } from "./types.ts";

const mk = (id: string, kind: Mark["kind"]): { id: string; kind: Mark["kind"] } => ({ id, kind });

describe("inRenderOrder", () => {
  it("puts tape first so ink drawn over it stays visible", () => {
    const marks = [mk("ink1", "ink"), mk("tape1", "tape"), mk("ink2", "ink")];
    expect(inRenderOrder(marks).map((m) => m.id)).toEqual(["tape1", "ink1", "ink2"]);
  });

  it("keeps chronological order WITHIN each group — later ink still paints over earlier ink", () => {
    const marks = [mk("ink1", "ink"), mk("ink2", "ink"), mk("tape1", "tape"), mk("tape2", "tape")];
    expect(inRenderOrder(marks).map((m) => m.id)).toEqual(["tape1", "tape2", "ink1", "ink2"]);
  });

  it("is a no-op shape when there is no tape", () => {
    const marks = [mk("a", "ink"), mk("b", "stamp"), mk("c", "text")];
    expect(inRenderOrder(marks).map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("does not mutate its input", () => {
    const marks = [mk("ink1", "ink"), mk("tape1", "tape")];
    inRenderOrder(marks);
    expect(marks.map((m) => m.id)).toEqual(["ink1", "tape1"]);
  });
});
