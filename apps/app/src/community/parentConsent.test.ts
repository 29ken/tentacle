// The one thing that must never happen is the client and the server disagreeing
// about which sign-up a birth date gets: a child sent down the adult path is asked
// for an email the server then keeps on a row it marks pending. So the 13 rule is
// pinned month by month against the server's (test_the_birth_month_decides_the_13_boundary).
import { afterEach, describe, expect, it } from "vitest";

import {
  codeReady,
  completedYears,
  consentPanelState,
  identifierKind,
  looksLikeEmail,
  parentCodeSend,
  providerAgeGateRoute,
  signupPath,
} from "./parentConsent.ts";

const JUNE_2026 = new Date(2026, 5, 15); // months are 0-based: June

describe("signupPath", () => {
  it("moves the boundary to the month, erring young inside the birth month", () => {
    expect(signupPath(2013, 3, JUNE_2026)).toBe("adult"); // 13 in March
    expect(signupPath(2013, 6, JUNE_2026)).toBe("child"); // this month — day unknown
    expect(signupPath(2013, 9, JUNE_2026)).toBe("child"); // 13 in September
    expect(signupPath(2013, null, JUNE_2026)).toBe("adult"); // year only: the old rule
    expect(signupPath(2012, 12, JUNE_2026)).toBe("adult");
    expect(signupPath(2014, 1, JUNE_2026)).toBe("child");
  });

  it("counts completed years the way the server does", () => {
    expect(completedYears(2000, 1, JUNE_2026)).toBe(26);
    expect(completedYears(2000, 6, JUNE_2026)).toBe(25);
    expect(completedYears(2000, 12, JUNE_2026)).toBe(25);
    expect(completedYears(2000, null, JUNE_2026)).toBe(26);
  });

  describe("on the first of a month, ahead of UTC", () => {
    // The server judges the month on its own UTC clock. A device nine hours
    // ahead is already in October for the first nine hours of the month while
    // the server is still in September — the hours in which a child born in
    // September is "adult" on a device reading its local month and "pending"
    // on the server. The client has to read the same clock, whatever the zone.
    const tz = process.env.TZ;
    afterEach(() => {
      process.env.TZ = tz;
    });

    it("still counts a September birth month as not yet passed", () => {
      process.env.TZ = "Asia/Seoul";
      const firstOfOctoberInSeoul = new Date("2026-10-01T02:00:00+09:00"); // 2026-09-30T17:00Z
      expect(firstOfOctoberInSeoul.getMonth() + 1).toBe(10); // the device says October…
      expect(completedYears(2013, 9, firstOfOctoberInSeoul)).toBe(12); // …the rule says September
      expect(signupPath(2013, 9, firstOfOctoberInSeoul)).toBe("child");
    });

    it("and the year, on New Year's Day ahead of UTC", () => {
      process.env.TZ = "Asia/Seoul";
      const newYearInSeoul = new Date("2027-01-01T02:00:00+09:00"); // 2026-12-31T17:00Z
      expect(completedYears(2013, 12, newYearInSeoul)).toBe(12);
      expect(completedYears(2013, null, newYearInSeoul)).toBe(13); // year only: the old rule, on the UTC year
    });
  });
});

describe("providerAgeGateRoute", () => {
  it("exchanges an adult's held token and sends a child to the username sign-up", () => {
    // The token is a verified provider identity — an email of the child's — so a
    // child's answer never retries it: the server would refuse, and the parent
    // path is the only sign-up that takes a parent's address instead.
    expect(providerAgeGateRoute(2013, 3, JUNE_2026)).toBe("exchange");
    expect(providerAgeGateRoute(1990, null, JUNE_2026)).toBe("exchange");
    expect(providerAgeGateRoute(2013, 9, JUNE_2026)).toBe("parent-path");
    expect(providerAgeGateRoute(2013, 6, JUNE_2026)).toBe("parent-path"); // this month: err young
    expect(providerAgeGateRoute(2014, null, JUNE_2026)).toBe("parent-path");
  });
});

describe("the returning form's one identity field", () => {
  it("routes an email to the provider and anything else to the username sign-in", () => {
    expect(identifierKind("anna@example.com")).toBe("email");
    expect(identifierKind("anna.violin")).toBe("username");
    expect(looksLikeEmail("mum@example.com")).toBe(true);
    expect(looksLikeEmail("mum")).toBe(false);
    expect(looksLikeEmail("  mum@example.com  ")).toBe(true);
  });
});

describe("consentPanelState", () => {
  it("shows only for a pending account, and asks for an address when none is on file", () => {
    expect(consentPanelState({ consent_status: "granted", parent_email: "m**@x.com" })).toEqual({
      show: false,
      needsAddress: false,
      sentTo: null,
    });
    expect(consentPanelState({ consent_status: "pending", parent_email: "m**@x.com" })).toEqual({
      show: true,
      needsAddress: false,
      sentTo: "m**@x.com",
    });
    expect(consentPanelState({ consent_status: "pending", parent_email: null })).toEqual({
      show: true,
      needsAddress: true,
      sentTo: null,
    });
    // An older server that sends neither field: nothing to show.
    expect(consentPanelState({}).show).toBe(false);
  });
});

describe("parentCodeSend", () => {
  it("re-sends to the address on file whatever is typed in the replace field", () => {
    // "Send a new code" sits next to a collapsed "Wrong email?" field. A
    // half-typed address in it must not go out as a replacement — and neither
    // must a complete one: only the replace form's own button replaces.
    expect(parentCodeSend("resend", "mu")).toEqual({ ok: true, address: undefined });
    expect(parentCodeSend("resend", "mum@example.com")).toEqual({ ok: true, address: undefined });
    expect(parentCodeSend("resend", "")).toEqual({ ok: true, address: undefined });
  });

  it("only sends a first or replacement address that looks like one", () => {
    expect(parentCodeSend("replace", "mu")).toEqual({ ok: false });
    expect(parentCodeSend("replace", " Mum@example.com ")).toEqual({
      ok: true,
      address: "Mum@example.com",
    });
    expect(parentCodeSend("first", "")).toEqual({ ok: false });
    expect(parentCodeSend("first", "dad@example.com")).toEqual({ ok: true, address: "dad@example.com" });
  });
});

describe("codeReady", () => {
  it("only lets a complete six-digit code spend one of the capped guesses", () => {
    expect(codeReady("123456")).toBe(true);
    expect(codeReady(" 123456 ")).toBe(true);
    expect(codeReady("12345")).toBe(false);
    expect(codeReady("1234567")).toBe(false);
    expect(codeReady("12345a")).toBe(false);
    expect(codeReady("")).toBe(false);
  });
});
