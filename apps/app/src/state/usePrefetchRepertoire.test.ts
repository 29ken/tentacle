import { describe, expect, it } from "vitest";
import { playableRepertoire } from "./usePrefetchRepertoire.ts";
import type { RepertoireItem } from "../api/community.ts";

const item = (over: Partial<RepertoireItem>): RepertoireItem => ({
  id: 1,
  source: "pdmx",
  ext_id: "x",
  title: "Piece",
  composer: null,
  instrument: null,
  kind: "musicxml",
  musicxml_url: "/library/pdmx/x/musicxml",
  created_at: "2026-06-27T00:00:00Z",
  ...over,
});

describe("playableRepertoire", () => {
  it("keeps MusicXML-backed pieces (the ones that can be cached for offline play)", () => {
    const items = [item({ id: 1 }), item({ id: 2 })];
    expect(playableRepertoire(items).map((i) => i.id)).toEqual([1, 2]);
  });

  it("drops PDF-only (external) entries — they link out and can't be played here", () => {
    const items = [item({ id: 1 }), item({ id: 2, kind: "external" })];
    expect(playableRepertoire(items).map((i) => i.id)).toEqual([1]);
  });

  it("drops entries with no MusicXML url", () => {
    const items = [item({ id: 1, musicxml_url: "" })];
    expect(playableRepertoire(items)).toEqual([]);
  });
});
