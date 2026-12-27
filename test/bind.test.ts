import { describe, expect, it } from "vitest";
import { BindError, isTailnetAddress, localAddresses, resolveBind } from "../src/net/bind.ts";

describe("isTailnetAddress", () => {
  it("accepts the 100.64.0.0/10 range and nothing else", () => {
    for (const address of ["100.64.0.1", "100.101.102.103", "100.127.255.255"]) {
      expect(isTailnetAddress(address), address).toBe(true);
    }
    for (const address of ["100.63.255.255", "100.128.0.1", "192.168.40.201", "10.0.0.1", "not.an.ip"]) {
      expect(isTailnetAddress(address), address).toBe(false);
    }
  });
});

describe("resolveBind", () => {
  it("says clearly what to do when tailscale is not installed", () => {
    // Tailscale is a later milestone; on a host without it this is the expected path.
    if (localAddresses().some((a) => isTailnetAddress(a.address))) return;
    let error: BindError | undefined;
    try {
      resolveBind("tailscale", "/Users/me/.config/onebrowser/profiles.yaml");
    } catch (e) {
      error = e as BindError;
    }
    expect(error).toBeInstanceOf(BindError);
    expect(error!.message).toContain("100.64.0.0/10");
    expect(error!.message).toContain("milestone M7");
    expect(error!.message).toContain("/Users/me/.config/onebrowser/profiles.yaml");
  });

  it("accepts an explicit address this host owns and adds loopback", () => {
    const resolved = resolveBind("127.0.0.1");
    expect(resolved).toEqual({ address: "127.0.0.1", hosts: ["127.0.0.1"], source: "explicit" });
  });

  it("listens on the bind address and loopback, never on 0.0.0.0", () => {
    const lan = localAddresses().find((a) => a.family === "IPv4" && !a.internal);
    if (!lan) return;
    const resolved = resolveBind(lan.address);
    expect(resolved.hosts).toEqual([lan.address, "127.0.0.1"]);
    expect(resolved.hosts).not.toContain("0.0.0.0");
  });

  it("refuses an address this host does not have", () => {
    expect(() => resolveBind("203.0.113.7")).toThrow(/not an address on this host/);
  });
});
