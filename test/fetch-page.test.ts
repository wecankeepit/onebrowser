/**
 * §4.8 `fetch` — one named page, read whole.
 *
 * What is pinned here is mostly what the route refuses and what it counts,
 * because those are the parts a second implementation would get subtly wrong
 * and the parts nothing else would notice.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  blockedSentence,
  capBytes,
  Deadline,
  fetchRequestFrom,
  leversForFetch,
  missingMarkers,
  readSettled,
  redirectedToSignIn,
  runFetch,
  scrollToBottom,
  SETTLE_BUDGET_MS,
  type Scrollable,
  type FetchRequest,
} from "../src/consumers/googlong/fetch-page.ts";
import { budgetForRoute } from "../src/consumers/googlong/worker.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

let registry: Registry;

beforeEach(() => {
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

const ask = (over: Record<string, unknown> = {}) => ({ url: "https://example.org/page", ...over });
const code = (envelope: unknown) => (envelope as { error?: { code?: string } }).error?.code;
const message = (envelope: unknown) => (envelope as { error?: { message?: string } }).error?.message ?? "";

describe("whose identity a consumer may ask for", () => {
  /**
   * The contract says "a registered profile, `anonymous` today", which reads as
   * a default rather than a boundary. It has to be a boundary: naming a
   * subscription profile is asking this daemon to read arbitrary pages using
   * the owner's paid identity and their library card.
   */
  it("refuses a subs profile, whatever the URL", async () => {
    for (const url of [
      "https://www.nytimes.com/anything",
      "https://example.org/harmless",
      "https://en.wikipedia.org/wiki/Cat",
    ]) {
      const envelope = await runFetch(registry, { url, profile: "nytimes" });
      expect(code(envelope), url).toBe("blocked_by_policy");
    }
  });

  it("refuses it before looking at the URL at all", async () => {
    // A URL that would not survive the address guard either. If the refusal
    // ever starts naming loopback, the profile check has moved below the guard
    // and "some targets are fine for a subs profile" has crept in.
    const envelope = await runFetch(registry, { url: "http://127.0.0.1:7700/api/status", profile: "nytimes" });
    expect(code(envelope)).toBe("blocked_by_policy");
    expect(message(envelope)).toContain("nytimes");
  });

  it("refuses a profile that does not exist", async () => {
    expect(code(await runFetch(registry, ask({ profile: "invented" })))).toBe("blocked_by_policy");
  });

  it("accepts anonymous, which is the one the owner marked reachable", async () => {
    // No browser in this test, so it gets as far as the profile not running —
    // which is exactly the point: it got past the policy gate.
    const envelope = await runFetch(registry, ask());
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });
});

describe("the address guard, which is /via's and not a second one", () => {
  it("refuses loopback, link-local, RFC 1918, CGNAT and the daemon itself", async () => {
    const targets = [
      "http://127.0.0.1/x",
      "http://[::1]/x",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/x",
      "http://192.168.1.1/x",
      "http://172.16.0.1/x",
      "http://100.101.102.103/x",
      "http://localhost/x",
      "http://printer.local/x",
    ];
    for (const url of targets) {
      expect(code(await runFetch(registry, ask({ url }))), url).toBe("blocked_by_policy");
    }
  });

  it("refuses a scheme that is not http or https", async () => {
    for (const url of ["file:///etc/passwd", "ftp://example.org/x", "data:text/html,hi"]) {
      expect(code(await runFetch(registry, ask({ url }))), url).toBe("blocked_by_policy");
    }
  });
});

describe("reading the request", () => {
  it("defaults settle to idle and capture to text and title", () => {
    const parsed = fetchRequestFrom({ url: "https://example.org/" }) as FetchRequest;
    expect(parsed.settle).toBe("idle");
    expect(parsed.capture).toEqual(["text", "title"]);
    expect(parsed.maxBytes).toBe(512_000);
  });

  it("says so rather than guessing when a field is wrong", () => {
    // A consumer that sent "scrol" wants to hear about the typo, not to be
    // given something else and believe the page was read that way.
    expect(code(fetchRequestFrom({ url: "https://e.org/", settle: "scrol" }))).toBe("bad_request");
    expect(code(fetchRequestFrom({ url: "https://e.org/", capture: ["mhtml"] }))).toBe("bad_request");
    expect(code(fetchRequestFrom({ url: "https://e.org/", capture: [] }))).toBe("bad_request");
    expect(code(fetchRequestFrom({ url: "https://e.org/", maxBytes: 0 }))).toBe("bad_request");
    expect(code(fetchRequestFrom({ url: "https://e.org/", requireMarkers: "Experience" }))).toBe("bad_request");
    expect(code(fetchRequestFrom({}))).toBe("bad_request");
  });

  it("will not take MHTML, which the contract rules out by name", () => {
    expect(code(fetchRequestFrom({ url: "https://e.org/", capture: ["text", "mhtml"] }))).toBe("bad_request");
  });
});

describe("maxBytes is a byte ceiling, not a character count", () => {
  /**
   * §1.2 is explicit, and the reason is in the contract: `raw` at 800 000
   * *characters* is 0.76 MiB of Latin and 2.29 MiB of CJK, so a Chinese page
   * passed its own check and then failed the 1 MiB Firestore write.
   */
  it("measures CJK at three bytes a character", () => {
    const cjk = "字".repeat(100); // 300 bytes, 100 characters
    expect(Buffer.byteLength(cjk, "utf8")).toBe(300);

    const capped = capBytes(cjk, 150);
    expect(capped.truncated).toBe(true);
    expect(Buffer.byteLength(capped.text, "utf8")).toBeLessThanOrEqual(150);
    // A character count would have kept all 100 and been 300 bytes.
    expect(capped.text.length).toBeLessThan(100);
  });

  it("never cuts a character in half", () => {
    // 150 is not a multiple of 3, so a naive slice lands mid-character and
    // yields U+FFFD — a corruption of the evidence, not a rounding error.
    const capped = capBytes("字".repeat(100), 100);
    expect(capped.text).not.toContain("�");
    expect(capped.text).toBe("字".repeat(33));
  });

  it("leaves a body that fits completely alone", () => {
    const short = "a short page";
    expect(capBytes(short, 512_000)).toEqual({ text: short, truncated: false });
  });

  it("caps an emoji body on a code point rather than a code unit", () => {
    const flags = "🇬🇧".repeat(10);
    const capped = capBytes(flags, 20);
    expect(capped.text).not.toContain("�");
    expect(Buffer.byteLength(capped.text, "utf8")).toBeLessThanOrEqual(20);
  });
});

describe("completeness", () => {
  it("names every marker the settled page does not show", () => {
    expect(missingMarkers("Experience\nEducation", ["Experience", "Awards", "Patents"]))
      .toEqual(["Awards", "Patents"]);
  });

  it("is satisfied when they are all there", () => {
    expect(missingMarkers("Experience and Education", ["Experience", "Education"])).toEqual([]);
  });
});

describe("the budget, per settle mode", () => {
  it("is 10, 20 and 45 seconds", () => {
    expect(SETTLE_BUDGET_MS).toEqual({ load: 10_000, idle: 20_000, scroll: 45_000 });
  });

  it("is chosen from the body, not from the route name", () => {
    const at = (settle?: string) => budgetForRoute({ route: "fetch", body: settle ? { settle } : {} });
    expect(at("load")).toBe(10_000);
    expect(at("idle")).toBe(20_000);
    expect(at("scroll")).toBe(45_000);
    // Default and nonsense both land on idle rather than on the long one: a
    // route that fell back to 45 s would hold the profile's one in-flight slot
    // for four and a half times what it needed.
    expect(at()).toBe(20_000);
    expect(at("nonsense")).toBe(20_000);
  });

  /**
   * The 8 September race: two waits given the same constant, so the inner one
   * finished a millisecond after the outer and the classification it existed to
   * produce was unreachable. Every wait here is a share of what is *left*.
   */
  it("gives each wait a share of what remains, never the whole of it", () => {
    const deadline = new Deadline(20_000, 1_000_000);
    expect(deadline.share(0.5, 1_000_000)).toBe(10_000);
    // Ten seconds later, a half share is half of the ten that are left.
    expect(deadline.share(0.5, 1_010_000)).toBe(5_000);
    // And never all of it, however greedy the fraction asked for.
    expect(deadline.share(1, 1_000_000)).toBeLessThan(20_000);
    expect(deadline.remaining(1_030_000)).toBe(0);
    expect(deadline.expired(1_030_000)).toBe(true);
  });
});

describe("scrolling is one navigation", () => {
  /**
   * The page interface a scroll pass gets has no `goto` on it, which is the
   * promise made in code rather than in a comment. This asserts the behaviour
   * too: a scroll that re-navigated would spend a navigation per step against
   * the site's hourly share while the pacing count said one.
   */
  function fakePage(heights: number[]): Scrollable & { calls: string[] } {
    let index = 0;
    return {
      calls: [],
      async evaluate(expression: string) {
        (this as unknown as { calls: string[] }).calls.push(expression);
        if (expression.includes("scrollHeight") && !expression.includes("scrollTo")) {
          return heights[Math.min(index++, heights.length - 1)] ?? 0;
        }
        return null;
      },
      async waitForTimeout() {},
    };
  }

  it("stops when the page stops growing", async () => {
    const page = fakePage([1000, 2000, 3000, 3000]);
    const result = await scrollToBottom(page, new Deadline(45_000));
    expect(result.settled).toBe(true);
    expect(result.steps).toBe(3);
  });

  it("never navigates, however many steps it takes", async () => {
    const page = fakePage([1000, 2000, 3000, 4000, 4000]);
    await scrollToBottom(page, new Deadline(45_000));
    expect(page.calls.some((c) => /goto|location|href\s*=/.test(c))).toBe(false);
  });

  /** M32: an infinite feed stops at enough items, or after two scrolls that add nothing, not one. */
  it("stops a feed at its stop condition, or only after two still scrolls", async () => {
    // A feed that keeps growing, with enough items on the third look.
    const growing = fakePage(Array.from({ length: 50 }, (_, i) => (i + 1) * 1000));
    let checks = 0;
    const enough: Scrollable = {
      evaluate: async (expression: string) => (expression === "ENOUGH" ? ++checks >= 3 : growing.evaluate(expression)),
      waitForTimeout: async () => {},
    };
    expect(await scrollToBottom(enough, new Deadline(45_000), 40, "ENOUGH")).toEqual({ steps: 2, settled: true });
    // A pause of one scroll is not the end of a feed; two are.
    const paused = fakePage([1000, 2000, 2000, 3000, 3000, 3000]);
    const result = await scrollToBottom(paused, new Deadline(45_000), 40, "false");
    expect(result).toEqual({ steps: 5, settled: true });
  });

  /** 5 October 2026: YouTube's body reports a height of 0, so the document's is what moves. */
  it("measures and scrolls by the larger of the body's and the document's height", async () => {
    const page = fakePage([1000, 2000, 2000]);
    await scrollToBottom(page, new Deadline(45_000));
    const measure = page.calls.find((c) => c.includes("scrollHeight") && !c.includes("scrollTo"))!;
    const scroll = page.calls.find((c) => c.includes("scrollTo"))!;
    for (const expression of [measure, scroll]) {
      expect(expression).toContain("document.documentElement.scrollHeight");
      expect(expression).toContain("document.body.scrollHeight");
      expect(expression).toMatch(/Math\.max\(/);
    }
  });

  it("stops when the budget does, rather than scrolling past it", async () => {
    const page = fakePage(Array.from({ length: 200 }, (_, i) => (i + 1) * 100));
    const result = await scrollToBottom(page, new Deadline(0));
    expect(result.steps).toBe(0);
  });
});

describe("the levers a fetch clears", () => {
  it("is the route's cadence, then the site, then the profile", () => {
    const levers = leversForFetch(registry, "anon", "https://example.org/page", "idle");
    expect(levers.map((l) => l.label)).toEqual(["fetch", "example.org", "anon"]);
  });

  it("adds the scroll sub-limit only when scrolling", () => {
    const levers = leversForFetch(registry, "anon", "https://example.org/page", "scroll");
    expect(levers.map((l) => l.label)).toEqual(["fetch", "fetch scrolling", "example.org", "anon"]);
  });

  /**
   * A caller's own levers, 23 October 2026: bmoreTGIF's first pass read 4 of
   * 13 sources, the rest refused by the consumers' scroll guard on anon.
   */
  it("are the caller's own, keyed by it, when it names a cadence, the site and the profile unchanged", () => {
    const caller = {
      key: "bmoretgif",
      fetch: { min_interval_ms: 5_000, jitter_ms: 0, max_per_hour: 120, max_per_day: 1_000 },
      scroll: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 120, max_per_day: 1_000 },
    };
    const levers = leversForFetch(registry, "anon", "https://example.org/page", "scroll", caller);
    expect(levers.map((l) => l.label)).toEqual(["bmoretgif:fetch", "bmoretgif scrolling", "example.org", "anon"]);
    expect(levers[1]!.pacer).toBe(registry.enginePacer("anon", "bmoretgif:scroll", caller.scroll));
    // The consumers' guard, full, does not hold the caller back; and the caller's reads are not the consumers'.
    const consumers = registry.enginePacer("anon", "fetch:scroll", { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 4, max_per_day: 100 });
    const now = Date.now();
    for (let i = 0; i < 4; i++) consumers.record(now - i * 10);
    expect(consumers.nextAllowedAtIso()).not.toBeNull();
    expect(levers[1]!.pacer.nextAllowedAtIso()).toBeNull();
    expect(levers[1]!.pacer).not.toBe(consumers);
    const theirs = leversForFetch(registry, "anon", "https://example.org/page", "scroll");
    expect(theirs[1]!.pacer).toBe(consumers);
  });

  it("counts four scrolls an hour, which is what keeps occupancy under a tenth", () => {
    const pacer = registry.enginePacer("anon", "fetch:scroll", {
      min_interval_ms: 0, jitter_ms: 0, max_per_hour: 4, max_per_day: 100,
    });
    const now = Date.now();
    for (let i = 0; i < 4; i++) pacer.record(now - i * 10);
    expect(pacer.nextAllowedAtIso()).not.toBeNull();
  });
});

/**
 * A site saying "sign in" is not a broken recipe of ours.
 *
 * node2bio fetched a LinkedIn page on the anonymous profile and got
 * `upstream: page.content: Unable to retrieve content because the page is
 * navigating and changing the content`. The site redirects a signed-out visitor
 * to a sign-in wall; `goto` returned on the first document, the redirect was
 * still in flight when the page was read, and reading threw. Every site that
 * gates a signed-out visitor does this.
 */
describe("reading a page that is still redirecting", () => {
  const deadline = () => new Deadline(10_000);

  function page(script: Array<string | Error>) {
    let at = 0;
    const waits: number[] = [];
    return {
      waits,
      url: () => "https://www.linkedin.com/login/?session_redirect=%2Ffeed%2F",
      title: async () => "Sign In | LinkedIn",
      content: async () => {
        const next = script[at++];
        if (next instanceof Error) throw next;
        return next ?? "";
      },
      waitForLoadState: async (_state: "domcontentloaded", options?: { timeout: number }) => {
        waits.push(options?.timeout ?? 0);
      },
      locator: () => ({ innerText: async () => "Sign in New to LinkedIn? Join now" }),
    };
  }

  const navigating = () =>
    new Error("page.content: Unable to retrieve content because the page is navigating and changing the content");

  it("waits for the redirect to land rather than reporting the error", async () => {
    const p = page([navigating(), "<html>settled</html>"]);
    const read = await readSettled(p, deadline());
    expect(read.html).toBe("<html>settled</html>");
    expect(read.finalUrl).toContain("/login/");
    expect(p.waits.length).toBe(2);
  });

  /**
   * A page that redirects forever is a real thing, and waiting for it to stop
   * is not a plan. When the count runs out the error escapes and is reported
   * the way it always was.
   */
  it("gives up after a bounded number of attempts", async () => {
    const p = page([navigating(), navigating(), navigating(), "<html>too late</html>"]);
    await expect(readSettled(p, deadline(), 3)).rejects.toThrow(/navigating/);
  });

  it("lets any other failure through at once rather than spending the budget", async () => {
    const p = page([new Error("Target closed"), "<html>never read</html>"]);
    await expect(readSettled(p, deadline())).rejects.toThrow(/Target closed/);
  });

  it("reads the URL and title after the HTML, so all three are the same document", async () => {
    const read = await readSettled(page(["<html>ok</html>"]), deadline());
    expect(read.finalUrl).toContain("linkedin.com");
    expect(read.title).toBe("Sign In | LinkedIn");
    expect(read.text).toContain("Sign in");
  });
});

/**
 * And settling alone would have made it worse, not better: the route then
 * answers `ok` with the sign-in page's text as though it were the page asked
 * for. That is the failure this week has been about everywhere else.
 */
describe("telling a sign-in wall from a page with a login box", () => {
  // Measured on 13 September 2026, verbatim.
  const asked = "https://www.linkedin.com/feed/";
  const wall = "https://www.linkedin.com/login/?session_redirect=https%3A%2F%2Fwww.linkedin.com%2Ffeed%2F";
  const password = '<form><input type="password" name="session_password"></form>';

  it("is a wall when the site moved us to one", () => {
    expect(redirectedToSignIn(asked, wall, password)).toBe(true);
  });

  /**
   * The redirect is what makes this safe. Half the web has a login box in a
   * corner; a page that carries one *and is the page that was asked for* is a
   * page with a login form on it, not a refusal.
   */
  it("is not a wall when the page asked for is the page that arrived", () => {
    expect(redirectedToSignIn(asked, asked, password)).toBe(false);
    expect(redirectedToSignIn(asked, `${asked}?utm=x`, password)).toBe(false);
    expect(redirectedToSignIn("https://e.org/a", "https://e.org/a/", password)).toBe(false);
  });

  it("is not a wall when the page it moved to has no password field", () => {
    expect(redirectedToSignIn(asked, "https://www.linkedin.com/pulse/x", "<h1>An article</h1>")).toBe(false);
  });

  it("counts a move to another host, which is how SSO usually looks", () => {
    expect(redirectedToSignIn("https://app.example.com/x", "https://accounts.example.com/x", password)).toBe(true);
  });

  it("claims nothing when it cannot tell whether the page moved", () => {
    expect(redirectedToSignIn("not a url", wall, password)).toBe(false);
  });
});

/**
 * The sentence a refusal arrives with, when Chrome says `ERR_BLOCKED_BY_CLIENT`.
 *
 * Nothing here gates: by the time `blockedSentence` runs the navigation has
 * already failed and our own watch is what failed it. What is pinned is that
 * the caller is told *which* rule refused them when the rule can say — and in
 * particular that the daemon-origin rule can, which it could not while the
 * site passed `NO_DAEMON_ORIGIN`.
 */
describe("what a blocked navigation is told", () => {
  const asked = "https://example.org/page";
  const generic = `the navigation from ${asked} was refused by this daemon's class boundary`;

  it("names the daemon's own origin when the chain landed there", () => {
    const anon = registry.profile("anon")!;
    const sentence = blockedSentence(registry, anon, asked, "http://127.0.0.1:7700/ui/idle?profile=anon");

    expect(sentence, "the specific rule had words and the generic sentence was used anyway").toBe(
      "the daemon's own origin is not somewhere a profile may be navigated",
    );
  });

  /**
   * The rule the pre-check cannot see, and the reason the landed URL is asked
   * about at all: allowed when it was pointed, claimed by the time it arrived.
   */
  it("names the rule when the chain landed on another profile's domain", () => {
    const anon = registry.profile("anon")!;
    expect(blockedSentence(registry, anon, asked, "https://www.nytimes.com/x")).toContain("nytimes");
  });

  /** A redirect chain that left no URL to ask about is still a refusal. */
  it("still refuses when there is nowhere to ask about", () => {
    const anon = registry.profile("anon")!;
    for (const landed of ["about:blank", "", null, undefined]) {
      expect(blockedSentence(registry, anon, asked, landed)).toBe(generic);
    }
  });

  /**
   * Plan 1742991: oldmajorbaltimore.com answers only over plain http, and Chrome 156's HTTPS-First interstitial
   * refused it with the same error; the boundary has no http rule, so the refusal is Chrome's and is said so.
   */
  it("says Chrome's HTTPS-First refusal of an allowed plain-http page, not the boundary", () => {
    const anon = registry.profile("anon")!;
    const http = "http://oldmajorbaltimore.com/";
    const chrome = `Chrome's HTTPS-First mode refused ${http}: the site answers only over plain http (not this daemon's boundary)`;
    expect(blockedSentence(registry, anon, http, "about:blank")).toBe(chrome);
    expect(blockedSentence(registry, anon, http, http)).toBe(chrome);
    expect(blockedSentence(registry, anon, http, null)).toBe(chrome);
    // An http page the boundary does refuse is still the boundary's, in its own words.
    expect(blockedSentence(registry, anon, http, "http://www.nytimes.com/x")).toContain("nytimes");
    // An https page is never Chrome's HTTPS-First.
    expect(blockedSentence(registry, anon, asked, "https://example.org/other")).toBe(generic);
  });
});
