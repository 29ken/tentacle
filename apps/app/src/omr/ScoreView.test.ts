import { describe, expect, it } from "vitest";
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { pinEngravingWidth } from "./ScoreView.tsx";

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
