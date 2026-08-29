/**
 * Byte-compare two frames — the "this pass left the image untouched" and "these
 * two paths produced bit-identical output" assertions in the scan tests.
 *
 * WHY NOT `expect(a).toEqual(b)`: vitest's deep equality walks a typed array one
 * element at a time through its generic object comparator. A 320x240 RGBA frame
 * is 307,200 elements, which is about a second of pure matcher time per
 * assertion — invisible on an idle laptop, but over the 5s per-test timeout once
 * the self-hosted runner is running the rest of the suite alongside it. That is
 * what "Test timed out in 5000ms" on expose.test.ts was: not a slow or hung
 * exposure pass (it is a histogram and a LUT over the same frame, ~1ms), just
 * the assertion. A tight index loop is the same comparison in under a
 * millisecond, and still says WHERE the frames diverged.
 */

/** `""` when every byte matches, otherwise a description of the first mismatch.
 *  Assert with `expect(pixelDiff(after, before)).toBe("")`. */
export function pixelDiff(actual: Uint8ClampedArray, expected: Uint8ClampedArray): string {
  if (actual.length !== expected.length) {
    return `length ${actual.length}, expected ${expected.length}`;
  }
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      const channel = ["r", "g", "b", "a"][i % 4];
      return `pixel ${i >> 2} ${channel}: ${actual[i]}, expected ${expected[i]}`;
    }
  }
  return "";
}
