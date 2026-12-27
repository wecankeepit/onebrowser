/**
 * The idle page, M13.
 *
 * The owner sat down at the mini and found three overlapping windows all
 * titled `about:blank`. This is what they say instead, and the tests are mostly
 * about what it refuses: a token-free page is only safe while nothing but the
 * daemon can reach it.
 */
import { describe, expect, it } from "vitest";
import {
  ago,
  authWord,
  idlePage,
  idleTitle,
  idleUrl,
  isIdlePageUrl,
  isLoopbackRequest,
  type IdleFacts,
} from "../src/api/idle.ts";

const idle: IdleFacts = {
  profile: "pgcmls",
  klass: "subs",
  state: "running",
  auth: "signed in",
  lastActivity: null,
  challenge: null,
};

describe("what the window says", () => {
  it("puts the profile and its state in the title, which is all that is legible from across the desk", () => {
    expect(idleTitle(idle)).toBe("pgcmls · signed in · idle");
  });

  it("says what it is doing instead, when it is doing something", () => {
    const doing = [{ label: "reading nytimes.com", profile: "pgcmls", seconds: 2.1, kind: "drive" as const }];
    expect(idleTitle({ ...idle, doing })).toBe("pgcmls · reading nytimes.com");
  });

  /** A title that changes ten times a second is a title nobody can read. */
  it("keeps the elapsed seconds out of the title", () => {
    const doing = [{ label: "reading nytimes.com", profile: "pgcmls", seconds: 9.9, kind: "drive" as const }];
    expect(idleTitle({ ...idle, doing })).not.toContain("9.9");
  });

  it("still leads with the challenge, which outranks any work", () => {
    const doing = [{ label: "reading nytimes.com", profile: "pgcmls", seconds: 2.1, kind: "drive" as const }];
    expect(idleTitle({ ...idle, doing, challenge: "login — the owner is needed" })).toContain("needs you");
  });

  /**
   * The sentence nothing was saying, M21. This is the window the owner is
   * looking at when they decide to sign in by walking over and typing — which
   * on 15 September is exactly what they did, while the focus guard took the
   * keyboard back ten times.
   */
  it("says how to sign in, on the window they would sign in at", () => {
    const html = idlePage(idle);
    expect(html).toContain("Hand off");
  });

  /** `anon` has nothing to sign into, and a remedy for an impossible problem is noise. */
  it("says nothing of the sort on the anonymous profile", () => {
    expect(idlePage({ ...idle, profile: "anon", klass: "anon" })).not.toContain("Hand off");
  });

  it("lists every running thing in the page, with its seconds", () => {
    const doing = [
      { label: "reading nytimes.com", profile: "pgcmls", seconds: 4.0, kind: "drive" as const },
      { label: "live view · pgcmls", profile: "pgcmls", seconds: 0.5, kind: "live" as const },
    ];
    const html = idlePage({ ...idle, doing });
    expect(html).toContain("reading nytimes.com · 4.0 s");
    expect(html).toContain("live view · pgcmls · 0.5 s");
  });

  /**
   * Faster while something is running, because the elapsed seconds are the
   * point then; slower when idle, because nothing is changing. Both are
   * navigations the pacer deliberately does not count — the first version of
   * this page paced the daemon out of its own day.
   */
  it("refreshes faster while it has something to say", () => {
    const doing = [{ label: "engine google", profile: "pgcmls", seconds: 1, kind: "drive" as const }];
    expect(idlePage({ ...idle, doing })).toContain("content=2");
    expect(idlePage(idle)).toContain("content=10");
  });

  it("says a profile needs the owner when something is waiting", () => {
    expect(idleTitle({ ...idle, challenge: "login — the owner is needed" })).toBe(
      "pgcmls · signed in · needs you",
    );
  });

  /**
   * The owner's second display is dark and these windows sit on it while
   * they work; three bright rectangles is the opposite of unobtrusive. They are
   * the daemon's own windows, so they do not ask the system what to be.
   */
  it("is dark, and does not defer to the system setting", () => {
    const html = idlePage(idle);
    expect(html).toContain("color-scheme:dark");
    expect(html).not.toContain("prefers-color-scheme");
    expect(html).toContain("background:#000");
  });

  it("keeps the challenge readable on a black window", () => {
    const html = idlePage({ ...idle, challenge: "login — the owner is needed" });
    // Dark ink on the warm accent, not the accent on black.
    expect(html).toContain("background:#e0b341");
    expect(html).toContain("color:#16171a");
  });

  /**
   * Every state, not only the idle one. The challenge state used to paint the
   * whole page "#2a1f0d", which is still a lit rectangle on a dark desktop —
   * the exact thing the owner wanted gone. The amber belongs on the tag.
   */
  it("is black whether or not something is waiting", () => {
    expect(idlePage(idle)).toContain("background:#000");
    expect(idlePage({ ...idle, challenge: "login — the owner is needed" })).toContain("background:#000");
    expect(idlePage({ ...idle, challenge: "login — the owner is needed" })).not.toContain("#2a1f0d");
  });

  it("shows the challenge rather than the auth state when there is one", () => {
    const html = idlePage({ ...idle, challenge: "cf challenge — the owner is needed" });
    expect(html).toContain("cf challenge");
    expect(html).toContain("warn");
  });

  it("names the profile in the body too, for a window that is only half visible", () => {
    expect(idlePage(idle)).toContain("<h1>pgcmls</h1>");
  });

  it("escapes what it prints, because a profile id is configuration and configuration is typed", () => {
    const html = idlePage({ ...idle, profile: '<img src=x onerror=alert(1)>' });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  /**
   * The page is watched, never clicked, and carries no token — so it refreshes
   * with a meta tag rather than a script. There is nothing for a script to do
   * here that is worth the surface.
   */
  it("refreshes itself without any script", () => {
    const html = idlePage(idle);
    expect(html).toContain("http-equiv=refresh");
    expect(html).not.toContain("<script");
  });

  it("reads the anon profile's n/a as something a person can act on", () => {
    expect(authWord("n/a", "anon")).toBe("no sign-in needed");
    expect(authWord("n/a", "subs")).toBe("sign-in not checked");
    expect(authWord("login_required", "subs")).toBe("sign-in needed");
    expect(authWord("anything else", "subs")).toBe("sign-in unknown");
  });
});

describe("how long ago", () => {
  const now = Date.parse("2026-09-07T12:00:00Z");
  it("says never rather than pretending to a number", () => {
    expect(ago(null, now)).toBe("never");
  });
  it("counts in the units a person would use", () => {
    expect(ago(now - 12_000, now)).toBe("12s ago");
    expect(ago(now - 4 * 60_000, now)).toBe("4 min ago");
    expect(ago(now - 5 * 3_600_000, now)).toBe("5h ago");
    expect(ago(now - 3 * 86_400_000, now)).toBe("3d ago");
  });
  it("never counts backwards when the clock has moved", () => {
    expect(ago(now + 60_000, now)).toBe("0s ago");
  });
});

describe("who may read it", () => {
  const req = (ip: string, headers: Record<string, string> = {}) => ({ ip, headers }) as never;

  it("answers loopback, which is the only reader it was built for", () => {
    expect(isLoopbackRequest(req("127.0.0.1"))).toBe(true);
    expect(isLoopbackRequest(req("::1"))).toBe(true);
    expect(isLoopbackRequest(req("::ffff:127.0.0.1"))).toBe(true);
  });

  /**
   * The daemon binds to the tailnet as well. A page with no token on a
   * tailnet-reachable port would be a hole in the front door the reading proxy
   * spends so much effort keeping shut.
   */
  it("refuses the tailnet and the LAN", () => {
    expect(isLoopbackRequest(req("100.102.143.86"))).toBe(false);
    expect(isLoopbackRequest(req("192.168.40.201"))).toBe(false);
    expect(isLoopbackRequest(req("::ffff:100.102.143.86"))).toBe(false);
  });

  it("refuses a request that was relayed, however local the socket looks", () => {
    expect(isLoopbackRequest(req("127.0.0.1", { "x-forwarded-for": "100.64.0.2" }))).toBe(false);
    expect(isLoopbackRequest(req("127.0.0.1", { "x-forwarded-proto": "https" }))).toBe(false);
    expect(isLoopbackRequest(req("127.0.0.1", { "x-forwarded-host": "onebrowser.example.ts.net" }))).toBe(false);
    expect(isLoopbackRequest(req("127.0.0.1", { forwarded: "for=100.64.0.2" }))).toBe(false);
    expect(isLoopbackRequest(req("127.0.0.1", { "tailscale-user-login": "someone@example.com" }))).toBe(false);
  });

  it("still answers Chrome on this machine, which sends no such header", () => {
    expect(isLoopbackRequest(req("127.0.0.1", { accept: "text/html", host: "127.0.0.1:7700" }))).toBe(true);
  });
});

describe("the address the daemon points a tab at", () => {
  it("is loopback, carries the profile, and carries nothing else", () => {
    expect(idleUrl(7700, "pgcmls")).toBe("http://127.0.0.1:7700/ui/idle?profile=pgcmls");
  });

  it("escapes a profile id rather than building a broken URL", () => {
    expect(idleUrl(7700, "a b&c")).toBe("http://127.0.0.1:7700/ui/idle?profile=a%20b%26c");
  });
});

/**
 * A shared-session profile's sites on the idle window, M22.
 *
 * One line, beside the class and state, rather than a list. This window is read
 * from across a desk and what it is for is telling somebody at that keyboard
 * whether the daemon needs them; 55 site names would make it a thing to be
 * studied instead, which is the failure mode the page was written against.
 */
describe("what the idle window says about sites", () => {
  const base: IdleFacts = {
    profile: "google",
    klass: "subs",
    state: "running",
    auth: "signed in",
    lastActivity: Date.now(),
    challenge: null,
  };

  it("puts the count on the same line as the class and state", () => {
    const html = idlePage({ ...base, sites: "4 sites, 1 signed out" });
    expect(html).toContain("subs · running · 4 sites, 1 signed out");
  });

  /**
   * And the remedy, which is the sentence this window exists to carry.
   *
   * The Hand off line was added on 15 September because the owner was
   * signing in while the focus guard fought them, and the window never said
   * what to press. For a shared-session profile there is a second wrong thing
   * to decide — signing into each site in turn — and this is where somebody
   * decides it.
   */
  it("says one sign-in covers every site", () => {
    expect(idlePage({ ...base, sites: "4 sites" })).toContain(
      "One sign-in here restores every site on this profile.",
    );
  });

  it("says neither for a profile with no sites", () => {
    const html = idlePage({ ...base, sites: null });
    expect(html).toContain("subs · running<");
    expect(html).not.toContain("restores every site");
  });
});

/**
 * Recognising the daemon's own idle page, M25.
 *
 * The daemon's way of saying "this profile has nothing open" is to open a page
 * that says so — and the live view read that statement as **content**: a real
 * URL, not `about:blank`, therefore not idle, therefore no open-a-page box. So
 * waking a sleeping profile from the live view gave the owner a status card
 * with no way to leave it. Nine of eleven profiles sit on that page, so it was
 * the first thing that happened on almost every live view they would open, and
 * it had been that way since profiles began sleeping at boot.
 */
describe("whether a URL is the daemon's own idle page", () => {
  const PORT = 7700;

  it("recognises the one the daemon actually opens", () => {
    expect(isIdlePageUrl(idleUrl(PORT, "wired"), PORT)).toBe(true);
    expect(isIdlePageUrl(idleUrl(PORT, "social-linkedin"), PORT)).toBe(true);
  });

  /**
   * Structural, not a string compare: three things have to be true, and a page
   * that satisfies two of them is somebody else's.
   */
  it("refuses a page that merely looks like it", () => {
    // A publisher's own /ui/idle is on the publisher's host.
    expect(isIdlePageUrl("https://www.wired.com/ui/idle?profile=wired", PORT)).toBe(false);
    // The right path on the wrong port is another program on this machine.
    expect(isIdlePageUrl("http://127.0.0.1:9999/ui/idle?profile=wired", PORT)).toBe(false);
    // The right host and port, somewhere else in the daemon.
    expect(isIdlePageUrl(`http://127.0.0.1:${PORT}/ui/`, PORT)).toBe(false);
    expect(isIdlePageUrl(`http://127.0.0.1:${PORT}/api/status`, PORT)).toBe(false);
    // And https on loopback is not what the daemon serves its own windows.
    expect(isIdlePageUrl(`https://127.0.0.1:${PORT}/ui/idle`, PORT)).toBe(false);
  });

  /**
   * The `profile` query is deliberately **not** required to match. The idle
   * page is never content whoever it names, and a mismatch would be a bug
   * elsewhere — but answering "not idle" to it would strand the owner on a
   * page with no way out, which is a worse response to that bug than showing
   * them the box.
   */
  it("does not care which profile the page names", () => {
    expect(isIdlePageUrl(idleUrl(PORT, "someone-else"), PORT)).toBe(true);
    expect(isIdlePageUrl(`http://127.0.0.1:${PORT}/ui/idle`, PORT)).toBe(true);
    expect(isIdlePageUrl(`http://127.0.0.1:${PORT}/ui/idle/`, PORT)).toBe(true);
  });

  it("answers false rather than throwing on something that is not a URL", () => {
    expect(isIdlePageUrl("", PORT)).toBe(false);
    expect(isIdlePageUrl("about:blank", PORT)).toBe(false);
    expect(isIdlePageUrl("not a url at all", PORT)).toBe(false);
  });
});
