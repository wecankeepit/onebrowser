/**
 * The daemon reading its own signed-in marker, M21.
 *
 * Finding `keepalive.signed_in_when` for Wired took a person opening a CDP
 * session on the profile and reading the rendered header. runpod was waiting
 * behind that. The keep-alive already has the one page this can be read from,
 * so it writes down what it saw.
 *
 * The saved Wired pages are deliberately **not** checked in as fixtures: the
 * owner's account address is in them. The shapes below are the structure
 * those pages have — two copies of each account link in the header, which is
 * what the by-hand capture found — without the identity.
 */
import { describe, expect, it } from "vitest";
import {
  capture,
  furnitureSuffix,
  pathIsFurniture,
  describe as describeCapture,
  isAccountPath,
  safeText,
  summarise,
  pageOf,
} from "../src/keepalive/calibrate.ts";

const signedIn = {
  links: [
    { href: "/", text: "Wired" },
    { href: "/account/profile", text: "My Account" },
    { href: "/account/profile", text: "My Account" },
    { href: "/account/link", text: "Verify Subscription" },
    { href: "/account/link", text: "Verify Subscription" },
    { href: "/story/some-piece", text: "Some piece" },
  ],
  body: "Wired My Account Verify Subscription Sign Out Some piece",
};

describe("what a signed-in page offers as a marker", () => {
  it("finds the account links and counts how many times each renders", () => {
    const found = summarise("https://www.wired.com/", signedIn);
    expect(found.candidates.map((c) => c.selector)).toEqual([
      'a[href="/account/link"]:visible',
      'a[href="/account/profile"]:visible',
    ]);
    // Two copies of one link is one candidate with a count of two. A header
    // that renders its menu twice is not two different markers.
    expect(found.candidates.every((c) => c.matches === 2)).toBe(true);
  });

  it("leaves ordinary links alone, so the list stays short enough to read", () => {
    const found = summarise("https://www.wired.com/", signedIn);
    expect(found.candidates).toHaveLength(2);
  });

  /**
   * What the real Wired homepage produced, checked before this was committed.
   *
   * Two copies each of five account links, "My Account" on the one that is the
   * marker, and — the part a first version got wrong — bare "account" counted
   * **168** times, which is a word in every menu and footer on the site. The
   * counted set is phrases only for that reason.
   */
  it("counts phrases that discriminate, not words that appear everywhere", () => {
    const found = summarise("https://www.wired.com/", {
      links: [],
      body: "My Account · Account settings · Subscribe · Subscription · Sign Out",
    });
    expect(found.words["my account"]).toBe(1);
    expect(found.words["sign out"]).toBe(1);
    expect(found.words["account"]).toBeUndefined();
    expect(found.words["subscribe"]).toBeUndefined();
  });

  /** Real menu text from that page, which the first redaction rule withheld. */
  it("prints ordinary menu text, because a list of lengths is safe and useless", () => {
    expect(safeText("Verify Subscription")).toBe("Verify Subscription");
    expect(safeText("View Saved Stories")).toBe("View Saved Stories");
    expect(safeText("Manage Account")).toBe("Manage Account");
  });

  /**
   * The signal the owner actually reads: "Sign Out" present and "Sign In"
   * absent. Counted from visible text, because the markup is not the page —
   * the by-hand capture found eleven raw "Sign In" hits on this site, every one
   * an i18n string in a JSON blob and none of them rendered.
   */
  it("counts the phrases that separate the two states", () => {
    const found = summarise("https://www.wired.com/", signedIn);
    expect(found.words["sign out"]).toBe(1);
    expect(found.words["sign in"]).toBeUndefined();
    expect(found.words["my account"]).toBe(1);
  });

  /** And a word it has never met is still withheld, which is the safe way to be wrong. */
  it("withholds text it does not recognise, even when that text is harmless", () => {
    expect(safeText("Wishlist")).toBe("(withheld, 8 chars)");
  });

  it("reads the other state the same way, which is what makes them comparable", () => {
    const anon = summarise("https://www.wired.com/", {
      links: [
        { href: "/", text: "Wired" },
        { href: "/auth/initiate?redirectURL=%2F", text: "Sign In" },
      ],
      body: "Wired Sign In Subscribe",
    });
    expect(anon.candidates).toEqual([]);
    expect(anon.words["sign in"]).toBe(1);
    expect(anon.words["sign out"]).toBeUndefined();
  });
});

/**
 * The account menu on a lot of sites says who you are. The saved Wired pages
 * have the owner's address in them, and these events are read by the
 * dashboard, quoted between sessions and pasted into reports.
 */
describe("what does not go in the log", () => {
  it("keeps generic account vocabulary, which is the part that carries meaning", () => {
    expect(safeText("My Account")).toBe("My Account");
    expect(safeText("  Sign Out ")).toBe("Sign Out");
  });

  it("withholds anything else, and says how long it was rather than dropping it", () => {
    expect(safeText("someone@example.com")).toBe("(withheld, 19 chars)");
    expect(safeText("Someone F")).toBe("(withheld, 9 chars)");
  });

  it("records an account link whose text is a person, without the person", () => {
    const found = summarise("https://x.test/", {
      links: [{ href: "/account", text: "someone@example.test" }],
      body: "someone@example.test",
    });
    expect(found.candidates[0]!.selector).toBe('a[href="/account"]:visible');
    expect(found.candidates[0]!.text).toBe("(withheld, 20 chars)");
    expect(JSON.stringify(found)).not.toContain("someone@example.test");
  });

  /**
   * A marker whose text is different for every reader is a marker nobody should
   * calibrate on, so withholding it is not only a privacy rule — it is the
   * honest reading of that candidate.
   */
  it("says as much in the message the owner reads", () => {
    const message = describeCapture(
      summarise("https://x.test/", {
        links: [{ href: "/account", text: "someone@example.test" }],
        body: "",
      }),
      "wired",
    );
    expect(message).toContain("withheld");
    expect(message).not.toContain("someone@example.test");
  });

  /**
   * Plan 9deba59: pgcmls's line after a library redemption named NYT's purchase confirmation whole, its `prtkn=`
   * among the query, in 16 events. The page names itself by origin and path; the query and fragment stay out.
   */
  it("names the page it read by origin and path, never its query", () => {
    const read = "https://www.nytimes.com/activate-access/purchase-confirmation?prtkn=SBS_0000000&source=access_code_redemption&redirect_uri=#top";
    const message = describeCapture(summarise(read, { links: [], body: "" }), "pgcmls");
    expect(message).toContain("read https://www.nytimes.com/activate-access/purchase-confirmation and found");
    expect(message).not.toContain("prtkn");
    expect(message).not.toContain("SBS_0000000");
    expect(message).not.toContain("redirect_uri");
    expect(pageOf("https://x.test/a/b?c=d#e")).toBe("https://x.test/a/b");
    expect(pageOf("not a url?with=query")).toBe("not a url");
  });
});

describe("which paths are worth proposing", () => {
  it("takes the obvious account paths and their children", () => {
    expect(isAccountPath("/account")).toBe(true);
    expect(isAccountPath("/account/profile")).toBe(true);
    expect(isAccountPath("https://www.wired.com/account/link")).toBe(true);
    expect(isAccountPath("/logout")).toBe(true);
  });

  it("leaves everything else, including a path that merely contains one", () => {
    expect(isAccountPath("/")).toBe(false);
    expect(isAccountPath("/story/accounting-software")).toBe(false);
    expect(isAccountPath("/newsletter/account-of-the-week")).toBe(false);
    expect(isAccountPath("not a url at all")).toBe(false);
  });
});

describe("the message the owner reads", () => {
  it("names the URL, the candidates and the counts", () => {
    const message = describeCapture(summarise("https://www.wired.com/", signedIn), "wired");
    expect(message).toContain("https://www.wired.com/");
    expect(message).toContain('a[href="/account/profile"]:visible');
    expect(message).toContain("×2");
    expect(message).toContain('"sign out" 1');
  });

  /**
   * The thing this must keep saying. One capture cannot tell a signed-in marker
   * from a link that is in the footer of every page; only a capture in the
   * other state can, which is exactly how the Wired marker was established.
   */
  it("says that one capture is not an answer", () => {
    const message = describeCapture(summarise("https://www.wired.com/", signedIn), "wired");
    expect(message).toContain("one side of a comparison");
  });

  it("says so plainly when there was nothing to find", () => {
    const message = describeCapture(summarise("https://x.test/", { links: [], body: "" }), "runpod");
    expect(message).toContain("no account-path links");
    expect(message).toContain("no control words visible");
  });
});

describe("a capture that cannot be taken", () => {
  /**
   * Note-taking is a convenience. A keep-alive that failed because its notes
   * failed would be a worse daemon than one that takes no notes.
   */
  it("yields an empty capture rather than failing the visit", async () => {
    const found = await capture({
      url: () => "https://x.test/",
      evaluate: async () => {
        throw new Error("Execution context was destroyed");
      },
    });
    expect(found).toEqual({ url: "https://x.test/", candidates: [], words: {} });
  });
});

/**
 * The shape the vocabulary could not describe, M21.
 *
 * LinkedIn's candidate read came back "no account-path links — no control words
 * visible", and the page was not the problem. Its signed-in header has no
 * `/account` link and no "My Account" or "Sign out" text: the account control
 * is a **"Me" button with an avatar**. The old vocabulary had no way to say
 * that, so it said nothing — and an empty report looks exactly like a working
 * one, which is how a read meant to save somebody writing a selector from
 * memory would have sent them back to writing one from memory.
 */
describe("a site whose account control is not a link", () => {
  const linkedin = {
    links: [
      { href: "/feed/", text: "Home" },
      { href: "/mynetwork/", text: "My Network" },
    ],
    images: [{ alt: "Someone Example", selector: "img[alt]" }],
    buttons: [
      { label: "", text: "Me" },
      { label: "Notifications", text: "" },
    ],
    region: "Home My Network Me Notifications",
    body: "Home My Network Me Notifications and a great deal of feed",
  };

  it("finds the button that no link would have shown", () => {
    const found = summarise("https://www.linkedin.com/feed/", linkedin);
    const selectors = found.candidates.map((c) => c.selector);
    /**
     * The role form, because "a button whose accessible name is Me" is what is
     * meant and it does not care where the text sits. `:text-is` matches the
     * **smallest** element containing the text, so a label in a nested span —
     * ordinary markup, and LinkedIn's — is not matched by
     * `button:text-is("Me")` at all. That selector counted zero on a live page
     * where the element was right there.
     *
     * `has-text` stays out of first place for the opposite reason: it is a
     * case-insensitive substring, and LinkedIn's header carries "Messaging" and
     * "Home".
     */
    expect(selectors).toContain('role=button[name="Me"]');
    expect(selectors).toContain('button[aria-label="Notifications"]:visible');
    expect(selectors).toContain('button[aria-label="Notifications"]:visible');
  });

  /**
   * The element that matched, not the one we hoped for, M21.
   *
   * `button, [role=button]` matches two different things and the selector said
   * `button:` for both. LinkedIn's account control is the second kind, so the
   * read found it, described it as a `<button>`, and handed over a selector
   * that matched nothing — the manager wrote it into the config and the very
   * next keep-alive answered "did not appear" on the page the read had just
   * found it on.
   *
   * That is worse than the empty read it replaced. An empty read says "I found
   * nothing"; this one said "here it is" and was wrong, carrying the authority
   * of a measurement.
   */
  it("names the element it matched, so a div is not described as a button", () => {
    const found = summarise("https://www.linkedin.com/feed/", {
      links: [],
      buttons: [
        { label: "", text: "Me", tag: "div", role: "button" },
        { label: "Search", text: "", tag: "button", role: "" },
      ],
      body: "",
    });
    // The tag survives into the alternatives, which is where it matters: the
    // role form is indifferent to the element, and the fallbacks are not.
    const me = found.candidates.find((c) => c.text === "Me")!;
    expect(me.alternatives).toContain('div[role="button"]:has(:text-is("Me")):visible');
    expect(found.candidates.map((c) => c.selector)).toContain('button[aria-label="Search"]:visible');
  });

  /**
   * And the avatar, whose alt is the account holder. It is recorded because an
   * image whose alt is a person only exists when somebody is signed in — and
   * the name itself is withheld, because these events reach the dashboard and
   * other sessions.
   */
  /** bcpl on a signed-in WSJ article, 3 November 2026: the account button is the holder's name, in its text only. */
  it("never puts a text-only button's text in a selector unless it is control words", () => {
    const found = summarise("https://www.wsj.com/politics/a-story-1a2b3c4d", {
      links: [],
      buttons: [
        { label: "", text: "Zelda Quill", tag: "button", role: "" },
        { label: "", text: "Sign In", tag: "button", role: "" },
        { label: "Open Search", text: "", tag: "button", role: "" },
      ],
      body: "",
    });
    expect(JSON.stringify(found)).not.toContain("Zelda");
    expect(describeCapture(found, "bcpl")).not.toContain("Zelda");
    const selectors = found.candidates.map((c) => c.selector);
    expect(selectors).toContain('role=button[name="Sign In"]');
    expect(selectors).toContain('button[aria-label="Open Search"]:visible');
  });

  it("records the avatar without recording who it is", () => {
    const found = summarise("https://www.linkedin.com/feed/", linkedin);
    const avatar = found.candidates.find((c) => c.selector.startsWith("img[alt]"))!;
    expect(avatar.text).toBe("(withheld, 15 chars)");
    expect(JSON.stringify(found)).not.toContain("Someone");
  });

  it("no longer reports a perfectly good page as empty", () => {
    const found = summarise("https://www.linkedin.com/feed/", linkedin);
    expect(found.candidates.length).toBeGreaterThan(0);
    expect(describeCapture(found, "social-linkedin")).not.toContain("no account-path links");
  });
});

describe("selectors that survive the next visit", () => {
  /**
   * Wired's account link carries `?stc=benefits` and LinkedIn hangs tracking
   * parameters on everything. A selector written from a full href is a selector
   * that breaks, and worse, two renderings of one control read as two
   * candidates.
   */
  it("keeps the path and drops the query, folding one control into one candidate", () => {
    const found = summarise("https://www.wired.com/", {
      links: [
        { href: "/account/profile", text: "My Account" },
        { href: "/account/profile?stc=benefits", text: "My Account" },
      ],
      body: "",
    });
    expect(found.candidates).toHaveLength(1);
    expect(found.candidates[0]).toMatchObject({
      selector: 'a[href="/account/profile"]:visible',
      matches: 2,
    });
  });

  it("reads an absolute href down to its path too", () => {
    const found = summarise("https://www.wired.com/", {
      links: [{ href: "https://www.wired.com/account/profile", text: "Manage Account" }],
      body: "",
    });
    expect(found.candidates[0]!.selector).toBe('a[href="/account/profile"]:visible');
  });
});

/**
 * Control words are counted in the header, not the whole page.
 *
 * "Sign in" in the body of an article is prose. In the header it is the state
 * of the session, which is the only place it means anything.
 */
describe("where a control word counts", () => {
  it("counts the header and ignores the article that mentions signing in", () => {
    const found = summarise("https://www.wired.com/story/x", {
      links: [],
      region: "My Account Sign Out",
      body: "My Account Sign Out — and a story about how to sign in to things safely",
    });
    expect(found.words["sign out"]).toBe(1);
    expect(found.words["sign in"]).toBeUndefined();
  });
});

/**
 * A read that hands over a selector must check that the selector works, M21.
 *
 * This read found LinkedIn's account control, named it
 * `button:text-is("Me"):visible`, the manager wrote that into the owner's
 * config, and the next keep-alive waited ten seconds and saw nothing — on the
 * page the read had just found it on. The element was real, visible, and a
 * `<button>` whose text is "Me". The selector still matched **zero** elements
 * in Playwright's engine, with and without `:visible`, because `:text-is`
 * matches the smallest element containing the text and LinkedIn's label sits in
 * a nested span.
 *
 * The read describes the DOM in its own terms; a selector is a sentence in
 * Playwright's. Proposing one without asking Playwright whether it parses is
 * proposing a translation nobody checked — and an empty read, which says "I
 * found nothing" and sends somebody looking, is the better failure.
 */
describe("checking the selector before handing it over", () => {
  const page = (counts: Record<string, number>, read: unknown) => ({
    url: () => "https://www.linkedin.com/feed/",
    evaluate: async () => read,
    count: async (selector: string) => counts[selector] ?? 0,
  });

  const linkedinRead = {
    links: [],
    buttons: [{ label: "", text: "Me", tag: "button", role: "" }],
    region: "Me",
    body: "Me",
  };

  it("falls through to a form the page can actually match", async () => {
    const found = await capture(
      // The role form matches; `:text-is` does not, which is the real page.
      page({ 'role=button[name="Me"]': 1 }, linkedinRead),
    );
    expect(found.candidates).toHaveLength(1);
    expect(found.candidates[0]!.selector).toBe('role=button[name="Me"]');
    expect(found.candidates[0]!.matches).toBe(1);
  });

  it("tries the next form when the first matches nothing", async () => {
    const found = await capture(
      page({ 'button:has(:text-is("Me")):visible': 2 }, linkedinRead),
    );
    expect(found.candidates[0]!.selector).toBe('button:has(:text-is("Me")):visible');
    expect(found.candidates[0]!.matches).toBe(2);
  });

  /**
   * And reports nothing rather than something wrong. A candidate no form of
   * which Playwright can find is not a lead; it is a lead that would waste
   * somebody's afternoon and then be believed over the page.
   */
  it("drops a candidate no form of which the page can match, and counts it", async () => {
    const found = await capture(page({}, linkedinRead));
    expect(found.candidates).toEqual([]);
    expect(found.unverified).toBe(1);
    // Said out loud, because "this page has nothing" and "this page has
    // something I cannot describe" are different, and only the second is a
    // reason to widen the vocabulary again.
    expect(describeCapture(found, "social-linkedin")).toContain("no selector could match");
  });

  /** Without a page to ask, it reports what it shaped and claims nothing more. */
  it("still works with no way to check, which is what the unit tests use", async () => {
    const found = await capture({
      url: () => "https://x.test/",
      evaluate: async () => linkedinRead,
    });
    expect(found.candidates).toHaveLength(1);
    expect(found.unverified).toBeUndefined();
  });
});

/**
 * A selector is text, M22, and the redaction was only applied to the field that
 * was easy to see.
 *
 * The Washington Post's candidate read printed
 * `button[aria-label="example.com - account options"]` with the **text**
 * withheld as "(withheld, 29 chars)". The owner's account identifier went
 * into the event store anyway, in the selector, because only `text` went
 * through `safeText`. Two fields describing one element, one of them guarded.
 */
describe("what goes into a selector", () => {
  const page = (read: unknown, counts: Record<string, number> = {}) => ({
    url: () => "https://www.washingtonpost.com/",
    evaluate: async () => read,
    count: async (selector: string) => counts[selector] ?? 1,
  });

  it("never prints an aria-label that carries an identifier", async () => {
    const found = await capture(
      page({
        links: [],
        buttons: [
          { label: "example.com - account options", text: "", tag: "button", role: "" },
        ],
        region: "",
        body: "",
      }),
    );
    const said = JSON.stringify(found);
    expect(said).not.toContain("example");
    // And what it proposes instead is a real selector, matched against the page
    // like every other before it is reported.
    expect(found.candidates[0]!.selector).toBe('button[aria-label$="account options"]:visible');
  });

  /** A label that is entirely furniture is still printed whole. */
  it("prints a label that carries nothing about anybody", async () => {
    const found = await capture(
      page({
        links: [],
        buttons: [{ label: "My Account", text: "", tag: "button", role: "" }],
        region: "",
        body: "",
      }),
    );
    expect(found.candidates[0]!.selector).toBe('button[aria-label="My Account"]:visible');
  });

  /**
   * And a label with no furniture tail at all proposes nothing rather than
   * something wrong — `[aria-label]` alone would match every labelled button on
   * the page, which is a lead that wastes an afternoon.
   */
  it("proposes nothing when there is no safe way to say it", () => {
    expect(furnitureSuffix("example.com - account options")).toBe("account options");
    expect(furnitureSuffix("Someone Example")).toBeNull();
    // One word is too weak: "options" alone matches anything.
    expect(furnitureSuffix("someone options")).toBeNull();
  });

  /**
   * Paths are selectors too. `/account/profile` is furniture;
   * `/u/someone-example` and `/users/48213/settings` are the same leak by
   * another route.
   */
  it("skips an account path that carries a name or a number", () => {
    expect(pathIsFurniture("/account/profile")).toBe(true);
    expect(pathIsFurniture("/account/saved")).toBe(true);
    expect(pathIsFurniture("/u/someone-example")).toBe(false);
    expect(pathIsFurniture("/users/48213/settings")).toBe(false);
  });

  it("leaves such a link out of the capture entirely", () => {
    const found = summarise("https://x.test/", {
      links: [
        { href: "/account/profile", text: "My Account" },
        { href: "/profile/someone-example", text: "My Account" },
      ],
      body: "",
    });
    expect(found.candidates.map((c) => c.selector)).toEqual([
      'a[href="/account/profile"]:visible',
    ]);
    expect(JSON.stringify(found)).not.toContain("example");
  });
});

/**
 * The header is a ranking, not a filter, M22.
 *
 * The region filter excluded the one element that mattered on The Verge: an
 * `<a href="/account/profile">ACCOUNT</a>`, visible, and **not inside any
 * header, nav or [role=navigation]**. The read reported nothing while the
 * owner could see the control on screen. "Where a site puts its account
 * control" is a convention, not a rule, and a filter built on a convention
 * reports every site that breaks it as empty — which looks exactly like a site
 * that has nothing, which is the failure this whole read exists to avoid.
 */
describe("an account link that is not in the header", () => {
  const verge = {
    links: [
      { href: "/", text: "The Verge", in_region: true },
      { href: "/tech", text: "Tech", in_region: true },
      // The one that matters, outside every region, as the owner's read
      // through a granted session found it.
      { href: "/account/profile", text: "ACCOUNT", in_region: false },
    ],
    buttons: [],
    region: "The Verge Tech",
    body: "The Verge Tech ACCOUNT",
  };

  it("is found, where the region filter dropped it", () => {
    const found = summarise("https://www.theverge.com/", verge);
    expect(found.candidates.map((c) => c.selector)).toContain(
      'a[href="/account/profile"]:visible',
    );
  });

  /**
   * And a header one still outranks it, which is what the region was worth:
   * a good tie-breaker and a bad gate.
   */
  it("ranks below the same kind of link in the header", () => {
    const found = summarise("https://x.test/", {
      links: [
        { href: "/settings", text: "Settings", in_region: false },
        { href: "/account", text: "My Account", in_region: true },
      ],
      buttons: [],
      body: "",
    });
    expect(found.candidates.map((c) => c.selector)).toEqual([
      'a[href="/account"]:visible',
      'a[href="/settings"]:visible',
    ]);
  });

  /** One copy in the header is enough to rank the whole candidate there. */
  it("ranks a link that renders both inside and outside as a header one", () => {
    const found = summarise("https://x.test/", {
      links: [
        { href: "/account", text: "My Account", in_region: false },
        { href: "/account", text: "My Account", in_region: true },
        { href: "/settings", text: "Settings", in_region: false },
        { href: "/settings", text: "Settings", in_region: false },
        { href: "/settings", text: "Settings", in_region: false },
      ],
      buttons: [],
      body: "",
    });
    // /settings renders three times and /account twice; the header wins anyway.
    expect(found.candidates[0]!.selector).toBe('a[href="/account"]:visible');
  });
});

/**
 * The widening had to reach the buttons too, M22.
 *
 * The region became a ranking for links and stayed a filter for buttons and
 * images, so The Atlantic's read still came back "no account-path links —
 * visible text: 'my account' 1" on the very next visit. The daemon could see
 * the words and not the control, twice, for two different reasons in the same
 * function.
 */
describe("an account control that is a button, outside the header", () => {
  it("is found, and ranks below a header one", () => {
    const found = summarise("https://www.theatlantic.com/", {
      links: [],
      buttons: [
        { label: "", text: "My Account", tag: "button", role: "", in_region: false },
        { label: "Search", text: "", tag: "button", role: "", in_region: true },
      ],
      region: "Search",
      body: "My Account Search",
    });
    const selectors = found.candidates.map((c) => c.selector);
    expect(selectors).toContain('role=button[name="My Account"]');
    // The header button ranks first; the account one is still there.
    expect(selectors[0]).toBe('button[aria-label="Search"]:visible');
  });

  /** And `/me`, the shape the path list did not have. */
  it("treats /me as an account path", () => {
    expect(isAccountPath("/me")).toBe(true);
    expect(isAccountPath("/me/settings")).toBe(true);
    expect(isAccountPath("/medium-rare")).toBe(false);
  });
});

/**
 * "The words are here and I cannot describe the element", M22.
 *
 * The Atlantic counted "my account" in its visible text and proposed no
 * selector for it, twice, through two different gaps in one function. A read
 * that can say what carries a phrase ends that loop; one that only says "no
 * account-path links" sends somebody guessing, and it sent two of us.
 *
 * Shapes only — tag, whether it has an href — never attribute values, which is
 * where the Washington Post's identifier lived.
 */
describe("saying what carries a phrase nothing described", () => {
  it("names the shape when a phrase has no candidate", () => {
    const found = summarise("https://www.theatlantic.com/", {
      links: [],
      buttons: [],
      carriers: [{ phrase: "my account", tag: "span", has_href: false, role: "" }],
      region: "My Account",
      body: "My Account",
    });
    expect(found.candidates).toEqual([]);
    expect(found.carrying).toEqual(['"my account" is a <span>']);
    expect(describeCapture(found, "theatlantic")).toContain("on the page but not described");
  });

  /**
   * A link whose path cannot be a selector gets one from its **name** instead.
   *
   * The Atlantic's "my account" is a link to a per-account path: it would leak,
   * and it would be different for every reader. Its accessible name is stable
   * and is furniture by construction, because it came from the counted-phrase
   * list. Three rounds of narrowing led here — links were only ever proposed by
   * path, so a site with an identifier in the path had no candidate at all
   * while its control sat in plain sight with a perfectly good name on it.
   */
  it("proposes a link by its name when its path carries an identifier", () => {
    const found = summarise("https://www.theatlantic.com/", {
      links: [],
      carriers: [
        { phrase: "my account", tag: "a", has_href: true, role: "", href: "/u/48213/" },
      ],
      body: "",
    });
    expect(found.candidates.map((c) => c.selector)).toEqual(['role=link[name="my account" i]']);
    expect(JSON.stringify(found)).not.toContain("48213");
    // And it is no longer reported as undescribed, because it has been described.
    expect(found.carrying).toBeUndefined();
  });

  it("distinguishes a link from an anchor with no href", () => {
    const withHref = summarise("https://x.test/", {
      links: [],
      carriers: [{ phrase: "my account", tag: "a", has_href: true, role: "", href: "/account" }],
      body: "",
    });
    expect(withHref.carrying).toEqual(['"my account" is a link to /account']);

    // A furniture path is printed, which says the account-path list is missing
    // a shape rather than that the path is unusable.
    expect(
      summarise("https://x.test/", {
        links: [],
        carriers: [
          { phrase: "my account", tag: "a", has_href: true, role: "", href: "/subscriber/home" },
        ],
        body: "",
      }).carrying,
    ).toEqual(['"my account" is a link to /subscriber/home']);

    const without = summarise("https://x.test/", {
      links: [],
      carriers: [{ phrase: "my account", tag: "a", has_href: false, role: "" }],
      body: "",
    });
    expect(without.carrying).toEqual(['"my account" is an anchor with no href']);
  });

  /** And it carries no attribute values, for the reason the Post taught. */
  it("says nothing about what the element's attributes hold", () => {
    const found = summarise("https://x.test/", {
      links: [],
      carriers: [{ phrase: "my account", tag: "button", has_href: false, role: "button" }],
      body: "",
    });
    expect(JSON.stringify(found.carrying)).not.toMatch(/aria|href=|class/);
    expect(found.carrying).toEqual(['"my account" is a button']);
  });
});

/**
 * A link's href need not start with a slash, 16 September 2026.
 *
 * Google's account page writes `href="personal-info"` — the attribute is
 * literally relative — so `a[href="/personal-info"]` counts **zero** while the
 * link sits plainly in the DOM. `pathOf` resolves it to `/personal-info`, which
 * is right for deciding whether it is furniture and wrong for building a
 * selector, and the verification step then drops the candidate for matching
 * nothing.
 *
 * The read on that page therefore offered exactly one suggestion,
 * `button[aria-label="Help"]`, which is on the signed-out page too, and the
 * manager calibrated the profile by hand from the live page instead. Counted
 * against the real page: `a[href="personal-info"]` four, `a[href="/personal-info"]`
 * zero.
 *
 * This is the read's own failure mode, not the page's: an empty answer that
 * looks exactly like a page with nothing on it.
 */
describe("a page whose links are written relative", () => {
  /** A `Readable` whose selector engine behaves like Playwright on that page. */
  function googleAccountPage() {
    return {
      url: () => "https://myaccount.google.com/",
      evaluate: async () => ({
        // Account-shaped **and** written relative, which is the combination
        // the fix is about. Google's own `personal-info` and
        // `data-and-privacy` are not account-shaped at all — a separate gap,
        // reported rather than patched here, because widening
        // `ACCOUNT_PATHS` changes what is proposed as a marker on every site.
        links: [
          { href: "account/profile", text: "Personal info", in_region: true },
          { href: "account/profile", text: "Personal info", in_region: false },
          { href: "settings/account", text: "Data and privacy", in_region: true },
        ],
        buttons: [],
        images: [],
        words: {},
      }),
      // Matches the attribute as written, exactly as a browser does: the
      // absolute form finds nothing, the relative form finds the links.
      count: async (selector: string) => {
        const written = /a\[href="([^"]*)"\]/.exec(selector)?.[1];
        if (written === undefined) return 0;
        if (written === "account/profile") return 2;
        if (written === "settings/account") return 1;
        return 0;
      },
    };
  }

  it("proposes a selector that actually matches", async () => {
    const found = await capture(googleAccountPage());
    const selectors = found.candidates.map((c) => c.selector);
    expect(selectors, "the absolute form matches nothing on this page").not.toContain(
      'a[href="/account/profile"]:visible',
    );
    expect(selectors).toContain('a[href="account/profile"]:visible');
    expect(selectors).toContain('a[href="settings/account"]:visible');
  });

  /**
   * And it reports the count the page really gives, rather than the count the
   * DOM read guessed. `data-and-privacy` matching exactly one is what made it
   * the marker; a candidate matching two is a worse marker and has to say so.
   */
  it("reports what the page answered, not what the read counted", async () => {
    const found = await capture(googleAccountPage());
    const byName = new Map(found.candidates.map((c) => [c.selector, c.matches]));
    expect(byName.get('a[href="settings/account"]:visible')).toBe(1);
    expect(byName.get('a[href="account/profile"]:visible')).toBe(2);
  });

  /**
   * The alternatives are built from the **path**, never from the href as
   * written. A href can carry a query with an account in it, and the path has
   * already been through `pathIsFurniture`; using the raw attribute would be
   * the 15 September leak arriving through a third field.
   */
  it("never builds a selector from the raw href", async () => {
    const found = await capture({
      url: () => "https://example.test/",
      evaluate: async () => ({
        links: [{ href: "account/profile?token=SECRETVALUE", text: "Account", in_region: true }],
        buttons: [],
        images: [],
        words: {},
      }),
      count: async () => 1,
    });
    for (const candidate of found.candidates) {
      expect(candidate.selector).not.toContain("SECRETVALUE");
      expect(candidate.selector).not.toContain("token");
    }
  });

  /**
   * A site whose links are ordinary is unaffected: the absolute form is tried
   * first and lands, so nothing about the common case changes.
   */
  it("still prefers the absolute form where it works", async () => {
    const found = await capture({
      url: () => "https://www.theverge.com/",
      evaluate: async () => ({
        links: [{ href: "/account/profile", text: "ACCOUNT", in_region: false }],
        buttons: [],
        images: [],
        words: {},
      }),
      count: async (selector: string) => (selector === 'a[href="/account/profile"]:visible' ? 1 : 0),
    });
    expect(found.candidates.map((c) => c.selector)).toContain('a[href="/account/profile"]:visible');
  });
});

/**
 * An empty answer that says why it is empty.
 *
 * Google's account page carries a navigation full of real links —
 * `personal-info`, `security`, `data-and-privacy` — and not one of them is
 * account-shaped, because on that site the whole page *is* the account page.
 * The read answered "no account-path links", which is true and reads exactly
 * like a page with nothing on it, and the profile was calibrated by hand.
 *
 * `ACCOUNT_PATHS` is deliberately **not** widened to cover this. "Any furniture
 * path on a claimed host" admits `/about`, `/help` and `/terms`, all present
 * when signed out, and a marker drawn from that pool would answer `ok` to a
 * signed-out browser — trading a confident empty answer for a confident wrong
 * one, against the invariant this probe is built on. So the count is reported
 * instead: "nothing here" becomes "something here that I am not allowed to
 * guess about", which is an instruction rather than a silence.
 */
describe("a page with links on it and nothing to propose", () => {
  const googleShaped = {
    url: () => "https://myaccount.google.com/",
    evaluate: async () => ({
      links: ["personal-info", "security", "linkedapps", "data-and-privacy"].map((href) => ({
        href,
        text: href,
        in_region: true,
      })),
      buttons: [],
      images: [],
      words: {},
    }),
    count: async () => 1,
  };

  it("says how many links were there, and what to do about it", async () => {
    const found = await capture(googleShaped);
    expect(found.candidates).toEqual([]);
    expect(found.other_links).toBe(4);
    const line = describeCapture(found, "google");
    expect(line).toContain("the page carried 4 other link(s)");
    expect(line).toContain("needs a hand reading against a signed-out capture");
  });

  /**
   * A count and nothing else leaves that branch — no path, no text, no
   * attribute — so there is nothing to redact and no gate is needed. The first
   * version gated it on `pathIsFurniture`, which rejected Google's own links
   * because "personal" and "info" are not in a word list built for account
   * vocabulary, so the sentence never fired on the page it was written for.
   */
  it("writes down no part of a link it merely counted", async () => {
    const found = await capture({
      url: () => "https://example.test/",
      evaluate: async () => ({
        links: [{ href: "/u/someone/timeline?token=SECRET", text: "Timeline", in_region: true }],
        buttons: [],
        images: [],
        words: {},
      }),
      count: async () => 1,
    });
    expect(found.other_links).toBe(1);
    const line = describeCapture(found, "example");
    expect(line).not.toContain("someone");
    expect(line).not.toContain("SECRET");
    expect(line).not.toContain("timeline");
  });

  /**
   * And it stays quiet when there is something to propose. The sentence exists
   * for the case that reads as "the page has nothing on it"; alongside
   * candidates it would be noise on every uncalibrated news homepage in the
   * config.
   */
  it("says nothing extra when a candidate was found", async () => {
    const found = await capture({
      url: () => "https://www.theverge.com/",
      evaluate: async () => ({
        links: [
          { href: "/account/profile", text: "ACCOUNT", in_region: false },
          { href: "/tech", text: "Tech", in_region: false },
        ],
        buttons: [],
        images: [],
        words: {},
      }),
      count: async () => 1,
    });
    expect(describeCapture(found, "theverge")).not.toContain("other link(s)");
  });
});
