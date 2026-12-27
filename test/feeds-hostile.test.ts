import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFeed } from "../src/feeds/parse.ts";
import { MAX_DEPTH, parseXml } from "../src/feeds/xml.ts";

/**
 * M23: what the reader does with input designed to hurt it.
 *
 * A feed is XML from a publisher, fetched over the open internet with no
 * browser in front of it. Until this file existed **the reader's behaviour on
 * hostile input was argued rather than measured** — the comment at the top of
 * `xml.ts` called it linear, and it was quadratic in nesting depth.
 *
 * Every case here is a measurement. The budgets are deliberately loose: the
 * point is to catch a return to quadratic, not to police milliseconds on a
 * machine that may be swapping.
 */

const FIXTURES = new URL("./fixtures/feeds/", import.meta.url);

function fixtureNames(): string[] {
  return readdirSync(FIXTURES).filter((name) => name.endsWith(".xml"));
}

function read(name: string): string {
  return readFileSync(new URL(name, FIXTURES), "utf8");
}

function msToParse(input: string): number {
  const started = process.hrtime.bigint();
  parseXml(input);
  return Number(process.hrtime.bigint() - started) / 1e6;
}

describe("work bounded by size, not by shape", () => {
  /**
   * **This is the case that was wrong.** `<a>` repeated and closed again:
   * before the depth cap and the backwards close-scan, 342 KB took **6.6
   * seconds**, and the cost grew with the square of the depth — so a body at
   * the poller's 4 MB cap would have held the daemon for minutes. It is 6 ms.
   *
   * The assertion is the **ratio**, not the time. Eight times the depth costing
   * far more than eight times the work is the shape of the defect, and a ratio
   * survives a machine that is swapping where a millisecond budget would not.
   */
  it("does not get quadratically slower as nesting deepens", () => {
    const at = (depth: number) => "<a>".repeat(depth) + "</a>".repeat(depth);
    msToParse(at(2_000)); // warm first, so the JIT's first pass is not the measurement
    const small = Math.max(msToParse(at(5_000)), 0.5);
    const large = msToParse(at(40_000));
    expect(
      large / small,
      `8x the depth cost ${(large / small).toFixed(1)}x the time`,
    ).toBeLessThan(40);
    expect(large, "and it is fast in absolute terms too").toBeLessThan(2_000);
  });

  it("reads a document deeper than any feed without building it", () => {
    const deep =
      "<r>" + "<a>".repeat(MAX_DEPTH * 4) + "deep" + "</a>".repeat(MAX_DEPTH * 4) + "</r>";
    const root = parseXml(deep)!;
    let depth = 0;
    for (let node = root; node.children.length > 0; node = node.children[0]!) depth++;
    expect(depth, "stops at the cap rather than following").toBeLessThan(MAX_DEPTH);
    expect(root.name, "and the document is still a document").toBe("r");
  });

  /**
   * The cap is twelve times the deepest real feed. If a publisher ever ships
   * something deeper, this says so — rather than the daemon silently dropping
   * the part of a feed it declined to follow.
   */
  it("is nowhere near the cap on any real feed", () => {
    const deepest = (node: ReturnType<typeof parseXml>): number => {
      if (node === null) return 0;
      let most = 0;
      for (const child of node.children) most = Math.max(most, deepest(child));
      return most + 1;
    };
    for (const name of fixtureNames()) {
      const depth = deepest(parseXml(read(name)));
      expect(depth, `${name} nests ${depth} deep`).toBeLessThan(MAX_DEPTH / 4);
    }
  });
});

describe("input that is not a feed at all", () => {
  const controlBytes = String.fromCharCode(0, 8, 27, 31);

  const hostile: [string, string][] = [
    ["a tag that never closes", "<r>" + "<a>".repeat(50_000)],
    ["closing tags matching nothing", "<r>" + "</z>".repeat(100_000) + "</r>"],
    ["one element, 50k attributes", "<r " + 'a="1" '.repeat(50_000) + "/>"],
    ["CDATA that is never terminated", "<r><![CDATA[" + "x".repeat(1_000_000)],
    ["a comment that is never closed", "<r><!--" + "x".repeat(1_000_000)],
    ["nothing but angle brackets", "<".repeat(200_000)],
    ["entity references, densely", "<r>" + "&amp;".repeat(200_000) + "</r>"],
    ["a name that is only whitespace", "<   ><r/>"],
    ["control bytes in the text", `<r>${controlBytes}</r>`],
    ["lone moteritofe as references", "<r>" + "&#xD800;&#xDFFF;".repeat(1_000) + "</r>"],
    ["a DOCTYPE declaring entities", '<!DOCTYPE r [<!ENTITY a "x"><!ENTITY b "&a;&a;">]><r>&b;</r>'],
  ];

  for (const [label, input] of hostile) {
    it(`survives ${label}`, () => {
      expect(msToParse(input), "and does so quickly").toBeLessThan(2_000);
      /**
       * **An exception is the failure mode here, not the safe outcome.** A
       * throw out of the parser means the poller logs an error for that feed
       * and the owner sees a row go quiet with nothing saying why.
       */
      expect(() => parseFeed(input)).not.toThrow();
      expect(parseFeed(input).items, "and nothing plausible is invented").toEqual([]);
    });
  }
});

describe("a real feed, cut at every kind of boundary", () => {
  /**
   * **Truncation is the realistic hostile input**, not a crafted document: a
   * connection drops, a CDN returns a partial body, a proxy closes early. Every
   * prefix of a real feed must parse to *fewer* items rather than to an
   * exception or to something invented.
   */
  it("parses every prefix of each capture without throwing", () => {
    for (const name of fixtureNames()) {
      const whole = read(name);
      const full = parseFeed(whole).items.length;
      for (let cut = 0; cut < whole.length; cut += 997) {
        const prefix = whole.slice(0, cut);
        let items = 0;
        expect(() => {
          items = parseFeed(prefix).items.length;
        }, `${name} cut at ${cut}`).not.toThrow();
        expect(items, `${name} cut at ${cut} yielded more than the whole`).toBeLessThanOrEqual(
          full,
        );
      }
    }
  });

  /**
   * A prefix that stops mid-item must not produce half a card — a title with no
   * link is a card on the front page that goes nowhere when it is tapped.
   */
  it("never yields an item missing the parts a card needs", () => {
    const whole = read("wired-rss.xml");
    for (let cut = 0; cut < whole.length; cut += 313) {
      for (const item of parseFeed(whole.slice(0, cut)).items) {
        expect(item.title, `cut at ${cut}`).not.toBe("");
        expect(item.link, `cut at ${cut}`).not.toBe("");
      }
    }
  });
});
