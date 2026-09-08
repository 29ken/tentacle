/**
 * The live DOM translator's two costs, and when it is allowed to pay them.
 *
 * `startI18n` runs on every launch, for every user, and the default language is
 * English — for which the translator can only ever hand each string back
 * unchanged. So the MutationObserver must not be watching until a language is
 * actually chosen, and a dictionary chunk that will not load must be asked for
 * once and then left alone.
 *
 * There is no DOM here (no jsdom in this project), so the document, the observer
 * and the window are stubbed down to what the module touches: `walk` bails on the
 * first node whose nodeType is not ELEMENT_NODE, which a bare object is.
 */
import { afterEach, expect, it, vi } from "vitest";
import type { Locale } from "./i18n.ts";

interface Watch {
  observed: number;
  disconnected: number;
}

/** The stubbed globals, plus a count of what the observer was asked to do. */
function stubDom(): Watch {
  const watch: Watch = { observed: 0, disconnected: 0 };
  class FakeObserver {
    constructor(_cb: unknown) {}
    observe() {
      watch.observed++;
    }
    disconnect() {
      watch.disconnected++;
    }
  }
  vi.stubGlobal("MutationObserver", FakeObserver);
  vi.stubGlobal("Node", { TEXT_NODE: 3, ELEMENT_NODE: 1 });
  vi.stubGlobal("document", { body: {}, documentElement: {} });
  vi.stubGlobal("window", { addEventListener: () => {} });
  return watch;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

it("watches nothing until a language other than English is chosen", async () => {
  const watch = stubDom();
  const { startI18n, useLocale } = await import("./i18n.ts");

  expect(useLocale.getState().locale).toBe("en"); // the default, and no dictionary
  startI18n();
  expect(watch.observed, "the English default is paying for a document observer").toBe(0);

  useLocale.getState().setLocale("ja");
  expect(watch.observed).toBe(1);

  // …and back to English: the restoring pass happens, then nothing is left running.
  useLocale.getState().setLocale("en");
  expect(watch.disconnected).toBe(1);

  useLocale.getState().setLocale("ja");
  expect(watch.observed).toBe(2);
});

it("asks for a dictionary chunk that will not load exactly once", async () => {
  stubDom();
  const { startI18n, useLocale, dictFailed } = await import("./i18n.ts");
  startI18n();

  // A locale with no chunk stands in for the real cases: a deploy that rotated
  // the hashes under a cached bundle, or a first launch with no connection.
  const missing = "xx" as Locale;
  useLocale.getState().setLocale(missing);
  await vi.waitFor(() => expect(dictFailed(missing)).toBe(true));

  // Every graded run ends in another translateNow, i.e. another ensureDict. The
  // latch is what stops that re-fetching the same missing chunk for ever.
  useLocale.getState().setLocale("en");
  useLocale.getState().setLocale(missing);
  expect(dictFailed(missing)).toBe(true);
});
