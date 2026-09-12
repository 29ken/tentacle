import { afterEach, describe, expect, it } from "vitest";
import { libraryHold, libraryHoldCopy, noteLibraryPush, resetLibraryHold } from "./syncHold.ts";

function res(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

afterEach(() => resetLibraryHold());

describe("noteLibraryPush", () => {
  it("holds on the consent refusal and on nothing else", () => {
    noteLibraryPush(res(403));
    expect(libraryHold(), "a bare 403 is a revoked token, not a hold").toBeNull();
    noteLibraryPush(res(403, { "X-Consent-Required": "parental_consent_required" }));
    expect(libraryHold()).toBe("parental_consent_required");
  });

  it("clears the moment a write succeeds — consent has landed", () => {
    noteLibraryPush(res(403, { "X-Consent-Required": "age_unknown" }));
    expect(libraryHold()).toBe("age_unknown");
    noteLibraryPush(res(200));
    expect(libraryHold()).toBeNull();
  });

  it("leaves a hold alone across an unrelated failure", () => {
    // Offline after a hold does not mean the hold is over; a 503 says nothing about consent.
    noteLibraryPush(res(403, { "X-Consent-Required": "parental_consent_required" }));
    noteLibraryPush(res(503));
    expect(libraryHold()).toBe("parental_consent_required");
  });
});

describe("libraryHoldCopy", () => {
  it("has a sentence for each hold, in every locale", async () => {
    const sentences = [libraryHoldCopy("age_unknown"), libraryHoldCopy("parental_consent_required")];
    expect(new Set(sentences).size).toBe(2);
    for (const loc of ["es", "fr", "de", "it", "ru", "zh", "ja", "ko"]) {
      const dict = (await import(`../i18n-dict/${loc}.ts`)).default as Record<string, string>;
      for (const s of sentences) {
        expect(dict[s], `${loc}: ${s}`).toBeTruthy();
        expect(dict[s], `${loc} must not ship English`).not.toBe(s);
      }
    }
  });
});
