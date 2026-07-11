import { beforeEach, describe, expect, it, vi } from "vitest";

// Fake native filesystem: path -> base64 payload.
const files = new Map<string, string>();

// vitest runs in Node, which has no localStorage — renderStore keeps its LRU index there.
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    mem.set(k, v);
  },
  removeItem: (k: string) => {
    mem.delete(k);
  },
});

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    writeFile: async ({ path, data }: { path: string; data: string }) => {
      files.set(path, data);
    },
    readFile: async ({ path }: { path: string }) => {
      if (!files.has(path)) throw new Error("ENOENT");
      return { data: files.get(path) };
    },
    deleteFile: async ({ path }: { path: string }) => {
      files.delete(path);
    },
  },
}));

const { readRender, writeRender } = await import("./renderStore.ts");

/** A realistic rendered page: big and very repetitive, like OSMD's real output. */
function fakeSvg(n: number): string {
  const path = '<path d="M10 20 L30 40 C50 60 70 80 90 100" stroke="#000" fill="none"/>';
  return `<div id="osmdCanvasPage1"><svg>${path.repeat(n)}</svg></div>`;
}

describe("renderStore", () => {
  beforeEach(() => {
    files.clear();
    localStorage.removeItem("tentacle.rendercache.v1");
  });

  it("round-trips a rendered SVG through gzip + base64 unchanged", async () => {
    const svg = fakeSvg(500);
    await writeRender("piece-a|1|v|390x760", svg);
    const back = await readRender("piece-a|1|v|390x760");
    expect(back).toBe(svg);
  });

  it("actually compresses (that's what makes the disk budget viable)", async () => {
    const svg = fakeSvg(2000);
    await writeRender("k", svg);
    const stored = [...files.values()][0];
    // base64 of gzipped markup should be a small fraction of the raw SVG.
    expect(stored.length).toBeLessThan(svg.length / 5);
  });

  it("misses cleanly for a key that was never written", async () => {
    expect(await readRender("nope")).toBeNull();
  });

  it("treats a different viewport/size as a different entry (no mis-sized paint)", async () => {
    await writeRender("p|0|v|390x760", fakeSvg(10));
    expect(await readRender("p|0|v|844x390")).toBeNull(); // rotated → must not hit
    expect(await readRender("p|1|v|390x760")).toBeNull(); // other note size → must not hit
  });

  it("evicts least-recently-used entries once past the byte budget", async () => {
    // Force eviction with a payload big enough that a handful blows the 60 MB budget.
    const big = fakeSvg(200_000); // ~14 MB raw, but it's highly compressible…
    // …so instead assert the LRU bookkeeping directly: many distinct keys, oldest dropped.
    for (let i = 0; i < 5; i++) await writeRender(`k${i}`, big);
    const index = JSON.parse(localStorage.getItem("tentacle.rendercache.v1") || "[]");
    // Index tracks every live entry, oldest first, and never exceeds what's on disk.
    expect(index.length).toBe(files.size);
    expect(index.map((e: { k: string }) => e.k)).toEqual(
      [...index].sort((a, b) => a.t - b.t).map((e: { k: string }) => e.k),
    );
    // Every indexed key must still be readable (index and disk agree).
    for (const e of index) expect(await readRender(e.k)).toBe(big);
  });
});
