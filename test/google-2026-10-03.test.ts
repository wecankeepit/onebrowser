import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { SEARCH_PARSER, type SearchResult } from "../src/consumers/googlong/parse.ts";
import { expectNoVisitor } from "./people-fixtures.ts";

const DIR = "test/fixtures/google";
const QUOTED = `${DIR}/person-quoted-name-2026-10-03.html`;
const NO_MATCH = `${DIR}/person-no-match-2026-10-03.html`;

function load(file: string, q: string) {
  return new JSDOM(readFileSync(file, "utf8"), {
    url: `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    runScripts: "outside-only",
  });
}
function parse(file: string, q: string) {
  return load(file, q).window.eval(SEARCH_PARSER) as {
    sawContainer: boolean;
    candidates: number;
    results: (SearchResult & { redirect: string | null })[];
  };
}

describe("a quoted person's name, 3 October 2026", () => {
  const out = () => parse(QUOTED, '"Pikedom Gofupe"');

  it("is the usual layout: the container, ten results, each with its title and breadcrumb", () => {
    expect(out()).toMatchObject({ sawContainer: true, candidates: 10 });
    expect(out().results).toHaveLength(10);
    expect(out().results.every((r) => r.title.length > 0 && (r.displayedUrl ?? "").startsWith("https://"))).toBe(true);
    expect(out().results[0]!.displayedUrl).toContain("en.wikipedia.org");
  });

  it("publishes no destination: every row is linkless and carries the redirect a token is minted from", () => {
    expect(out().results.every((r) => r.url === null)).toBe(true);
    expect(out().results.every((r) => (r.redirect ?? "").startsWith("https://www.google.com/goto?url="))).toBe(true);
  });

  it("does not hide one in the anchor's ping either: its url is an opaque token, not an address", () => {
    const d = load(QUOTED, '"Pikedom Gofupe"').window.document;
    const pings = [...d.querySelectorAll("#rso h3")].map((h) => h.closest("a")!.getAttribute("ping") ?? "");
    expect(pings).toHaveLength(10);
    for (const ping of pings) {
      const inner = new URL(ping, "https://www.google.com/").searchParams.get("url") ?? "";
      expect(inner.length).toBeGreaterThan(0);
      expect(/^https?:\/\//.test(inner)).toBe(false);
    }
  });
});

describe("a quoted name nobody matches, 3 October 2026", () => {
  it("still has its container, and is an empty answer rather than parse_failed", () => {
    expect(parse(NO_MATCH, '"Pikedom Gofupe" "zzqqxv wptlrnbk"')).toMatchObject({ sawContainer: true, candidates: 0, results: [] });
  });
});

describe("the two fixtures", () => {
  it("carry nobody who made them, and say where the footer location was", () => {
    for (const file of [QUOTED, NO_MATCH]) {
      const html = readFileSync(file, "utf8");
      expectNoVisitor(html, "google.com");
      expect(html).toContain("00000, REDACTED, XX");
    }
  });
});
