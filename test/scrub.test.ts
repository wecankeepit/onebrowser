import { describe, expect, it } from "vitest";
import { createScrubber, surviving } from "../src/reading/scrub.ts";

/**
 * M27's one pass, and the assertion that is the requirement.
 *
 * Measured on 16 September, in somebody else's code: a viewer fetched
 * `/styles.css` and `/bg.png` from a publisher after the snapshot arrived,
 * because four `gate(url, kind)` calls covered four media kinds and a
 * stylesheet is not one of them — **CSS is a kind that contains all the other
 * kinds**. These tests exist to make that shape impossible here.
 */
const OURS = "/reading/item/";
function scrubber() {
  let next = 0;
  return createScrubber({
    // The real one allocates an opaque item id; the shape is what matters:
    // a client is handed an id and never a URL.
    rewrite: () => `${OURS}${++next}`,
    ours: OURS,
  });
}

describe("nothing a publisher serves survives the pass", () => {
  it("rewrites an attribute nobody enumerated", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 2,
      node: {
        type: 2,
        tagName: "div",
        id: 4,
        // Not `src`, not `href`, not on anyone's list. That is the point.
        attributes: { "data-hero": "https://publisher.invalid/hero.jpg" },
        childNodes: [],
      },
    }) as { node: { attributes: Record<string, string> } };

    expect(out.node.attributes["data-hero"]).toBe("/reading/item/1");
    expect(s.surviving(out)).toEqual([]);
  });

  it("rewrites url() inside an inlined stylesheet, which is where the leak was", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 2,
      node: {
        type: 2,
        tagName: "style",
        id: 7,
        attributes: {
          _cssText:
            "@font-face{src:url(https://publisher.invalid/f.woff2)} .x{background:url('https://publisher.invalid/bg.png')}",
        },
        childNodes: [],
      },
    });
    const said = JSON.stringify(out);
    expect(said).not.toContain("publisher.invalid");
    expect(said).toContain("/reading/item/");
    expect(s.surviving(out)).toEqual([]);
  });

  /** A protocol-relative reference resolves against the *viewer's* scheme. */
  it("rewrites a protocol-relative reference", () => {
    const s = scrubber();
    const out = s.scrub({ node: { id: 1, attributes: { src: "//publisher.invalid/a.png" } } });
    expect(s.surviving(out)).toEqual([]);
  });

  /**
   * The incremental half, which is the coverage requirement: a lazy image
   * getting its real `src` introduces a URL the snapshot never had. A check
   * that held for the first second of a page and not the rest would be a
   * guarantee covering the half it names.
   */
  it("rewrites a URL that only appears in a later mutation", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 3,
      data: {
        source: 0,
        attributes: [{ id: 12, attributes: { src: "https://publisher.invalid/lazy.jpg" } }],
      },
    });
    expect(s.surviving(out)).toEqual([]);
    expect(JSON.stringify(out)).not.toContain("publisher.invalid");
  });
});

describe("what it deliberately leaves alone", () => {
  /**
   * Prose is displayed, not fetched. Rewriting an article's own words would
   * corrupt the reading, which is the thing this whole path exists to deliver.
   */
  it("does not touch a URL written in the article's text", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        type: 3,
        id: 20,
        textContent: "The study is at https://publisher.invalid/paper and worth reading.",
      },
    }) as { node: { textContent: string } };
    expect(out.node.textContent).toContain("https://publisher.invalid/paper");
  });

  /** And a relative reference needs nothing: it resolves against us. */
  it("leaves a relative reference alone", () => {
    const s = scrubber();
    const out = s.scrub({ node: { id: 2, attributes: { src: "/local/a.png" } } }) as {
      node: { attributes: Record<string, string> };
    };
    expect(out.node.attributes["src"]).toBe("/local/a.png");
  });
});

describe("the CSS a mutation carries", () => {
  /**
   * A `texts` mutation is `{ id, value }` and nothing in it says whether the
   * string is stylesheet or prose. The answer is whether that id arrived as a
   * style node, which is why the scrubber remembers — and why the check must
   * use the same memory.
   */
  it("rewrites a text mutation on a node that arrived as CSS", () => {
    const s = scrubber();
    s.scrub({
      node: { type: 3, id: 33, isStyle: true, textContent: ".a{color:red}" },
    });
    expect(s.styleNodes.has(33)).toBe(true);

    const out = s.scrub({
      data: { source: 0, texts: [{ id: 33, value: ".a{background:url(https://publisher.invalid/x.png)}" }] },
    });
    expect(JSON.stringify(out)).not.toContain("publisher.invalid");
    expect(s.surviving(out)).toEqual([]);
  });

  it("leaves a text mutation on a prose node alone", () => {
    const s = scrubber();
    const out = s.scrub({
      data: { source: 0, texts: [{ id: 44, value: "see https://publisher.invalid/x" }] },
    });
    expect(JSON.stringify(out)).toContain("publisher.invalid");
  });

  /**
   * **The standalone checker is weaker than the scrubber and must not be used
   * for the postcondition.** It cannot know which ids were style nodes, so it
   * would report clean on a payload the scrubber would have rewritten. A
   * checker weaker than the thing it checks is worse than none.
   */
  it("is why the postcondition uses the scrubber's own memory", () => {
    const s = scrubber();
    s.scrub({ node: { type: 3, id: 55, isStyle: true, textContent: ".a{}" } });
    const dirty = { data: { texts: [{ id: 55, value: "url(https://publisher.invalid/y.png)" }] } };
    expect(s.surviving(dirty), "the scrubber's checker sees it").not.toEqual([]);
    expect(surviving(dirty, OURS), "the standalone one cannot").toEqual([]);
  });
});

describe("running it twice", () => {
  it("does not rewrite its own output", () => {
    const s = scrubber();
    const once = s.scrub({ node: { id: 1, attributes: { src: "https://publisher.invalid/a.png" } } });
    const twice = s.scrub(once);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });
});

/**
 * **The headline test: is the pass genuinely non-enumerating?**
 *
 * The manager's framing, and it is the right one. Each of these navigates or
 * redirects a page with **no click on an anchor and no script running**, so the
 * parent's click interception has nothing to intercept and the scrub is the only
 * thing standing between the reader and the publisher:
 *
 * - `<meta http-equiv="refresh">` — no script, no user action.
 * - `<form action>` — a submit is a navigation and is not an anchor click.
 * - `<base href>` — navigates nothing, and is worse for it: it changes how
 *   **every relative URL in the document resolves**, quietly pointing the lot
 *   back at the publisher after the absolute ones have been rewritten. A scrub
 *   that rewrote every absolute URL and left a `<base>` standing would have been
 *   defeated without one URL surviving it.
 * - and an ordinary anchor, for contrast.
 *
 * **No code anywhere names `content`, `action`, `href` or `src`.** If this test
 * passes because the pass rewrites every attribute value, the property holds for
 * the next mechanism nobody has thought of. If it only passed because somebody
 * added four names to a list, we would have reproduced in our own code the
 * defect we wrote three commits about.
 */
describe("every way a page redirects itself, and none of them named in code", () => {
  const PUBLISHER = "https://publisher.invalid";

  it("leaves nothing publisher-shaped, from any of the four", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 2,
      node: {
        type: 2,
        tagName: "html",
        id: 1,
        attributes: {},
        childNodes: [
          {
            type: 2,
            tagName: "head",
            id: 2,
            attributes: {},
            childNodes: [
              // Redirects with no script and no user action at all.
              {
                type: 2,
                tagName: "meta",
                id: 3,
                attributes: { "http-equiv": "refresh", content: `0;url=${PUBLISHER}/next` },
                childNodes: [],
              },
              // Re-points every relative URL in the document.
              {
                type: 2,
                tagName: "base",
                id: 4,
                attributes: { href: `${PUBLISHER}/section/` },
                childNodes: [],
              },
            ],
          },
          {
            type: 2,
            tagName: "body",
            id: 5,
            attributes: {},
            childNodes: [
              // A submit is a navigation and is not an anchor click.
              {
                type: 2,
                tagName: "form",
                id: 6,
                attributes: { action: `${PUBLISHER}/search`, method: "get" },
                childNodes: [],
              },
              {
                type: 2,
                tagName: "a",
                id: 7,
                attributes: { href: `${PUBLISHER}/article` },
                childNodes: [],
              },
            ],
          },
        ],
      },
    });

    expect(s.surviving(out), "the postcondition").toEqual([]);
    expect(JSON.stringify(out)).not.toContain("publisher.invalid");
  });

  /**
   * And the property stated directly rather than inferred from the four above:
   * an attribute invented for this test, on an element invented for this test.
   */
  it("holds for a mechanism that does not exist", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        type: 2,
        tagName: "future-element",
        id: 9,
        attributes: { "redirect-to": `${PUBLISHER}/whatever`, ping: `${PUBLISHER}/beacon` },
        childNodes: [],
      },
    });
    expect(s.surviving(out)).toEqual([]);
  });
});

/**
 * A `<base>` is a URL doing something other than being fetched, and it is the
 * case that falsifies the design's own claim about relative references.
 *
 * The manager found it by testing what the pass *does* rather than what it
 * promises: `<base href="https://publisher/">` was rewritten to an asset path,
 * nothing leaked, and every relative URL in the document then resolved against
 * `/reading/item/N` — not the picture and not anything.
 */
describe("a base tag, which leaks nothing and breaks everything", () => {
  it("points relative resolution at our root rather than at an asset", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        type: 2,
        tagName: "base",
        id: 3,
        attributes: { href: "https://publisher.invalid/section/" },
        childNodes: [],
      },
    }) as { node: { attributes: Record<string, string> } };

    expect(out.node.attributes["href"], "ours, and predictable").toBe("/");
    expect(s.surviving(out)).toEqual([]);
  });

  /**
   * The case the design's "safe by construction" line silently assumed away:
   * a relative reference **with a base tag present.** It must land on us — and
   * on a path that does not depend on the viewer page's own URL.
   */
  it("leaves a relative reference resolving against us, base tag or not", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        type: 2,
        tagName: "html",
        id: 1,
        attributes: {},
        childNodes: [
          { type: 2, tagName: "base", id: 2, attributes: { href: "https://publisher.invalid/x/" }, childNodes: [] },
          { type: 2, tagName: "img", id: 3, attributes: { src: "pic.png" }, childNodes: [] },
        ],
      },
    }) as unknown as { node: { childNodes: Array<{ attributes: Record<string, string> }> } };

    expect(out.node.childNodes[0]!.attributes["href"]).toBe("/");
    // Still relative, deliberately: telling a URL from a word needs a list.
    expect(out.node.childNodes[1]!.attributes["src"]).toBe("pic.png");
    // So it resolves to `/pic.png` — ours, a 404, and never the publisher.
    expect(s.surviving(out)).toEqual([]);
  });

  /**
   * **The element is special, not exempt — and this test could not see that
   * until it stopped asking the checker.**
   *
   * The first version asserted only `surviving(out)` and passed while the
   * branch let every other attribute through untouched. `surviving()` mirrors
   * the walker by design, so it **took the same branch and was blind in exactly
   * the place the rewriter was blind.** Both reported clean on a payload
   * carrying a publisher URL in `style`.
   *
   * A checker weaker than the code it checks is worse than none. **A checker
   * that shares the code's blind spot is worse still, because it agrees.** So
   * the assertion here is on the artefact — the serialized bytes, which no
   * walker can decline to visit — and the checker is kept alongside it rather
   * than instead of it.
   */
  it("does not become a hole for everything else on the element", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        tagName: "base",
        id: 4,
        attributes: {
          href: "https://publisher.invalid/",
          // A fetch, on a base tag, that is not the href.
          style: "background:url(https://publisher.invalid/bg.png)",
          "redirect-to": "https://publisher.invalid/whatever",
        },
        childNodes: [],
      },
    }) as { node: { attributes: Record<string, string> } };

    // The assertion that cannot be fooled by a walker which did not look.
    expect(JSON.stringify(out), "the bytes, not the checker").not.toContain("publisher.invalid");
    expect(out.node.attributes["href"], "still corrected").toBe("/");
    expect(out.node.attributes["style"], "and still scrubbed").toContain("/reading/item/");
    expect(s.surviving(out), "and the checker agrees, which it also did when wrong").toEqual([]);
  });
});

/**
 * **What a real rrweb 2.1.4 recording did to the assumptions, 16 September.**
 *
 * Every test above was written against hand-constructed events, because rrweb
 * was not installed — the whole of `src/reading/` had been built from reading
 * its source and had never met a byte of its output. These are the cases a real
 * recording produced that the hand-built ones did not.
 */
describe("the strings a real recording puts outside attributes", () => {
  /**
   * **The first event of every recording carries the article's address.**
   *
   * `metaEvent.data.href` is not an attribute and not a text node, so a walker
   * that visited only attribute values went straight past it — and
   * `surviving()`, which mirrors that walker by design, agreed that nothing had
   * escaped. *The client never names a URL* was the requirement, and the first
   * event named one.
   */
  it("rewrites the Meta event's href, which is the page's own address", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 4,
      data: { href: "https://publisher.invalid/article", width: 1280, height: 720 },
    }) as { data: { href: string; width: number } };

    expect(JSON.stringify(out), "the bytes, not the checker").not.toContain("publisher.invalid");
    /**
     * **Our root, not an item id — the same ruling as `<base>`.**
     *
     * The replayer uses this to set the mirror's base. An item id there is the
     * `<base href>` bug exactly: every relative in the document resolves
     * against an asset path, so `pic.png` becomes `/reading/item/pic.png`,
     * which is not the picture and not anything. Containment is satisfied by
     * either answer; **this one is about correctness.**
     */
    expect(out.data.href, "the mirror's base is our root").toBe("/");
    // Not everything in the event is a URL, and the rest must survive intact.
    expect(out.data.width, "a number is not a string and must not be touched").toBe(1280);
    expect(s.surviving(out)).toEqual([]);
  });

  /**
   * **CSS that arrives by mutation rather than in the snapshot.**
   *
   * `styleSheetAddRule.rule` is a rule string on a `styleSheetRule` incremental
   * event. It is not an attribute, not `textContent`, and not a `value` on a
   * known style node — the three things the walker used to visit — so a
   * stylesheet rule inserted after load was never scrubbed. Found by
   * enumerating rrweb's shipped types while fixing the Meta leak, not by
   * meeting it.
   */
  it("rewrites a stylesheet rule added after load", () => {
    const s = scrubber();
    const out = s.scrub({
      type: 3,
      data: {
        source: 8,
        id: 12,
        adds: [{ rule: '.late{background:url("https://publisher.invalid/late.png")}', index: 0 }],
      },
    });

    expect(JSON.stringify(out), "the bytes, not the checker").not.toContain("publisher.invalid");
    expect(s.surviving(out)).toEqual([]);
  });

  /**
   * The inversion must not start rewriting the article's words. Prose is the
   * one thing the pass has always declined to touch, and widening the default
   * is only safe while that stays true.
   */
  it("still leaves prose alone, including prose that is a URL", () => {
    const s = scrubber();
    const out = s.scrub({
      node: {
        id: 9,
        type: 3,
        textContent: "As reported at https://publisher.invalid/story, the vote failed.",
      },
    }) as { node: { textContent: string } };

    expect(out.node.textContent, "an article's own words are displayed, not fetched").toBe(
      "As reported at https://publisher.invalid/story, the vote failed.",
    );
  });
});
