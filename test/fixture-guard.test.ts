/**
 * No fixture carries the owner.
 *
 * On 29 September 2026 four people-search fixtures were found holding the
 * owner's IPv6 address, postal code and city — written into the page by the
 * site's ad script, which records its *visitor* — and five Google fixtures
 * held the footer location Google derives from the same address. Every one had
 * been scrubbed, carefully, for the people on the page. None had been checked
 * for whoever made the capture, and a capture made through the owner's
 * connection carries the owner.
 *
 * **The values are never in this repository.** They live one per line in
 * `~/.config/onebrowser/fixture-guard.txt` (mode 0600), written by hand, and
 * this test only compares. A failure names the file and the *kind* of marker,
 * never the marker: a guard that printed what it found would publish it into a
 * CI log, a terminal scrollback, or a message relaying the failure.
 *
 * **Without that file this test does not pass — it says it did not run.** A
 * clone elsewhere has no markers and has checked nothing; a green tick there
 * would be a claim about fixtures nobody looked at.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { visitorFields } from "./people-fixtures.ts";

const MARKER_FILE = join(homedir(), ".config", "onebrowser", "fixture-guard.txt");
const FIXTURES = "test/fixtures";

type Kind = "network address" | "postal code" | "place name";

/**
 * A marker's kind, from its shape rather than its line in the file, so the
 * allowances below survive the file being reordered or extended.
 */
function kindOf(marker: string): Kind {
  if (marker.includes(":")) return "network address";
  if (/^\d{5}(-\d{4})?$/.test(marker)) return "postal code";
  return "place name";
}

interface Allowance {
  file: string;
  kind: Kind;
  reason: string;
}

/**
 * Where a marker is public content rather than the visitor, reviewed one file
 * at a time. Only a place name can be allowed — a place is also a subject, and
 * the owner reads the local news. An address or a postal code in a fixture
 * is never content.
 */
const ALLOWED: readonly Allowance[] = [
  {
    file: "test/fixtures/feeds/baltimorebanner-public.xml",
    kind: "place name",
    reason: "a city newspaper's public feed: the place is the paper's name and its articles' subject",
  },
  {
    file: "test/fixtures/tapesearch/episode.html",
    kind: "place name",
    reason: "a podcast transcript that names a congregation in the place",
  },
  // Ruled 29 September 2026: SDAT's pages carry the place in the portal's own
  // list of the state's 24 jurisdictions and in the agency's office address in
  // every footer, and City Hall's record is the public single-match capture.
  ...["home", "address-form", "result-list", "result-detail", "result-none"].map((page) => ({
    file: `test/fixtures/sdat/${page}.html`,
    kind: "place name" as const,
    reason: "SDAT's own jurisdiction list and office address; City Hall's public record",
  })),
];

interface Finding {
  file: string;
  kind: Kind;
}

/**
 * Which files carry which kinds of marker, less what is allowed — and which
 * allowances are no longer needed, because an allowance nobody needs is an
 * exemption waiting for the next leak into that file.
 */
export function privateMarkersIn(
  files: ReadonlyMap<string, string>,
  markers: readonly string[],
  allowed: readonly Allowance[],
): { leaks: Finding[]; stale: Allowance[] } {
  const found: Finding[] = [];
  for (const [file, text] of files) {
    const kinds = new Set<Kind>();
    for (const marker of markers) if (text.includes(marker)) kinds.add(kindOf(marker));
    for (const kind of kinds) found.push({ file, kind });
  }
  const isAllowed = (f: Finding) => allowed.some((a) => a.file === f.file && a.kind === f.kind);
  return {
    leaks: found.filter((f) => !isAllowed(f)),
    stale: allowed.filter((a) => !found.some((f) => f.file === a.file && f.kind === a.kind)),
  };
}

function readMarkers(): string[] | null {
  if (!existsSync(MARKER_FILE)) return null;
  return readFileSync(MARKER_FILE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Every file under the fixtures directory, tracked or not: a leak is a leak before it is staged. */
function fixtureFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })) {
    const path = join(FIXTURES, entry);
    if (!statSync(path).isFile()) continue;
    files.set(relative(".", path), readFileSync(path, "latin1"));
  }
  return files;
}

const markers = readMarkers();

describe("the fixtures, checked for the owner", () => {
  if (markers === null) {
    it.skip(`NOT CHECKED: no marker file at ${MARKER_FILE}, so nothing here has been compared`, () => {});
    return;
  }

  it("carry none of the owner's markers outside the reviewed allowances", () => {
    expect(markers.length, "the marker file is empty, which checks nothing").toBeGreaterThan(0);
    // latin1 on both sides, so a marker is compared as the same bytes the
    // file holds whatever the file's encoding.
    const { leaks, stale } = privateMarkersIn(
      fixtureFiles(),
      markers.map((m) => Buffer.from(m, "utf8").toString("latin1")),
      ALLOWED,
    );
    expect(
      leaks.map((l) => `${l.file}: a ${l.kind} of the owner's`),
      "scrub the visitor from these; the values are in the marker file and must not be copied anywhere",
    ).toEqual([]);
    expect(
      stale.map((a) => `${a.file} (${a.kind})`),
      "allowed but no longer needed: remove the allowance",
    ).toEqual([]);
  });
});

/**
 * **The limit of the value check, found the day it was written.** Yandex wrote
 * its IP-geolocation guess of the visitor into the page — a neighbouring city,
 * which no marker file names — and the value check passed it. A value guard
 * catches what somebody thought of; a field guard catches what a page does. So
 * every fixture is also read for the fields pages write their visitor into, by
 * name, from the list worker two's people check keeps (`VISITOR_KEYS`,
 * `VISITOR_PARAMS` in people-fixtures.ts). Reported by field name, never value.
 * Needs no marker file, so it runs on every clone.
 */
describe("the fixtures, checked for visitor fields", () => {
  it("carry no visitor field holding a value", () => {
    const found = [...fixtureFiles()].flatMap(([file, text]) => visitorFields(text).map((field) => `${file}: ${field}`));
    expect(found, "scrub the field to REDACTED or zeros; the list is VISITOR_KEYS / VISITOR_PARAMS in test/people-fixtures.ts").toEqual([]);
  });
});

describe("the guard itself", () => {
  const SECRET = ["zz9f:0:0:1", "99999", "Placeholderville"];

  it("finds each kind, and names the kind rather than the value", () => {
    const files = new Map([
      ["a.html", `<script>var v={"ipv6":"zz9f:0:0:1:2:3:4:5"}</script>`],
      ["b.html", "<span>99999, Placeholderville, XX</span>"],
      ["c.html", "nothing here"],
    ]);
    const { leaks } = privateMarkersIn(files, SECRET, []);
    expect(leaks).toEqual([
      { file: "a.html", kind: "network address" },
      { file: "b.html", kind: "postal code" },
      { file: "b.html", kind: "place name" },
    ]);
    expect(JSON.stringify(leaks)).not.toMatch(/zz9f|99999|Placeholderville/);
  });

  it("allows a place name only in a file reviewed for it, and never a postal code there", () => {
    const files = new Map([["news.xml", "Placeholderville council meets; 99999"]]);
    const allowed: Allowance[] = [{ file: "news.xml", kind: "place name", reason: "test" }];
    expect(privateMarkersIn(files, SECRET, allowed).leaks).toEqual([{ file: "news.xml", kind: "postal code" }]);
  });

  it("reads the fields a page writes its visitor into, and names them without their values", () => {
    const yandexLike =
      '{"geolocation":{"region":"Placeholderville"},"yandexuid":"3123456789"}<a href="/x?text=a&amp;lr=12345">';
    const found = visitorFields(yandexLike);
    expect(found).toEqual(["key region", "key yandexuid", "param lr"]);
    expect(found.join(" ")).not.toMatch(/Placeholderville|3123456789|12345/);
  });

  it("reads a screen size in an ad server's semicolon-separated address", () => {
    expect(visitorFields('<script src="https://ads.example.org/adserve/;ID=1;sw=2560;sh=1440;spr=1"></script>')).toEqual([
      "param sh",
      "param sw",
    ]);
    expect(visitorFields('<script src="https://ads.example.org/adserve/;sw=REDACTED;sh=REDACTED;spr=1"></script>')).toEqual([]);
  });

  /**
   * The exact form BlockShopper's Facebook pixel carries a hashed email in —
   * `&amp;hme=` inside a `<script src>` — so a doubt about whether the guard
   * reads it is settled by a test, not by a grep. A grep for 64 hex digits also
   * matches the 64 zeros a redaction leaves (29 September 2026, a false alarm
   * about two fixtures that were already redacted).
   */
  it("reads a hashed email in a pixel address, and passes the zeros a redaction leaves", () => {
    const pixel = (hme: string) =>
      '<script src="https://connect.facebook.net/signals/config/000000000000000?v=2.9.410&amp;r=stable' +
      `&amp;domain=blockshopper.com&amp;hme=${hme}&amp;ex_m=117%2C239"></script>`;
    expect(visitorFields(pixel("9f".repeat(32)))).toEqual(["param hme"]);
    expect(visitorFields(pixel("0".repeat(64)))).toEqual([]);
    expect(visitorFields(pixel("REDACTED"))).toEqual([]);
  });

  it("does not mistake CSS, code that reads a field, or a share token for a visitor field", () => {
    const innocent =
      '.x{-webkit-app-region: none} var a={"-region":o.region,"-yandexuid":l.yandexuid,yandexuid:""};' +
      '<a href="https://example.org/story/?sh=DAOOtAGLQA">';
    expect(visitorFields(innocent)).toEqual([]);
  });

  it("reports an allowance the file no longer needs", () => {
    const allowed: Allowance[] = [{ file: "news.xml", kind: "place name", reason: "test" }];
    expect(privateMarkersIn(new Map([["news.xml", "clean"]]), SECRET, allowed).stale).toEqual(allowed);
  });
});
