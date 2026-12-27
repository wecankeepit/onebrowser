import { describe, expect, it } from "vitest";
import { createItemStore, looksLikeText, MAX_ITEMS, safeContentType } from "../src/reading/items.ts";
import { createScrubber, rewriteUrlsIn } from "../src/reading/scrub.ts";

/**
 * M27: the wire carries an item id and never a URL from a client.
 *
 * That is what stops the proxy becoming an open relay on the owner's
 * tailnet. A client cannot ask for an address — only for something the daemon
 * already decided to serve it.
 */
describe("what the wire carries instead of a URL", () => {
  it("gives the same asset one id however often it appears", () => {
    const items = createItemStore();
    const once = items.idFor("https://publisher.invalid/icon.png");
    expect(items.idFor("https://publisher.invalid/icon.png")).toBe(once);
    expect(items.size).toBe(1);
  });

  it("never resolves an id it did not issue", () => {
    const items = createItemStore();
    const real = items.idFor("https://publisher.invalid/a.png")!;
    expect(items.urlFor(real)).toBe("https://publisher.invalid/a.png");
    expect(items.urlFor("not-an-id"), "a guess resolves to nothing").toBeNull();
    expect(items.urlFor(""), "and so does nothing").toBeNull();
  });

  /**
   * **An id is a capability scoped to one reading.** A stale link in a tab the
   * owner left open a day ago should be inert, not a standing right to fetch
   * something through the daemon.
   */
  it("does not honour one session's id in another", () => {
    const first = createItemStore();
    const second = createItemStore();
    const id = first.idFor("https://publisher.invalid/a.png")!;
    expect(second.urlFor(id)).toBeNull();
  });

  /**
   * Bounded, and the overflow is visible rather than silent. A page past the
   * cap loses assets, which somebody can see; a daemon holding an unbounded map
   * is something nobody sees until the machine swaps — and this one swaps.
   */
  it("stops issuing rather than growing without limit", () => {
    const items = createItemStore();
    for (let i = 0; i < MAX_ITEMS; i += 1) items.idFor(`https://publisher.invalid/${i}.png`);
    expect(items.size).toBe(MAX_ITEMS);
    expect(items.overflowed, "not yet").toBe(false);

    expect(items.idFor("https://publisher.invalid/one-too-many.png")).toBeNull();
    expect(items.overflowed, "and it says so").toBe(true);
    // The ones already issued keep working; overflow is not a reset.
    expect(items.urlFor(items.idFor("https://publisher.invalid/0.png")!)).toBe(
      "https://publisher.invalid/0.png",
    );
  });

  it("ids are opaque rather than a count of the page's assets", () => {
    const items = createItemStore();
    const a = items.idFor("https://publisher.invalid/a.png")!;
    const b = items.idFor("https://publisher.invalid/b.png")!;
    expect(a).not.toBe(b);
    expect(a).not.toMatch(/^\d+$/);
    expect(b).not.toContain("publisher");
  });
});

/**
 * **A stylesheet served verbatim puts the publisher back one hop later**, which
 * is the requirement "the CSS body is rewritten, not merely served".
 *
 * The path that makes it real rather than theoretical: rrweb inlines
 * same-origin stylesheets, but a **cross-origin `@import`** cannot be read, so
 * it survives in the payload as a URL. The scrub turns that into an item id;
 * the viewer asks for it; the proxy serves CSS — and that CSS carries its own
 * `url()` and `@import`.
 */
describe("the CSS the proxy serves", () => {
  it("rewrites the body rather than passing it through", () => {
    const items = createItemStore();
    const ours = "/api/reading/s1/item/";
    const rewrite = (url: string) => {
      const id = items.idFor(url);
      return id === null ? "" : `${ours}${id}`;
    };

    const served = rewriteUrlsIn(
      `@import url("https://publisher.invalid/more.css");
       .hero{background:url(https://publisher.invalid/hero.jpg)}
       @font-face{src:url('https://publisher.invalid/f.woff2') format('woff2')}`,
      rewrite,
      ours,
    );

    expect(served).not.toContain("publisher.invalid");
    expect(served).toContain(ours);
    // Three distinct assets, three ids — the import, the image and the font.
    expect(items.size).toBe(3);
    // And the CSS is still CSS: the `format('woff2')` descriptor survives.
    expect(served).toContain("format('woff2')");
  });

  /**
   * One rule, one implementation. The proxy uses the pass's own rewriter rather
   * than a second copy — **two implementations of one rule is the same defect
   * waiting in a different shape** — so the postcondition that holds for the
   * payload holds for what the proxy serves.
   */
  it("agrees with the scrub, because it is the same code", () => {
    const items = createItemStore();
    const ours = "/api/reading/s1/item/";
    const rewrite = (url: string) => `${ours}${items.idFor(url)}`;
    const css = ".a{background:url(https://publisher.invalid/x.png)}";

    const viaProxy = rewriteUrlsIn(css, rewrite, ours);
    const scrubber = createScrubber({ rewrite, ours });
    const viaPayload = scrubber.scrub({
      node: { tagName: "style", id: 1, attributes: { _cssText: css }, childNodes: [] },
    }) as { node: { attributes: Record<string, string> } };

    expect(viaProxy).toBe(viaPayload.node.attributes["_cssText"]);
    expect(scrubber.surviving({ css: viaProxy })).toEqual([]);
  });
});

/**
 * **What an asset may claim to be on the way out.**
 *
 * The publisher chooses this string and it goes into a response header. The
 * allow-list is on the permissive side, which is the only side a list belongs
 * on: *a response whose kind was not anticipated gets the restrictive
 * treatment, not the permissive one.* An incomplete list then costs an asset
 * rendering as a download rather than a document executing.
 */
describe("what an asset may claim to be", () => {
  it("lets through the kinds that render as assets", () => {
    expect(safeContentType("image/png")).toBe("image/png");
    expect(safeContentType("font/woff2")).toBe("font/woff2");
    expect(safeContentType("video/mp4")).toBe("video/mp4");
    expect(safeContentType("text/css")).toBe("text/css; charset=utf-8");
    // Parameters are dropped rather than echoed; we decide the charset.
    expect(safeContentType("image/png; charset=utf-8")).toBe("image/png");
  });

  /**
   * **`text/html` gets no special case and deliberately does not need one.** It
   * is simply not a kind that renders as an asset, so it falls to the default
   * along with everything nobody thought of. **An asset that is a document is
   * not an asset.**
   */
  it("refuses a document without naming documents", () => {
    expect(safeContentType("text/html")).toBe("application/octet-stream");
    expect(safeContentType("application/xhtml+xml")).toBe("application/octet-stream");
    expect(safeContentType("application/javascript")).toBe("application/octet-stream");
    // And the kind invented after this was written.
    expect(safeContentType("application/x-future-document")).toBe("application/octet-stream");
  });

  /**
   * A header value carrying CR or LF has no business reaching a header writer,
   * whatever today's framework happens to do with it.
   */
  it("cannot be used to write a second header", () => {
    expect(safeContentType("image/png\r\nX-Injected: yes")).toBe("application/octet-stream");
    expect(safeContentType("image/png\nX-Injected: yes")).toBe("application/octet-stream");
    expect(safeContentType("")).toBe("application/octet-stream");
    expect(safeContentType("nonsense")).toBe("application/octet-stream");
  });
});

/**
 * **Are these bytes text? A property of the bytes, at byte level.**
 *
 * The first version asked whether the buffer round-tripped through UTF-8 — a
 * narrower question wearing the same words, and the difference is exactly the
 * case that matters.
 */
describe("whether bytes are text", () => {
  it("says yes to text that is not UTF-8", () => {
    const latin1 = Buffer.concat([Buffer.from(".caf"), Buffer.from([0xe9]), Buffer.from("{}")]);
    expect(looksLikeText(latin1), "latin-1 is text").toBe(true);
    expect(looksLikeText(Buffer.from("ordinary ascii")), "so is ascii").toBe(true);
    expect(looksLikeText(Buffer.from("emoji ✅ and accents é")), "and utf-8").toBe(true);
  });

  /** A PNG has a NUL inside its first eight bytes, which is the whole test. */
  it("says no to the formats a page actually carries", () => {
    expect(looksLikeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00]))).toBe(false);
    expect(looksLikeText(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toBe(false);
    expect(looksLikeText(Buffer.from([0x00]))).toBe(false);
  });

  it("keeps the whitespace that text is made of", () => {
    expect(looksLikeText(Buffer.from("a\tb\r\nc"))).toBe(true);
    // A bell or a form feed is not whitespace anybody writes in a stylesheet.
    expect(looksLikeText(Buffer.from([0x61, 0x07]))).toBe(false);
  });
});
