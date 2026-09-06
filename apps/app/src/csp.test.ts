/**
 * The Content-Security-Policy in index.html.
 *
 * Read out of the file rather than asserted as a string constant, the same shape as
 * styles.test.ts reading the palette out of styles.css — editing the policy is what
 * fails here, not restating it.
 *
 * Two things this guards, both of which fail silently in the app rather than loudly:
 *
 *  1. **Inline scripts.** The policy is STRIPPED for the dev server (vite.config.ts —
 *     @vitejs/plugin-react's Refresh preamble is an inline module script), so an inline
 *     <script> or on*= handler added to index.html would work perfectly in `npm run dev`
 *     and be blocked in the shipped app. Nothing else would catch that.
 *  2. **The strip itself.** Reformat the meta tag and vite.config.ts's regex can stop
 *     matching it, at which point the dev server serves an enforcing policy and the dev
 *     app boots blank. The last case here runs the config's OWN regex against the real
 *     tag, so the two cannot drift apart.
 *
 * The sources are not arbitrary — each is demanded by something in the app, and the
 * comment above the tag says which. These assert the ones whose removal would break a
 * feature (or whose addition would give the policy away).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const VITE_CONFIG = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");

/** index.html with every HTML comment removed — the policy lives in an attribute, the
 *  rationale lives in a comment, and only one of them is machine-readable. */
const MARKUP = HTML.replace(/<!--[\s\S]*?-->/g, "");

function policy(): string {
  const m = MARKUP.match(/http-equiv="Content-Security-Policy"\s*\n?\s*content="([^"]+)"/);
  if (!m) throw new Error("no Content-Security-Policy meta in index.html");
  return m[1].replace(/\s+/g, " ").trim();
}

function directive(name: string): string {
  const found = policy()
    .split(";")
    .map((d) => d.trim())
    .find((d) => d === name || d.startsWith(`${name} `));
  if (found === undefined) throw new Error(`no ${name} directive`);
  return found;
}

describe("index.html carries a CSP", () => {
  it("declares one", () => {
    expect(policy()).toContain("default-src 'self'");
  });

  it("has no inline script, style or event handler to be blocked by it", () => {
    // Dev strips the policy, so these only fail in the shipped app.
    expect(MARKUP).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(MARKUP).not.toMatch(/<style[\s>]/i);
    expect(MARKUP).not.toMatch(/\son[a-z]+\s*=/i);
  });
});

describe("the directives the app actually depends on", () => {
  it("keeps inline scripts out — the reason the policy exists", () => {
    expect(directive("script-src")).not.toContain("'unsafe-inline'");
  });

  it("allows the WASM pdf.js needs to decode IMSLP scans", () => {
    // 'unsafe-eval' covers WebKit before 16.4, which does not know the narrow keyword.
    expect(directive("script-src")).toContain("'wasm-unsafe-eval'");
    expect(directive("script-src")).toContain("'unsafe-eval'");
  });

  it("allows the inline styles OSMD's innerHTML round-trip re-parses", () => {
    expect(directive("style-src")).toContain("'unsafe-inline'");
  });

  it("allows data: and blob: images — avatars, canvases, page renders, OSMD's cursor", () => {
    expect(directive("img-src")).toContain("data:");
    expect(directive("img-src")).toContain("blob:");
  });

  it("allows blob: audio, which is every <audio> in the app", () => {
    expect(directive("media-src")).toContain("blob:");
  });

  it("leaves connect-src open for the Settings LAN server override", () => {
    // api/client.ts accepts RFC1918 / *.local / Tailscale addresses, which a CSP source
    // list cannot express. Narrowing this kills that feature without a word.
    expect(directive("connect-src")).toContain("http:");
    expect(directive("connect-src")).toContain("https:");
  });

  it("allows pdf.js's blob: worker fallback, with the pre-worker-src spelling too", () => {
    expect(directive("worker-src")).toContain("blob:");
    expect(directive("child-src")).toContain("blob:");
  });

  it("frames every IMSLP TLD the native controller allows", () => {
    // IMSLP redirects between them; allowing only imslp.org blanks the reader iframe.
    for (const tld of ["org", "eu", "info", "net", "ca"]) {
      expect(directive("frame-src")).toContain(`https://imslp.${tld}`);
      expect(directive("frame-src")).toContain(`https://*.imslp.${tld}`);
    }
  });

  it("shuts the cheap doors", () => {
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("base-uri")).toBe("base-uri 'none'");
    expect(directive("form-action")).toBe("form-action 'self'");
  });
});

describe("the dev-server strip in vite.config.ts", () => {
  it("still matches the tag as index.html writes it", () => {
    const m = VITE_CONFIG.match(/html\.replace\(\s*\/(.+?)\/\s*,\s*""\s*\)/);
    if (!m) throw new Error("no CSP strip in vite.config.ts — did the plugin move?");
    const stripped = HTML.replace(new RegExp(m[1]), "");
    expect(stripped).not.toContain('http-equiv="Content-Security-Policy"');
  });
});
