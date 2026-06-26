import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectAudioRoute } from "../audio/audioRoute.ts";
import {
  detectHeadphones,
  guideAllowed,
  knownOnSpeaker,
  type HeadphoneStatus,
} from "./headphones.ts";

// The native iOS route is mocked so the web-heuristic tests run with no route
// (as in a browser), and the authoritative tests can pin a route.
vi.mock("../audio/audioRoute.ts", () => ({ detectAudioRoute: vi.fn() }));
const mockRoute = vi.mocked(detectAudioRoute);

function mockOutputs(labels: string[]) {
  const devices = labels.map((label) => ({ kind: "audiooutput", label }));
  vi.stubGlobal("navigator", {
    mediaDevices: { enumerateDevices: () => Promise.resolve(devices) },
  });
}

beforeEach(() => {
  mockRoute.mockResolvedValue(null); // no native route → web heuristic
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("detectHeadphones (web heuristic)", () => {
  it("flags headphones from the device label", async () => {
    mockOutputs(["AirPods Pro", "MacBook Pro Speakers"]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(true);
    expect(s.known).toBe(true);
    expect(s.authoritative).toBe(false);
  });

  it("reports built-in speakers as not headphones", async () => {
    mockOutputs(["MacBook Pro Speakers"]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(true);
  });

  it("is unknown when labels are unavailable", async () => {
    mockOutputs(["", ""]);
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(false);
  });

  it("degrades gracefully without the API", async () => {
    vi.stubGlobal("navigator", {});
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.known).toBe(false);
  });
});

describe("detectHeadphones (native iOS route is authoritative)", () => {
  it("trusts the route over the labels — a speaker route blocks the guide", async () => {
    // Labels would say headphones, but the real route is the speaker: the route wins.
    mockOutputs(["AirPods Pro"]);
    mockRoute.mockResolvedValue({ external: false, port: "Speaker", name: "Speaker" });
    const s = await detectHeadphones();
    expect(s.likely).toBe(false);
    expect(s.authoritative).toBe(true);
    expect(s.reason).toMatch(/speaker/i);
  });

  it("trusts an external route as headphones", async () => {
    mockRoute.mockResolvedValue({
      external: true,
      port: "BluetoothA2DPOutput",
      name: "AirPods Pro",
    });
    const s = await detectHeadphones();
    expect(s.likely).toBe(true);
    expect(s.authoritative).toBe(true);
    expect(s.reason).toBe("AirPods Pro");
  });
});

const speaker: HeadphoneStatus = { likely: false, known: true, authoritative: true, reason: "speaker" };
const phonesAuthoritative: HeadphoneStatus = { likely: true, known: true, authoritative: true, reason: "AirPods" };
const phonesHeuristic: HeadphoneStatus = { likely: true, known: true, authoritative: false, reason: "AirPods" };
const unknownHeuristic: HeadphoneStatus = { likely: false, known: true, authoritative: false, reason: "speakers" };

describe("guideAllowed — the loophole gate", () => {
  it("an authoritative speaker route blocks the guide even if the user confirms headphones", () => {
    expect(guideAllowed(speaker, true)).toBe(false);
    expect(guideAllowed(speaker, false)).toBe(false);
  });

  it("an authoritative headphone route allows the guide without needing confirmation", () => {
    expect(guideAllowed(phonesAuthoritative, false)).toBe(true);
  });

  it("falls back to the honor-system confirmation when detection is not authoritative", () => {
    expect(guideAllowed(unknownHeuristic, true)).toBe(true); // honor system on web
    expect(guideAllowed(unknownHeuristic, false)).toBe(false);
    expect(guideAllowed(phonesHeuristic, false)).toBe(true); // detected on web
    expect(guideAllowed(null, false)).toBe(false);
  });
});

describe("knownOnSpeaker", () => {
  it("is true only for an authoritative speaker route", () => {
    expect(knownOnSpeaker(speaker)).toBe(true);
    expect(knownOnSpeaker(phonesAuthoritative)).toBe(false);
    expect(knownOnSpeaker(unknownHeuristic)).toBe(false); // not authoritative
    expect(knownOnSpeaker(null)).toBe(false);
  });
});
