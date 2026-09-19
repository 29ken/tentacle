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
import {
  ASSUMED_TAKE_KBPS,
  NEAR_CAP_FRACTION,
  estimatedMaxMinutes,
  nearingCap,
  overCap,
  planTake,
  takeOutcome,
  wholeMb,
} from "./oversizedTake.ts";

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
    // A ninety-minute lesson at WebKit's unrequested AAC rate (192 kbit/s) landed
    // here; at the 64 the recorder now asks for it takes nearly three hours, but
    // a platform that ignores the request is still here. Refusing it was deleting
    // Tuesday's lesson; the take is saved and the player decides.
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

  it("warns on elapsed time while a long take is still recording", () => {
    // The size is unknown until Stop, so the recording screen goes by the clock:
    // the line is gated on nearingCap(elapsedS) and quotes the same estimate.
    expect(VIEW).toMatch(/\{nearingCap\(recorder\.elapsedS\) && \([\s\S]*?Takes over about \{minutes\} minutes may be too big to save/);
    expect(VIEW).toMatch(/minutes: estimatedMaxMinutes\(\)/);
  });

  it("says that line in the live language", () => {
    // Through the component's own `tf` from useTf(), bound in the hook block
    // before the recording branch — not the module function. The screen happens
    // to re-render every second from elapsedS, which would repaint a stale
    // locale by accident; a subscription is what makes it not an accident, and
    // the module function cannot see a dictionary that lands after a switch.
    expect(VIEW).toMatch(
      /export function LessonsView\(\) \{[\s\S]*?const tf = useTf\(\);[\s\S]*?if \(recorder\.status === "recording"\)/,
    );
  });
});

describe("nearing the cap by elapsed time", () => {
  // 80 MiB at the REQUESTED 64 kbit/s (useLessonRecorder asks for it; its test pins
  // the request to this constant) is 174.8 minutes; said as "about 170" (down to a
  // multiple of five) and warned at 90% of that, 153 minutes in.
  const MAX_S = (MAX_UPLOAD_MB * 1024 * 1024 * 8) / (ASSUMED_TAKE_KBPS * 1000);
  const threshold = NEAR_CAP_FRACTION * estimatedMaxMinutes() * 60;

  it("estimates whole minutes under the cap, rounded down to a multiple of five", () => {
    expect(estimatedMaxMinutes()).toBe(Math.floor(MAX_S / 60 / 5) * 5);
    expect(estimatedMaxMinutes() * 60).toBeLessThanOrEqual(MAX_S);
    expect(estimatedMaxMinutes() % 5).toBe(0);
  });

  it("puts the cap where the requested rate puts it", () => {
    // Pinned, not bounded: these are the numbers the screen shows and the device
    // check measures. Had the recorder been left on the platform default — 192
    // kbit/s AAC on iOS — the same cap would be ~58 minutes and this line, first
    // shown at 153, could never appear before the failure it warns of. A change to
    // either input (the cap, the rate) is a change to this test on purpose.
    expect(ASSUMED_TAKE_KBPS).toBe(64);
    expect(estimatedMaxMinutes()).toBe(170);
    expect(threshold).toBe(153 * 60);
    expect(threshold).toBeGreaterThan(90 * 60); // a long lesson still never sees it
  });

  it("is quiet below the threshold, and says so at and past it", () => {
    expect(nearingCap(0)).toBe(false);
    expect(nearingCap(60 * 60)).toBe(false); // a one-hour lesson
    expect(nearingCap(threshold - 1)).toBe(false);
    expect(nearingCap(threshold)).toBe(true);
    expect(nearingCap(threshold + 1)).toBe(true);
    expect(nearingCap(MAX_S)).toBe(true); // at the cap itself — still advisory
  });
});
