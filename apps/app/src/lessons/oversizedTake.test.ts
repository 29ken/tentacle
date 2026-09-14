/**
 * A recording over the upload cap: refused when it is an import, KEPT when it is
 * the recorder's own take — the one recording that cannot be made again.
 *
 * The rule is a pure function; the view's wiring of it (the recorder's every exit
 * is a capture, the unfinished-lesson card refuses to send an oversized one) is
 * pinned by scanning the source, as the studio takeovers' Back claims are, since
 * there is no component harness here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_MB } from "../api/lessons.ts";
import { overCap, planTake, takeOutcome, wholeMb } from "./oversizedTake.ts";

const CAP = MAX_UPLOAD_MB * 1024 * 1024;
const VIEW = readFileSync(new URL("./LessonsView.tsx", import.meta.url), "utf8");

describe("planTake", () => {
  it("processes anything under the cap, whatever its source", () => {
    expect(planTake(CAP, "capture")).toBe("process");
    expect(planTake(CAP, "import")).toBe("process");
    expect(planTake(0, "capture")).toBe("process");
  });

  it("refuses an oversized import — the file is still where it came from", () => {
    expect(planTake(CAP + 1, "import")).toBe("refuse");
  });

  it("keeps an oversized capture — nothing else has those bytes", () => {
    // A ninety-minute lesson at WebKit's AAC rate lands here. Refusing it was
    // deleting Tuesday's lesson; the take is saved and the player decides.
    expect(planTake(CAP + 1, "capture")).toBe("keep");
    expect(planTake(3 * CAP, "capture")).toBe("keep");
  });

  it("measures the cap the way the upload does", () => {
    expect(overCap(CAP)).toBe(false);
    expect(overCap(CAP + 1)).toBe(true);
    expect(wholeMb(92 * 1024 * 1024 + 1000)).toBe(92);
  });
});

describe("takeOutcome", () => {
  it("sends a take under the cap whether or not the store took it", () => {
    // A failed write costs an ordinary take only its retry: the blob is still in
    // memory and goes up from there.
    expect(takeOutcome("process", true)).toBe("send");
    expect(takeOutcome("process", false)).toBe("send");
  });

  it("calls an oversized capture kept only once the store has it", () => {
    expect(takeOutcome("keep", true)).toBe("kept");
  });

  it("calls an oversized capture lost when the store refused it", () => {
    // IndexedDB refuses an over-quota blob with an abort, and a blob over the upload
    // cap is the size at which iOS quota bites. No marker was written, so no card
    // will ever show; "kept on this device" here would be a promise about bytes
    // that nothing holds.
    expect(takeOutcome("keep", false)).toBe("lost");
  });
});

describe("the view", () => {
  it("treats every exit of the recorder as a capture", () => {
    // onCaptured is the interruption and unmount path; stopAndProcess is Stop.
    // Both hand the recorder's take to preserve() as a capture, never as an import.
    expect(VIEW).toMatch(/onCaptured: \(audio, ext\) => void preserve\(audio, ext, "capture"\)/);
    expect(VIEW).toMatch(/await ingest\(blob, recorder\.ext, "capture"\)/);
    // The recorder's take must never go through the import's refusal.
    expect(VIEW).not.toMatch(/preserve\(audio, ext\)\)/);
  });

  it("tells the player what became of an oversized capture from the store's answer", () => {
    // preserve() decides the banner from takeOutcome(plan, stored), where `stored`
    // is set only after setPending ran inside the try — never from the plan alone,
    // which would say "kept" over a write the store refused.
    expect(VIEW).toMatch(/let stored = false;[\s\S]*?setPending\(\{[\s\S]*?\}\);\s*stored = true;\s*\} catch/);
    expect(VIEW).toMatch(/const outcome = takeOutcome\(plan, stored\)/);
    expect(VIEW).toMatch(
      /setError\(outcome === "kept" \? oversizedKeptMessage\(audio\.size\) : oversizedLostMessage\(audio\.size\)\)/,
    );
    expect(VIEW).not.toMatch(/if \(plan === "keep"\)/);
  });

  it("keeps the send button off an oversized pending recording", () => {
    // The card reads the marker's size: over the cap it says so and offers only
    // Discard — "Finish processing" would fail every time it was tapped.
    expect(VIEW).toMatch(/const pendingOverCap = pending !== null && overCap\(pending\.sizeBytes\)/);
    expect(VIEW).toMatch(/\{!pendingOverCap && \([\s\S]*?Finish processing/);
  });
});
