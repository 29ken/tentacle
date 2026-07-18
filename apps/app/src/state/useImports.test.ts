import { describe, expect, it } from "vitest";
import { base64FromBytes, bytesFromBase64, hashBytes } from "./useImports.ts";

const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

describe("base64 round-trip", () => {
  it("survives arbitrary bytes, including a large buffer past the chunk size", () => {
    const big = new Uint8Array(0x8000 * 2 + 123);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff;
    expect(Array.from(bytesFromBase64(base64FromBytes(big)))).toEqual(Array.from(big));
  });

  it("encodes a known value", () => {
    expect(base64FromBytes(ascii("%PDF"))).toBe("JVBERg==");
    expect(Array.from(bytesFromBase64("JVBERg=="))).toEqual(Array.from(ascii("%PDF")));
  });
});

describe("hashBytes", () => {
  it("is deterministic for the same bytes and differs for different bytes", async () => {
    const a = ascii("one and the same PDF scan");
    const b = ascii("one and the same PDF scan");
    const c = ascii("a different scan entirely");
    expect(await hashBytes(a)).toBe(await hashBytes(b));
    expect(await hashBytes(a)).not.toBe(await hashBytes(c));
  });

  it("produces a hex string", async () => {
    expect(await hashBytes(ascii("x"))).toMatch(/^[0-9a-f]+$/);
  });
});
