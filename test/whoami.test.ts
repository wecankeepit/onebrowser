/**
 * Who the daemon thinks a request is from, M25.
 *
 * The token is a nuisance to type, and given the tailnet it can be done without: a bearer
 * token in `localStorage` authenticates whoever holds the string, while
 * Tailscale authenticates a device enrolled by a named user and revocable from
 * an admin console.
 *
 * This file is the measurement before that design, and the honesty after it.
 * The manager's third constraint on any identity scheme is **say who it thinks
 * you are**, because a silent grant is indistinguishable from no check at all.
 */
import { describe, expect, it } from "vitest";
import {
  arrivalOf,
  describeIdentity,
  isTailnetAddress,
  tailscaleHeaders,
  whoisAddress,
} from "../src/api/whoami.ts";

describe("which addresses Tailscale could know about", () => {
  it("knows its own range", () => {
    expect(isTailnetAddress("100.102.143.86")).toBe(true);
    expect(isTailnetAddress("100.84.65.35")).toBe(true);
    expect(isTailnetAddress("fd7a:115c:a1e0::aa38:8f57")).toBe(true);
  });

  it("does not mistake loopback or the ordinary internet for the tailnet", () => {
    expect(isTailnetAddress("127.0.0.1")).toBe(false);
    expect(isTailnetAddress("::1")).toBe(false);
    expect(isTailnetAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isTailnetAddress("192.168.1.5")).toBe(false);
    expect(isTailnetAddress("100.200.1.1"), "100.x outside the CGNAT range").toBe(false);
    expect(isTailnetAddress("8.8.8.8")).toBe(false);
  });
});

describe("how a request got here", () => {
  it("calls a proxied one relayed, whatever address it came from", () => {
    expect(arrivalOf({ "x-forwarded-for": "100.84.65.35" }, "127.0.0.1")).toBe("relayed");
    expect(arrivalOf({ forwarded: "for=100.84.65.35" }, "127.0.0.1")).toBe("relayed");
  });

  it("calls a tailnet peer direct and the mini itself loopback", () => {
    expect(arrivalOf({}, "100.84.65.35")).toBe("direct");
    expect(arrivalOf({}, "127.0.0.1")).toBe("loopback");
  });

  it("takes a caller that is gone already, and so has no address, for nobody on this computer", () => {
    expect(arrivalOf({}, undefined)).toBe("direct");
    expect(arrivalOf({ "x-forwarded-for": "100.84.65.35" }, undefined)).toBe("direct");
  });
});

describe("what the answer says", () => {
  it("names the account when the proxy said one", () => {
    const said = describeIdentity("relayed", { "tailscale-user-login": "someone@example.com" }, null);
    expect(said).toContain("tailscale serve");
    expect(said).toContain("someone@example.com");
  });

  /**
   * And says so plainly when nobody knows. This is the sentence that matters:
   * an identity scheme whose failure looks like its success is not a check.
   */
  it("says nobody knows, rather than saying nothing", () => {
    expect(describeIdentity("relayed", {}, null)).toContain("nobody knows who this is");
    expect(describeIdentity("direct", {}, null)).toContain("could not say whose address it is");
    expect(describeIdentity("loopback", {}, null)).toContain("something on the mini itself");
  });

  it("names the machine and the user for a direct peer", () => {
    const said = describeIdentity("direct", {}, { machine: "tab.example.ts.net", user: "a@b.c" });
    expect(said).toContain("tab.example.ts.net");
    expect(said).toContain("a@b.c");
  });
});

describe("asking Tailscale about an address", () => {
  const answer = JSON.stringify({
    Node: { Name: "someone-tab-s9-ultra.taila5e8c9.ts.net." },
    UserProfile: { LoginName: "someone.example@gmail.example" },
  });

  it("reads the machine and the user, without the trailing dot", async () => {
    expect(await whoisAddress("100.84.65.35", async () => answer)).toEqual({
      machine: "someone-tab-s9-ultra.taila5e8c9.ts.net",
      user: "someone.example@gmail.example",
    });
  });

  /** It is never asked about an address it could not answer for. */
  it("does not ask about loopback at all", async () => {
    let asked = false;
    expect(
      await whoisAddress("127.0.0.1", async () => {
        asked = true;
        return answer;
      }),
    ).toBeNull();
    expect(asked, "loopback is the proxy, not the caller").toBe(false);
  });

  /**
   * **Null is not an identity.** Tailscale not running, the binary absent, an
   * address it does not know, output that does not parse — every one of them is
   * "we do not know", and a caller that treated any of them as a kind of yes
   * would be a silent grant.
   */
  it("answers null for everything it cannot establish", async () => {
    expect(await whoisAddress("100.84.65.35", async () => "not json")).toBeNull();
    expect(await whoisAddress("100.84.65.35", async () => "{}")).toBeNull();
    expect(
      await whoisAddress("100.84.65.35", async () => {
        throw new Error("tailscale: command not found");
      }),
    ).toBeNull();
  });
});

describe("which headers are reported", () => {
  it("reports the ones that were there, and invents none", () => {
    expect(
      tailscaleHeaders({ "tailscale-user-login": "a@b.c", "x-forwarded-for": "100.1.1.1" }),
    ).toEqual({ "tailscale-user-login": "a@b.c" });
    expect(tailscaleHeaders({})).toEqual({});
    expect(tailscaleHeaders({ "tailscale-user-login": "" })).toEqual({});
  });
});

describe("a caller claiming to be somebody else", () => {
  const forged = {
    "x-forwarded-for": "100.1.2.3",
    "tailscale-user-login": "someone-else@example.com",
  };

  it("is not called relayed just because it says it was", () => {
    expect(arrivalOf(forged, "100.84.65.35")).toBe("direct");
  });

  it("gets no identity from headers it set itself", () => {
    const said = describeIdentity("direct", tailscaleHeaders(forged), null);
    expect(said).not.toContain("someone-else@example.com");
    expect(said).toContain("could not say whose address it is");
  });

  /**
   * And the real peer wins. A direct caller that forges a login is still
   * identified as the address it actually came from — the header is reported,
   * because hiding it would lose the evidence, and simply not believed.
   */
  it("is identified by the address it really came from", () => {
    const said = describeIdentity("direct", tailscaleHeaders(forged), {
      machine: "tab.example.ts.net",
      user: "real@example.com",
    });
    expect(said).toContain("real@example.com");
    expect(said).not.toContain("someone-else@example.com");
  });

  /**
   * The headers are believed from loopback, and only there — which is the one
   * place they can only have come from this machine.
   */
  it("believes them from loopback, where only this machine can be", () => {
    expect(arrivalOf(forged, "127.0.0.1")).toBe("relayed");
    expect(describeIdentity("relayed", tailscaleHeaders(forged), null)).toContain(
      "someone-else@example.com",
    );
  });

  /**
   * Anything that is neither loopback nor the tailnet is "we do not know"
   * rather than a third kind of trust. Nothing should reach the daemon that
   * way, and a surprise is not a reason to believe somebody.
   */
  it("fails closed on an address it does not recognise", () => {
    expect(arrivalOf(forged, "192.168.1.5")).toBe("direct");
    expect(describeIdentity(arrivalOf(forged, "192.168.1.5"), tailscaleHeaders(forged), null)).not.toContain(
      "someone-else@example.com",
    );
  });
});
