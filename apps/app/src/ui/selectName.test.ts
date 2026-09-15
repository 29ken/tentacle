/**
 * What a screen reader is told a themed dropdown IS.
 *
 * A native <select> announces its label and its current value together —
 * "Instrument, Violin, pop-up button". The themed replacement is a <button>, and a
 * button's accessible name follows the accname algorithm: aria-label, when
 * present, REPLACES the content. So naming the trigger with the caller's label
 * fixed "Violin, pop-up button" (what is chosen, not what for) by producing
 * "Instrument, pop-up button" (what for, not what is chosen) — and with `title`
 * carrying the same words, VoiceOver read the purpose twice and the selection
 * never. Both halves have to be in the name, and the browser only builds a name
 * from several pieces through aria-labelledby.
 *
 * There is no DOM harness in this project, but the name is decided by the markup
 * alone, so the markup is rendered to a string and read the way the algorithm
 * would read it: the trigger must reference, in order, a node holding the label
 * and the node holding the value, and must carry no aria-label of its own to
 * override them.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MultiSelect } from "./MultiSelect.tsx";
import { Select } from "./Select.tsx";

const OPTIONS = [
  { value: "violin", label: "Violin" },
  { value: "viola", label: "Viola" },
];

/** The trigger button's opening tag, its attributes, and the text of each id it names. */
function trigger(html: string) {
  const tag = /<button\b[^>]*class="select-trigger"[^>]*>/.exec(html)?.[0];
  expect(tag, "no trigger rendered").toBeDefined();
  const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag!)?.[1];
  const named = (attr("aria-labelledby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => {
      const el = new RegExp(`<[a-z]+\\b[^>]*\\sid="${id.replace(/[:]/g, "\\$&")}"[^>]*>([^<]*)<`).exec(html);
      expect(el, `aria-labelledby names ${id}, which is not in the markup`).not.toBeNull();
      return el![1];
    });
  return { tag: tag!, ariaLabel: attr("aria-label"), named };
}

describe("a themed dropdown's trigger is named", () => {
  it("by its label AND its current value", () => {
    const html = renderToStaticMarkup(
      createElement(Select, {
        value: "viola",
        options: OPTIONS,
        onChange: () => {},
        title: "Your instrument",
        "aria-label": "Your instrument",
      }),
    );
    const t = trigger(html);
    // aria-label would win over aria-labelledby's parts as the button's content
    // does not — the whole point is that nothing overrides the value.
    expect(t.ariaLabel).toBeUndefined();
    expect(t.named).toEqual(["Your instrument", "Viola"]);
  });

  it("without the title repeating the label as a description", () => {
    // A title the browser does not use for the name becomes the button's
    // description, which VoiceOver reads after the name as a hint. The Settings
    // rows pass the same words as title and label, so the label would be heard
    // twice — once inside the name, once as the hint — with the value between.
    const same = trigger(
      renderToStaticMarkup(
        createElement(Select, {
          value: "viola",
          options: OPTIONS,
          onChange: () => {},
          title: "Your instrument",
          "aria-label": "Your instrument",
        }),
      ),
    );
    expect(same.tag.includes("title=")).toBe(false);
    // A title that says something the label does not is still a real hint.
    const differs = trigger(
      renderToStaticMarkup(
        createElement(Select, {
          value: "viola",
          options: OPTIONS,
          onChange: () => {},
          title: "Sets the open strings the tuner listens for",
          "aria-label": "Your instrument",
        }),
      ),
    );
    expect(differs.tag).toContain('title="Sets the open strings the tuner listens for"');
    // And with no label at all the title is the only word on purpose: keep it.
    const only = trigger(
      renderToStaticMarkup(
        createElement(Select, {
          value: "viola",
          options: OPTIONS,
          onChange: () => {},
          title: "Your instrument",
        }),
      ),
    );
    expect(only.tag).toContain('title="Your instrument"');
  });

  it("by its value alone when the caller gave no label", () => {
    // The unlabelled call sites keep the name they had: nothing to reference, so
    // the button's content is the name, exactly as before.
    const html = renderToStaticMarkup(
      createElement(Select, { value: "violin", options: OPTIONS, onChange: () => {} }),
    );
    const t = trigger(html);
    expect(t.ariaLabel).toBeUndefined();
    expect(t.named).toEqual([]);
    expect(t.tag.includes("aria-labelledby")).toBe(false);
    expect(html).toContain(">Violin<");
  });

  it("the same way for the multi-select", () => {
    const html = renderToStaticMarkup(
      createElement(MultiSelect, {
        values: ["violin", "viola"],
        options: OPTIONS,
        onChange: () => {},
        "aria-label": "Instruments",
      }),
    );
    const t = trigger(html);
    expect(t.ariaLabel).toBeUndefined();
    expect(t.named[0]).toBe("Instruments");
    expect(t.named[1]).toMatch(/Violin/);
  });

  it("with each half its own text node, so each still translates", () => {
    // The live translator matches whole text nodes and attribute values against
    // their exact English. One composed string — "Your instrument: Viola" — is in
    // no dictionary, so it would have been the one thing on a translated Settings
    // screen still read out in English.
    const html = renderToStaticMarkup(
      createElement(Select, {
        value: "viola",
        options: OPTIONS,
        onChange: () => {},
        "aria-label": "Your instrument",
      }),
    );
    expect(html).toContain(">Your instrument<");
    expect(html).toContain(">Viola<");
    expect(html).not.toMatch(/Your instrument[^<]*Viola/);
  });
});
