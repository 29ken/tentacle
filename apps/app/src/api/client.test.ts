import { describe, it, expect } from "vitest";
import { isCleartextBase } from "./client.ts";

describe("isCleartextBase", () => {
  it("treats https as encrypted", () => {
    expect(isCleartextBase("https://tentacle.app")).toBe(false);
  });
  it("exempts localhost / loopback", () => {
    expect(isCleartextBase("http://localhost:8000")).toBe(false);
    expect(isCleartextBase("http://127.0.0.1:8000")).toBe(false);
  });
  it("exempts LAN / RFC1918 / link-local / mDNS / tailscale", () => {
    for (const u of [
      "http://192.168.1.5:8000",
      "http://10.0.0.5",
      "http://172.16.0.1",
      "http://172.31.255.1",
      "http://169.254.1.1",
      "http://studio.local",
      "http://100.101.102.103",
    ]) {
      expect(isCleartextBase(u)).toBe(false);
    }
  });
  it("flags http to a public host as cleartext", () => {
    expect(isCleartextBase("http://api.tentacle.app")).toBe(true);
    expect(isCleartextBase("http://203.0.113.7:8000")).toBe(true);
    expect(isCleartextBase("http://172.32.0.1")).toBe(true); // just outside RFC1918
  });
  it("is safe on garbage input", () => {
    expect(isCleartextBase("not a url")).toBe(false);
  });
});
