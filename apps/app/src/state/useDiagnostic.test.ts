import { beforeEach, describe, expect, it } from "vitest";
import { shouldShowDiagnostic, useDiagnostic } from "./useDiagnostic.ts";
import type { DiagnosticInfo } from "../api/student.ts";

const info = (over: Partial<DiagnosticInfo> = {}): DiagnosticInfo => ({
  probes: [],
  completed_probe_ids: [],
  is_complete: false,
  provisional_level: "",
  ...over,
});

describe("shouldShowDiagnostic", () => {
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
});

describe("useDiagnostic store", () => {
  beforeEach(() => useDiagnostic.setState({ info: info(), loaded: true, dismissed: false }));

  it("dismiss hides for the session", () => {
    useDiagnostic.getState().dismiss();
    expect(useDiagnostic.getState().dismissed).toBe(true);
  });

  it("markComplete flips is_complete without a network round-trip", () => {
    useDiagnostic.getState().markComplete();
    expect(useDiagnostic.getState().info?.is_complete).toBe(true);
  });
});
