/**
 * What `/via/` refuses, plan section 14 (M11).
 *
 * The mini sits inside the owner's home network and on their tailnet, and a
 * via page is fetched by Chrome on the mini. Getting this wrong does not
 * degrade the feature; it turns the daemon into a hole through both networks.
 * So every refused class has a test naming it.
 */
import { describe, expect, it } from "vitest";
import { refuse, refuseAddress, refusalReason } from "../src/via/guard.ts";

describe("addresses via will not fetch", () => {
  it("refuses anything that is not http or https", () => {
    for (const url of [
      "file:///etc/passwd",
      "ftp://example.com/x",
      "chrome://settings",
      "devtools://devtools/bundled/inspector.html",
      "data:text/html,<h1>hi",
      "javascript:alert(1)",
      "about:blank",
    ]) {
      expect(refuse(url), url).toBe("scheme");
    }
  });

  it("refuses loopback, in every spelling", () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://127.1.2.3/",
      "https://[::1]/",
      "http://0.0.0.0/",
      "http://localhost:7700/api/status",
      "http://anything.localhost/",
      // URL normalises this to ::ffff:7f00:1, which is the form the guard
      // actually sees and the form a naive regex misses.
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
    ]) {
      expect(refuse(url), url).toMatch(/loopback|local_name/);
    }
  });

  it("refuses link-local", () => {
    // 169.254.169.254 is the cloud metadata address, and the reason this class
    // of bug has a name.
    expect(refuse("http://169.254.169.254/latest/meta-data/")).toBe("link_local");
    expect(refuse("http://[fe80::1]/")).toBe("link_local");
  });

  it("refuses the home network", () => {
    for (const url of [
      "http://192.168.1.1/",
      "http://192.168.0.254/admin",
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "https://[fd00::1]/",
      // 10.0.0.1 in the form URL actually produces for a mapped address.
      "http://[::ffff:a00:1]/",
    ]) {
      expect(refuse(url), url).toBe("private");
    }
  });

  it("refuses the tailnet, which is where the daemon itself lives", () => {
    for (const url of ["http://100.64.0.1/", "http://100.102.143.86:7700/api/status", "http://100.127.255.255/"]) {
      expect(refuse(url), url).toBe("cgnat");
    }
  });

  it("refuses .local and .localhost names", () => {
    for (const url of ["http://mini.local/", "http://printer.local:631/", "http://x.localhost/"]) {
      expect(refuse(url), url).toBe("local_name");
    }
  });

  it("refuses the daemon's own address by name as well as by number", () => {
    expect(refuse("https://onebrowser.example.net/api/status", "onebrowser.example.net")).toBe("daemon");
    // And the numeric form is refused by its range even without being told.
    expect(refuse("http://100.102.143.86:7700/")).toBe("cgnat");
  });

  it("refuses what is not a URL at all", () => {
    for (const url of ["", "not a url", "http://", "://x"]) {
      expect(refuse(url), JSON.stringify(url)).toMatch(/unusable|scheme/);
    }
  });

  it("allows ordinary public addresses, or the feature does nothing", () => {
    for (const url of [
      "https://www.nytimes.com/2026/09/06/x.html",
      "http://example.com/",
      "https://scholar.archive.org/search?q=x",
      "https://8.8.8.8/",
      "https://172.32.0.1/",
      "https://100.63.255.255/",
      "https://100.128.0.1/",
    ]) {
      expect(refuse(url), url).toBeNull();
    }
  });

  it("gives every refusal a sentence the owner can read", () => {
    for (const refusal of [
      "scheme", "loopback", "link_local", "private", "cgnat", "local_name", "daemon", "unusable",
    ] as const) {
      expect(refusalReason(refusal).length).toBeGreaterThan(10);
    }
  });

  /**
   * The boundaries, because an off-by-one here is the whole bug. 172.16–172.31
   * is private and 172.15 and 172.32 are not; 100.64–100.127 is the tailnet and
   * 100.63 and 100.128 are ordinary internet.
   */
  it("gets the edges of each range right", () => {
    expect(refuse("http://172.15.255.255/")).toBeNull();
    expect(refuse("http://172.16.0.0/")).toBe("private");
    expect(refuse("http://172.31.255.255/")).toBe("private");
    expect(refuse("http://172.32.0.0/")).toBeNull();
    expect(refuse("http://100.63.255.255/")).toBeNull();
    expect(refuse("http://100.64.0.0/")).toBe("cgnat");
    expect(refuse("http://100.127.255.255/")).toBe("cgnat");
    expect(refuse("http://100.128.0.0/")).toBeNull();
  });

  /**
   * 192.0.0.0/24 and 192.0.2.0/24 are special; the rest of 192.0.0.0/16 is
   * public. The guard claimed the whole /16 until 5 October 2026 and refused
   * Longreads, which Automattic serves from 192.0.79.32/33.
   */
  it("refuses only the two special /24s inside 192.0.0.0/16", () => {
    expect(refuse("http://192.0.0.1/")).toBe("private");
    expect(refuse("http://192.0.0.255/")).toBe("private");
    expect(refuse("http://192.0.2.1/")).toBe("private");
    expect(refuse("http://192.0.2.255/")).toBe("private");
    expect(refuse("http://192.0.1.1/")).toBeNull();
    expect(refuse("http://192.0.3.0/")).toBeNull();
    expect(refuse("http://192.0.79.33/")).toBeNull();
    expect(refuse("http://192.0.255.255/")).toBeNull();
  });
});

/**
 * The other end of the guard: the address a connection actually reached.
 *
 * The URL check cannot catch a public name pointing at a private address. This
 * runs once Chrome has resolved, so it costs no second lookup and cannot race.
 */
describe("addresses a connection actually reached", () => {
  it("refuses the same classes the URL check does", () => {
    expect(refuseAddress("127.0.0.1")).toBe("loopback");
    expect(refuseAddress("192.168.1.1")).toBe("private");
    expect(refuseAddress("10.0.0.1")).toBe("private");
    expect(refuseAddress("169.254.169.254")).toBe("link_local");
    expect(refuseAddress("100.64.0.1")).toBe("cgnat");
    expect(refuseAddress("::1")).toBe("loopback");
    expect(refuseAddress("fd00::1")).toBe("private");
  });

  it("allows an ordinary public address", () => {
    expect(refuseAddress("93.184.216.34")).toBeNull();
    expect(refuseAddress("8.8.8.8")).toBeNull();
  });

  // The case that was refused: longreads.com, as Chrome connected to it.
  it("allows Longreads' address, and still refuses the special /24s beside it", () => {
    expect(refuseAddress("192.0.79.33")).toBeNull();
    expect(refuseAddress("192.0.79.32")).toBeNull();
    expect(refuseAddress("192.0.0.170")).toBe("private");
    expect(refuseAddress("192.0.2.10")).toBe("private");
    expect(refuseAddress("::ffff:192.0.79.33")).toBeNull();
  });

  it("says nothing when there is no address to judge", () => {
    // A response with no server address is not evidence of anything, and
    // refusing on it would break every page rather than protect one.
    for (const value of ["", "  ", "not-an-address"]) {
      expect(refuseAddress(value), JSON.stringify(value)).toBeNull();
    }
  });
});

/**
 * The daemon refusing to fetch itself.
 *
 * Asking the proxy for its own address is a loop at best; at worst it is asking
 * it to fetch `/api` from inside a request that already carries the reader's
 * cookie. Once `tailscale serve` is in front there are two names to refuse
 * rather than one.
 */
describe("the daemon's own addresses", () => {
  const selves = ["100.102.143.86", "https://mini.example.ts.net"];

  it("refuses the bind address and the public origin alike", () => {
    expect(refuse("http://100.102.143.86:7700/api/status", selves)).toBe("daemon");
    expect(refuse("https://mini.example.ts.net/via/", selves)).toBe("daemon");
    expect(refuse("https://mini.example.ts.net/api/events", selves)).toBe("daemon");
  });

  it("takes the public origin as an origin or as a bare host", () => {
    expect(refuse("https://mini.example.ts.net/x", ["mini.example.ts.net"])).toBe("daemon");
  });

  it("still lets ordinary addresses through", () => {
    expect(refuse("https://www.nytimes.com/", selves)).toBeNull();
    // A different machine on the same tailnet is refused by its range, not by
    // being named here.
    expect(refuse("https://other.example.ts.net/", selves)).toBeNull();
  });
});
