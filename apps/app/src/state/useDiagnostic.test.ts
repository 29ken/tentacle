import { beforeEach, describe, expect, it } from "vitest";
import {
  advanceProbeIndex,
  completedProbeIds,
  coreProbes,
  nextProbeIndex,
  shouldShowDiagnostic,
  useDiagnostic,
} from "./useDiagnostic.ts";
import type { DiagnosticInfo, DiagnosticProbe } from "../api/student.ts";

const probe = (id: string): DiagnosticProbe => ({
  id,
  title: id,
  instructions: "",
  kind: "scale",
  reveals: [],
});
const PROBES = [probe("a"), probe("b"), probe("c")];

const info = (over: Partial<DiagnosticInfo> = {}): DiagnosticInfo => ({
  probes: [],
  completed_probe_ids: [],
  is_complete: false,
  provisional_level: "",
  ...over,
});

describe("coreProbes", () => {
  it("keeps only the onboarding subset, in the server's order", () => {
    const i = info({ probes: PROBES, core_probe_ids: ["a", "c"] });
    expect(coreProbes(i).map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("falls back to every probe on a server that doesn't send the subset", () => {
    expect(coreProbes(info({ probes: PROBES })).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(coreProbes(info({ probes: PROBES, core_probe_ids: [] })).map((p) => p.id))
      .toEqual(["a", "b", "c"]);
  });

  it("is empty when signed out", () => {
    expect(coreProbes(null)).toEqual([]);
  });
});

describe("shouldShowDiagnostic", () => {
  it("stops nudging once the CORE probes are done, extended still outstanding", () => {
    const i = info({ probes: PROBES, core_probe_ids: ["a", "b"] });
    // "b" and "a" recorded; "c" is an extended drill and must not hold the nudge open
    expect(shouldShowDiagnostic({ info: i, dismissed: false, localDone: ["a", "b"] })).toBe(false);
    expect(shouldShowDiagnostic({ info: i, dismissed: false, localDone: ["a"] })).toBe(true);
  });

  it("hides when signed out (no info)", () => {
    expect(shouldShowDiagnostic({ info: null, dismissed: false })).toBe(false);
  });
  it("shows when signed in, incomplete, not dismissed", () => {
    expect(shouldShowDiagnostic({ info: info(), dismissed: false })).toBe(true);
  });
  it("hides once dismissed this session", () => {
    expect(shouldShowDiagnostic({ info: info(), dismissed: true })).toBe(false);
  });
  it("hides once complete", () => {
    expect(shouldShowDiagnostic({ info: info({ is_complete: true }), dismissed: false })).toBe(false);
  });
  it("still shows part-way through", () => {
    const s = { info: info({ probes: PROBES, completed_probe_ids: ["a"] }), dismissed: false };
    expect(shouldShowDiagnostic(s)).toBe(true);
  });
  it("hides when every probe is done this session, before the server catches up", () => {
    const s = {
      info: info({ probes: PROBES, completed_probe_ids: ["a"] }),
      dismissed: false,
      localDone: ["b", "c"],
    };
    expect(shouldShowDiagnostic(s)).toBe(false);
  });
});

describe("probe cursor", () => {
  it("counts the server's probes and this session's together", () => {
    const done = completedProbeIds({
      info: info({ probes: PROBES, completed_probe_ids: ["a"] }),
      localDone: ["b"],
    });
    expect([...done].sort()).toEqual(["a", "b"]);
  });

  it("starts at probe 1 for a fresh check", () => {
    expect(nextProbeIndex(PROBES, new Set())).toBe(0);
  });

  it("resumes at the first probe not yet recorded", () => {
    expect(nextProbeIndex(PROBES, new Set(["a"]))).toBe(1);
    expect(nextProbeIndex(PROBES, new Set(["a", "b"]))).toBe(2);
  });

  it("resumes at the gap when a later probe is already done", () => {
    expect(nextProbeIndex(PROBES, new Set(["a", "c"]))).toBe(1);
  });

  it("reports past the end once every probe is done", () => {
    expect(nextProbeIndex(PROBES, new Set(["a", "b", "c"]))).toBe(PROBES.length);
  });

  it("advances to the next probe", () => {
    expect(advanceProbeIndex(PROBES, new Set(["a"]), 0)).toBe(1);
  });

  it("advancing steps over a probe recorded earlier", () => {
    expect(advanceProbeIndex(PROBES, new Set(["a", "b", "c"]), 0)).toBe(PROBES.length);
    expect(advanceProbeIndex(PROBES, new Set(["b", "c"]), 0)).toBe(PROBES.length);
  });

  it("finishes after the last probe", () => {
    expect(advanceProbeIndex(PROBES, new Set(["c"]), 2)).toBe(PROBES.length);
  });
});

describe("useDiagnostic store", () => {
  beforeEach(() =>
    useDiagnostic.setState({ info: info(), loaded: true, dismissed: false, localDone: [] }),
  );

  it("dismiss hides for the session", () => {
    useDiagnostic.getState().dismiss();
    expect(useDiagnostic.getState().dismissed).toBe(true);
  });

  it("markComplete flips is_complete without a network round-trip", () => {
    useDiagnostic.getState().markComplete();
    expect(useDiagnostic.getState().info?.is_complete).toBe(true);
  });

  it("markProbeDone records progress once per probe", () => {
    useDiagnostic.getState().markProbeDone("a");
    useDiagnostic.getState().markProbeDone("a");
    useDiagnostic.getState().markProbeDone("b");
    expect(useDiagnostic.getState().localDone).toEqual(["a", "b"]);
  });

  it("this session's progress survives a refresh that hasn't seen it yet", () => {
    useDiagnostic.getState().markProbeDone("a");
    useDiagnostic.setState({ info: info({ probes: PROBES }), loaded: true }); // as refresh() does
    const s = useDiagnostic.getState();
    expect(nextProbeIndex(PROBES, completedProbeIds(s))).toBe(1);
  });

  it("clearLocalDone drops it when the signed-in user changes", () => {
    useDiagnostic.getState().markProbeDone("a");
    useDiagnostic.getState().clearLocalDone();
    expect(useDiagnostic.getState().localDone).toEqual([]);
  });
});
