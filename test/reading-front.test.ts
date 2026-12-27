import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimingProfile,
  decideShellRequest,
  readingAnswer,
  viewerAssets,
  viewerFor,
} from "../src/reading/front.ts";
import type { ProfileFacts } from "../src/policy/resolve.ts";
import type { ReadingSession, ReadingSessions } from "../src/reading/sessions.ts";

const PROFILES: ProfileFacts[] = [
  { id: "anon", class: "anon", domains: [], enabled: true },
  { id: "nytimes", class: "subs", domains: ["nytimes.com"], enabled: true },
  { id: "wired", class: "subs", domains: ["wired.com"], enabled: true },
];

function deps(overrides: Partial<Parameters<typeof readingAnswer>[1]> = {}) {
  const opened: Array<{ profile: string; url: string }> = [];
  const base = {
    profiles: () => PROFILES,
    sessions: {} as ReadingSessions,
    open: async (profile: string, url: string) => {
      opened.push({ profile, url });
      return { id: "S1" } as ReadingSession;
    },
    viewerHtml: (id: string) => `<!doctype html><title>${id}</title>`,
  };
  return { deps: { ...base, ...overrides }, opened };
}

describe("which names the shell will answer for", () => {
  it("answers for a domain a profile claims", () => {
    expect(claimingProfile("https://www.nytimes.com/section/world", PROFILES)).toEqual({
      profile: "nytimes",
    });
  });

  it("answers for the bare domain as well as a subdomain", () => {
    expect(claimingProfile("https://nytimes.com/", PROFILES)).toEqual({ profile: "nytimes" });
  });

  /**
   * **The one that matters.** `resolveProfile` answers `anon` for everything
   * nobody claims — right for the via path, where anonymous browsing is a
   * service, and wrong here. A fallthrough is the *absence* of a claim, and
   * treating it as one would intercept every name on the internet.
   */
  it("refuses a domain no profile claims, rather than falling through to anon", () => {
    const answer = claimingProfile("https://bank.invalid/login", PROFILES);
    expect(answer).toHaveProperty("refused");
    expect((answer as { refused: string }).refused).toMatch(/no profile claims/i);
  });

  it("refuses a name that resolves to anon by fallthrough, even a plausible one", () => {
    for (const url of [
      "https://mail.google.com/",
      "https://example.com/",
      "https://nytimes.com.evil.invalid/",
    ]) {
      expect(claimingProfile(url, PROFILES), url).toHaveProperty("refused");
    }
  });

  it("does not let a claimed name be a suffix of an unclaimed one", () => {
    // `notnytimes.com` ends with `nytimes.com` as a string and is a different site.
    expect(claimingProfile("https://notnytimes.com/", PROFILES)).toHaveProperty("refused");
  });
});

describe("what the shell may do to answer", () => {
  it("opens a reading session on the claiming profile, for the URL asked for", async () => {
    const { deps: d, opened } = deps();
    const answer = await readingAnswer("https://www.nytimes.com/live", d);

    expect(answer.kind).toBe("page");
    expect(opened, "the wrong profile was driven, or the wrong URL").toEqual([
      { profile: "nytimes", url: "https://www.nytimes.com/live" },
    ]);
  });

  /**
   * **Nothing is touched for a name we do not claim.** Not the profile, not a
   * session, not a navigation — the refusal happens before anything can reach
   * the world, which is what makes the constraint cheap to trust.
   */
  it("drives nothing at all when the name is not claimed", async () => {
    const { deps: d, opened } = deps();
    const answer = await readingAnswer("https://bank.invalid/login", d);

    expect(answer).toMatchObject({ kind: "refused", status: 403 });
    expect(opened, "an unclaimed name reached a profile").toEqual([]);
  });

  /**
   * A reader who typed an address and got a blank page has nothing to act on.
   * **This is the one surface where the daemon talks to a person rather than a
   * script**, so a failure says which one it was.
   */
  it("says why when the profile could not be driven there", async () => {
    const { deps: d } = deps({
      open: async () => {
        throw new Error("no answer to Page.navigate in 30001ms");
      },
    });
    const answer = await readingAnswer("https://www.nytimes.com/", d);

    expect(answer).toMatchObject({ kind: "refused", status: 502 });
    expect((answer as { reason: string }).reason).toContain("Page.navigate");
  });

  /**
   * **The invariant, asserted on the module rather than on a run.**
   *
   * *The interception layer may never make an upstream request of its own* —
   * every byte that reaches a publisher comes from the profile's Chrome. A
   * fallback fetch would present a non-browser TLS fingerprint carrying a real
   * session cookie, which is worse than either alone.
   *
   * Read off the source because that is where the property lives: the module
   * has no HTTP client and is handed none, so there is nothing to remember not
   * to do. A behavioural test could only show it did not fetch *this time*.
   */
  it("has nothing in it that could reach a publisher", () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "src", "reading", "front.ts"),
      "utf8",
    );
    const code = source.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of ["fetch(", "http.request", "https.request", "undici", "axios", "got("]) {
      expect(code, `the interception layer can make its own request: ${forbidden}`).not.toContain(
        forbidden,
      );
    }
  });
});

/**
 * What the shell does with one request — and the assertion under all of it:
 * **a request that is not a document and not ours moves no browser.**
 *
 * The front cannot tell a navigation from a `fetch()` by the path, and it must,
 * because driving a profile is egress a publisher sees from the owner's home
 * address.
 */
describe("deciding one request under a claimed name", () => {
  const live = (...ids: string[]) => (id: string) => ids.includes(id);
  const DOC = { "sec-fetch-dest": "document" };
  const PREFIX = ".onebrowser-abc123def456";

  it("routes a path naming a live session to the daemon", () => {
    expect(
      decideShellRequest(`https://www.nytimes.com/${PREFIX}/api/reading/S1/events`, {}, live("S1"), PREFIX),
    ).toEqual({ kind: "ours", sessionId: "S1" });
  });

  /**
   * **The one that would have been a slow leak.** A tablet tab left open after
   * the sweep closed its session polls every fifteen seconds. Mirroring those
   * polls would open a session and navigate a signed-in Chrome to
   * `https://www.nytimes.com/api/reading/<hex>/events` — egress the publisher
   * sees, on a path that means nothing, until somebody notices the tablet.
   */
  it("refuses a stale session id rather than mirroring it", () => {
    const decision = decideShellRequest(`https://www.nytimes.com/${PREFIX}/api/reading/OLD/events`, DOC, live("S1"), PREFIX);
    expect(decision).toMatchObject({ kind: "refuse", status: 404 });
  });

  it("mirrors an ordinary page navigation", () => {
    expect(decideShellRequest("https://www.nytimes.com/section/world", DOC, live(), PREFIX)).toEqual({
      kind: "mirror",
      url: "https://www.nytimes.com/section/world",
    });
  });

  /**
   * The mirror's own subresources are rewritten to item ids, so a non-document
   * request under a claimed name that is not ours is **stale, a leak the scrub
   * missed, or something the tablet did on its own** — and none of those should
   * move a signed-in browser.
   */
  it("refuses a subresource request rather than driving a profile for it", () => {
    for (const dest of ["empty", "image", "style", "script", "font"]) {
      const decision = decideShellRequest("https://www.nytimes.com/track.gif", {
        "sec-fetch-dest": dest,
      }, live(), PREFIX);
      expect(decision, dest).toMatchObject({ kind: "refuse" });
    }
  });

  /**
   * Absent rather than defaulted permissive: something sending no
   * `Sec-Fetch-Dest` is not a browser navigating, and **the expensive answer is
   * the one that has to be asked for.**
   */
  it("refuses a request that does not say it is a navigation", () => {
    expect(decideShellRequest("https://www.nytimes.com/", {}, live(), PREFIX)).toMatchObject({
      kind: "refuse",
    });
  });
});

/**
 * The property the two rules exist to produce, asserted by counting rather than
 * by reading: **nothing but a document navigation on a claimed name ever moves
 * a profile.**
 */
describe("what can and cannot move a signed-in browser", () => {
  it("drives a profile for a navigation and for nothing else", async () => {
    const attempts: string[] = [];
    const drive = async (url: string, headers: Record<string, string>) => {
      const decision = decideShellRequest(url, headers, () => false, ".onebrowser-abc123def456");
      if (decision.kind !== "mirror") return;
      const { deps: d, opened } = deps();
      await readingAnswer(decision.url, d);
      attempts.push(...opened.map((o) => o.url));
    };

    await drive("https://www.nytimes.com/live", { "sec-fetch-dest": "document" });
    await drive("https://www.nytimes.com/beacon.gif", { "sec-fetch-dest": "image" });
    await drive(".onebrowser-abc123def456/api/reading/STALE/events".replace(/^/, "https://www.nytimes.com/"), { "sec-fetch-dest": "empty" });
    await drive("https://www.nytimes.com/poll", {});

    expect(attempts, "something other than a navigation moved a profile").toEqual([
      "https://www.nytimes.com/live",
    ]);
  });
});

/**
 * The reserved prefix: what it opens and what it does not.
 *
 * It is unguessable, which makes it a **capability** — and a capability that
 * reached all of `/api/` would reach the CDP proxy, the consumer routes and
 * everything else behind the owner token.
 */
describe("the reserved prefix is a door to one room", () => {
  const PREFIX = ".onebrowser-abc123def456";
  const DOC = { "sec-fetch-dest": "document" };
  const none = () => false;

  it("does not reach the rest of the daemon's api", () => {
    for (const path of ["/api/status", "/api/cdp/anon", "/api/consumers/googlong/run", "/api/quiet"]) {
      const decision = decideShellRequest(
        `https://www.nytimes.com/${PREFIX}${path}`,
        DOC,
        none,
        PREFIX,
      );
      expect(decision, path).toMatchObject({ kind: "refuse", status: 404 });
    }
  });

  /**
   * **Why the prefix is persisted.** After a restart the sessions are gone
   * whatever we do — but a stale tab's request still arrives carrying a prefix
   * we recognise, so it is refused rather than read as a page navigation and
   * driven at a publisher.
   */
  it("still recognises a stale request as ours after its session is gone", () => {
    const decision = decideShellRequest(
      `https://www.nytimes.com/${PREFIX}/api/reading/GONE/events`,
      DOC,
      none,
      PREFIX,
    );
    expect(decision).toMatchObject({ kind: "refuse", status: 404 });
    expect(decision, "a stale poll was treated as a page to fetch").not.toMatchObject({
      kind: "mirror",
    });
  });

  /** A different prefix is not ours, and is not a door at all. */
  it("does not answer for a prefix it did not issue", () => {
    const decision = decideShellRequest(
      "https://www.nytimes.com/.onebrowser-someoneelse/api/reading/S1/events",
      DOC,
      () => true,
      PREFIX,
    );
    expect(decision).toMatchObject({ kind: "mirror" });
  });
});

/**
 * Claimed, and claimed-but-disabled, are different answers.
 *
 * The CA's name constraints are **not** filtered by `enabled` — filtering them
 * would make turning a profile on require a new root and a reinstall on every
 * device the owner owns. So the certificate vouches for a name the daemon
 * will not serve, and the gate is where that is said in words.
 */
describe("what a profile claims, and whether it is on", () => {
  const WITH_SITE: ProfileFacts[] = [
    { id: "anon", class: "anon", domains: [], enabled: true },
    {
      id: "banner",
      class: "subs",
      domains: ["thebaltimorebanner.com"],
      // A shared-session profile's *sites* claim domains too — M22 — and those
      // are exactly the ones `profile.domains` omits.
      sites: [{ domains: ["thebanner.com"] }],
      enabled: true,
    } as ProfileFacts,
    { id: "off", class: "subs", domains: ["switched-off.invalid"], enabled: false },
  ];

  /**
   * **Not asserted here, because the system does not do it.**
   *
   * The gate asks `domainsClaimedBy`, which includes a profile's *sites'*
   * domains — but `resolveProfile` matches on `profile.domains` alone
   * (`resolve.ts:193`), so a site-claimed name never reaches this gate to be
   * accepted. The CA vouches for those names and the resolver will not route
   * them; one of the two is wrong and it is not M28's to decide.
   *
   * Recorded here rather than asserted, because a test for behaviour the
   * system does not have is a test that either fails or lies.
   */

  it("says a disabled profile is switched off rather than pretending it is unclaimed", () => {
    const answer = claimingProfile("https://switched-off.invalid/article", WITH_SITE);
    expect(answer).toHaveProperty("refused");
    expect(
      (answer as { refused: string }).refused,
      "a reader who typed an address gets nothing to act on",
    ).toMatch(/switched off/i);
    expect((answer as { refused: string }).refused).not.toMatch(/no profile claims/i);
  });
});

/**
 * One predicate, three callers — asserted, because this is the third time the
 * same union has been written out in this codebase and the previous two only
 * came to light when the third disagreed with them.
 */
describe("the claim is computed in one place", () => {
  it("is not reimplemented in the CA's name constraints or the gate", () => {
    const here = join(import.meta.dirname, "..", "src");
    for (const file of ["tls/ca.ts", "reading/front.ts"]) {
      const source = readFileSync(join(here, file), "utf8");
      expect(source, `${file} does not use the shared predicate`).toContain("domainsClaimedBy");
      expect(
        source.replace(/\/\*\*[\s\S]*?\*\//g, ""),
        `${file} unions site domains itself instead of asking`,
      ).not.toMatch(/sites.*flatMap\(\s*\(site\)\s*=>\s*site\.domains/);
    }
  });
});

/**
 * One viewer, two origins.
 *
 * Served from the daemon the page is unchanged. **Served through the shell the
 * origin is the publisher's own name**, so every path the page uses for *our*
 * routes must carry the reserved prefix — otherwise `/ui/reading.js` is a
 * request for the publisher's `/ui/reading.js`.
 */
describe("preparing the viewer for the origin it is served from", () => {
  const PAGE = [
    "<html><head>",
    '<link rel="stylesheet" href="/ui/vendor/rrweb.css">',
    "</head><body>",
    '<script src="/ui/vendor/rrweb.js"></script>',
    '<script src="/ui/reading-boot.js" type="module"></script>',
    "</body></html>",
  ].join("\n");

  it("leaves the page alone when it is served from the daemon", () => {
    expect(viewerFor(PAGE, "")).toBe(PAGE);
  });

  it("prefixes every path the page uses for our own routes", () => {
    const out = viewerFor(PAGE, "/.onebrowser-abc");
    expect(out).toContain('src="/.onebrowser-abc/ui/vendor/rrweb.js"');
    expect(out).toContain('src="/.onebrowser-abc/ui/reading-boot.js"');
    expect(out).toContain('href="/.onebrowser-abc/ui/vendor/rrweb.css"');
    expect(out, "an unprefixed path is a request to the publisher").not.toMatch(
      /["']\/ui\//,
    );
  });

  /**
   * The boot script reads the base on its first line, so a declaration after
   * the script tag is **a base that arrives too late** — and the page would
   * silently ask the publisher for our routes rather than failing loudly.
   */
  it("declares the base before the script that reads it", () => {
    const out = viewerFor(PAGE, "/.onebrowser-abc");
    expect(out.indexOf("__onebrowserBase")).toBeLessThan(out.indexOf("reading-boot.js"));
  });
});

/**
 * **The list is derived from the page, not guessed.**
 *
 * The shell admits the viewer's own files through the reserved prefix, and that
 * is a list — which this module otherwise refuses to keep. So it is checked
 * against the page it serves: every path `reading.html` references must be
 * admitted, or the tablet gets a document that cannot load itself.
 *
 * Found by running the chain: the shell served the viewer and refused its
 * script. **A 200 carrying a page that does nothing**, which no unit test could
 * see because every piece passed alone.
 */
describe("the viewer's own files are admitted, and the list cannot drift", () => {
  it("admits every path the page actually references", () => {
    const page = readFileSync(
      join(import.meta.dirname, "..", "src", "ui", "reading.html"),
      "utf8",
    );
    const referenced = [...page.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]!);
    expect(referenced.length, "the page references nothing, so this proves nothing").toBeGreaterThan(
      0,
    );
    for (const path of referenced) {
      expect(viewerAssets(), `${path} is referenced by the page and not admitted`).toContain(path);
    }
  });

  /** And it stays a door to one room: the dashboard is not in it. */
  it("does not admit the rest of the UI", () => {
    for (const path of ["/ui/index.html", "/ui/app.js", "/ui/live.js", "/ui/feed.html", "/ui/front.html", "/ui/front.js"]) {
      expect(viewerAssets(), `${path} would put another page under a publisher's name`).not.toContain(
        path,
      );
    }
  });
});
