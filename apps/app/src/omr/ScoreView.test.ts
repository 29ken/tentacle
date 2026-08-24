import { describe, expect, it } from "vitest";
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { applyMeasureNumbering, pinEngravingWidth } from "./ScoreView.tsx";

/**
 * The engraving-width pin. OSMD reads `container.offsetWidth` at the top of every render to
 * derive its page width, so the host's width IS the frozen page — and the two-page spread
 * widens that host to two pages. Without the pin the next render engraved one page twice as
 * wide and the notation ran off the white page card onto the reader grey.
 */
describe("pinEngravingWidth", () => {
  const hostStub = (width: string): HTMLElement =>
    ({ style: { width } }) as unknown as HTMLElement;

  it("engraves at the ENGRAVING width even when the arrangement widened the host", () => {
    const host = hostStub("1920px"); // a two-page spread's box
    let measured = "";
    const osmd = {
      render() {
        measured = host.style.width;
      },
    } as unknown as OpenSheetMusicDisplay;

    pinEngravingWidth(osmd, host, () => 960);
    osmd.render();

    expect(measured).toBe("960px"); // OSMD laid out ONE page
    expect(host.style.width).toBe("1920px"); // …and the spread's box is put straight back
  });

  it("leaves a one-page host exactly as it was", () => {
    const host = hostStub("960px");
    const widths: string[] = [];
    const osmd = {
      render() {
        widths.push(host.style.width);
      },
    } as unknown as OpenSheetMusicDisplay;

    pinEngravingWidth(osmd, host, () => 960);
    osmd.render();
    osmd.render();

    expect(widths).toEqual(["960px", "960px"]);
    expect(host.style.width).toBe("960px");
  });

  it("restores the arrangement even when the render throws", () => {
    const host = hostStub("1920px");
    const osmd = {
      render() {
        throw new Error("teardown mid-render");
      },
    } as unknown as OpenSheetMusicDisplay;

    pinEngravingWidth(osmd, host, () => 960);
    expect(() => osmd.render()).toThrow();
    expect(host.style.width).toBe("1920px");
  });

  it("renders untouched when the engraving width is not yet known", () => {
    const host = hostStub("");
    let measured = "unset";
    const osmd = {
      render() {
        measured = host.style.width;
      },
    } as unknown as OpenSheetMusicDisplay;

    pinEngravingWidth(osmd, host, () => 0);
    osmd.render();

    expect(measured).toBe(""); // no width invented from a zero measurement
  });
});

/**
 * Measure numbering. Page turns are NAMED by measure number (`BreakEditor` asks for one,
 * `pageBreaks.injectBreaks` writes it into the XML), so the sheet must show the number the editor
 * asks for — one per line, on the line it starts, surviving every re-pagination. OSMD's own
 * default sprinkles them every `MeasureNumberLabelOffset` bars instead.
 */
describe("applyMeasureNumbering", () => {
  const rulesStub = (rules: Record<string, unknown>): OpenSheetMusicDisplay =>
    ({ EngravingRules: rules }) as unknown as OpenSheetMusicDisplay;

  it("labels the first bar of each line, and nothing between", () => {
    // OSMD's shipped defaults: numbers on, plus one every 2 bars inside the line.
    const rules = { RenderMeasureNumbers: true, RenderMeasureNumbersOnlyAtSystemStart: false };

    applyMeasureNumbering(rulesStub(rules));

    expect(rules.RenderMeasureNumbersOnlyAtSystemStart).toBe(true);
  });

  it("keeps the numbers drawn at all", () => {
    // A number only at the line start is worthless if nothing is drawn — both rules are ours.
    const rules = { RenderMeasureNumbers: false, RenderMeasureNumbersOnlyAtSystemStart: false };

    applyMeasureNumbering(rulesStub(rules));

    expect(rules.RenderMeasureNumbers).toBe(true);
  });

  it("leaves an OSMD without EngravingRules alone rather than throwing", () => {
    // Same tolerance as `prepareFrozen`, which calls this: an older engine still reads, just at
    // OSMD's own numbering interval.
    expect(() => applyMeasureNumbering({} as unknown as OpenSheetMusicDisplay)).not.toThrow();
  });
});
