import { expect } from "vitest";

const SENTINEL = /Sentinel|Example Town|^ZZ$|^34$|^Jan 19\d\d$|^$/;

/** `city=…`, `town=…`, `state=…`, `age=…`, raw or percent-encoded once or twice. */
export function personalParams(html: string): string[] {
  const values: string[] = [];
  const pattern = /(?<![A-Za-z])(city|town|state|age)(?:=|%3D|%253D)([^&'"<>\s]*?)(?=&|%26|%2526|['"<>\s]|$)/gi;
  for (const match of html.matchAll(pattern)) values.push(decodeURIComponent(decodeURIComponent(match[2]!)));
  return values;
}

export function expectScrubbed(html: string, cardValues: string[]): void {
  const params = personalParams(html);
  expect(params.length, "no personal parameters found; has the page changed shape?").toBeGreaterThan(0);
  // Every assertion here is a boolean: a failure names the rule, never the value, which is a person.
  for (const value of params) expect(SENTINEL.test(value), "a URL parameter carries a real value").toBe(true);

  for (const match of html.matchAll(/<td>[^<]*<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>/g)) {
    if (!/^\d{1,3}$/.test(match[1]!.trim())) continue;   // not an age column, so not a teaser row
    expect(match[1]!.trim() === "34", "a teaser row's age").toBe(true);
    expect(SENTINEL.test(match[2]!.trim()), "a teaser row's place").toBe(true);
  }

  expect(cardValues.length, "no card values found; has the page changed shape?").toBeGreaterThan(0);
  for (const value of cardValues) {
    for (const part of value.split(/,\s*/)) {
      expect(SENTINEL.test(part.replace(/\.\.\.$/, "").trim()), "a card carries a real value").toBe(true);
    }
  }
}

/**
 * **A capture made through the owner's connection carries the owner.**
 *
 * The people scrub above removes the people a page is about and never looked at
 * who was reading it. On familytreenow, truepeoplesearch and fastpeoplesearch
 * the ad script writes its visitor into the page as `window._ezaq`: 76 fields,
 * among them the visitor's IPv6 address, city, state, postal code, metro code,
 * device make, model and OS, and five identifiers (`universal_user_id`,
 * `visit_uuid`, `page_view_id`, `last_pageview_id`, `serverid`), some repeated
 * outside the blob. fastpeoplesearch's own script adds the visitor's IPv4
 * address as `Global.ip`. Four committed fixtures carried all of it.
 *
 * Checked by shape, like the people: any network address outside the
 * documentation ranges, any `_ezaq` object other than the placeholder, and any
 * visitor-named key holding a value. The owner's actual values are checked
 * separately, against a file outside the repository, by test/fixture-guard.test.ts;
 * this check is the one that still works on a host nobody has written a marker for.
 */
const IPV6 =
  /(?<![0-9A-Za-z:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6}|(?:[0-9a-f]{1,4}:){1,7}:|::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})(?![0-9A-Za-z:])/gi;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const DOCUMENTATION_V4 = /^(?:192\.0\.2|198\.51\.100|203\.0\.113|127|0)\./;
/**
 * Keys a page writes its visitor under, by name. **Shared with the fixture
 * guard** (test/fixture-guard.test.ts), which applies it to every fixture: one
 * list, grown by each host that turns out to write its reader somewhere new.
 * `yandexuid` and `region` are Yandex's (29 September 2026: its IP-geolocation
 * guess, a neighbouring city). Not preceded by `-`, `.` or a word character, so
 * CSS's `app-region:` and a member read like `o.region` are not keys.
 */
export const VISITOR_KEYS =
  /(?<![-\w.])["']?(ipv6|ipv4|ip|client_?ip|ip_?address|postal_code|postalCode|metro_code|universal_user_id|visit_uuid|latitude|longitude|yandexuid|region)\b["']?\s*:\s*["']?([^"',}\s]*)/gi;

/** Resource attributes: what the browser fetched, which is where a sync pixel carries its id. */
const RESOURCE = /\b(?:src|srcset|data-src|poster)=(["'])(.*?)\1/gis;
/** Parameters that describe the visitor's browser, screen or ad identity, by name. */
export const VISITOR_PARAMS =
  /(?:[?&;]|&amp;|%26|%3F)(uaa|uab|uafvl|uam|uamb|uap|uapv|uaw|u_w|u_h|sw|sh|auid|uid|gclid|dclid|_fbp|_gid|lr|uule|puid|ssp_user_id|exchange_uid|hme)(?:=|%3D)([^&;"'<>\s%]+)/g;

function siteOf(host: string): string {
  return host.toLowerCase().split(".").slice(-2).join(".");
}

/**
 * `pageSite` is the page's own registrable domain: a query on a resource from
 * anywhere else is refused, because third-party pixels carry the visitor's ad
 * identity in their queries under names nobody can list in advance (Sonobi's is
 * a plain `id=`).
 */
export function expectNoVisitor(html: string, pageSite?: string): void {
  for (const match of html.matchAll(IPV6)) {
    expect(match[0].toLowerCase().startsWith("2001:db8"), "an IPv6 address outside 2001:db8::/32").toBe(true);
  }
  for (const match of html.matchAll(IPV4)) {
    expect(DOCUMENTATION_V4.test(match[0]), "an IPv4 address outside the documentation ranges").toBe(true);
  }
  for (const match of html.matchAll(/_ezaq\s*=\s*(?:Object\.assign\(\s*)?(\{[^}]*\})/g)) {
    expect(match[1] === '{"redacted":"visitor"}', "the ad script's visitor blob").toBe(true);
  }
  for (const match of html.matchAll(VISITOR_KEYS)) {
    const value = match[2]!;
    // Code that reads the field (`_ezaq.ip`, `e.ip=`) is not a value; a literal is.
    if (value === "" || /^(?:REDACTED|2001:db8|192\.0\.2\.)/.test(value) || !/[0-9a-f]/i.test(value)) continue;
    expect(`${match[1]} holds a value`, "a visitor-named field").toBe(`${match[1]} is redacted`);
  }
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    // Compared as a boolean so a failure cannot print the body, which is where the visitor was.
    expect(match[1]!.trim() === "", "an inline script with a body").toBe(true);
  }
  for (const match of html.matchAll(VISITOR_PARAMS)) {
    expect(match[2] === "REDACTED", `the ${match[1]} parameter holds a value`).toBe(true);
  }
  if (pageSite !== undefined) {
    const fetched = [
      ...[...html.matchAll(RESOURCE)].map((m) => m[2]!),
      // <link href> is fetched too; <a href> is a link, and content.
      ...[...html.matchAll(/<link\b[^>]*?\bhref=(["'])(.*?)\1/gis)].map((m) => m[2]!),
    ];
    for (const raw of fetched) {
      const url = raw.replace(/&amp;/g, "&");
      let host = "";
      try {
        const parsed = new URL(url, `https://${pageSite}/`);
        // data:, about:, blob: — nothing was fetched from anyone.
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
        host = parsed.hostname;
      } catch {
        continue;
      }
      if (siteOf(host) === pageSite) continue;
      expect(url.includes("?"), `a query on a third-party resource from ${siteOf(host)}`).toBe(false);
      // The path too: d.turn.com carries a visitor id inside an encoded URL in its path.
      const segments = new URL(url, `https://${pageSite}/`).pathname.split("/").slice(1);
      const plain = segments.every((segment) => segment === "" || /^[A-Za-z][A-Za-z0-9._-]{0,14}$/.test(segment));
      expect(plain, `a token-shaped path on a third-party resource from ${siteOf(host)}`).toBe(true);
    }
  }
}


/** A field value that is code reading the field (`o.region`, `l.yandexuid`), not a value. */
const CODE = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/;
/** Screen parameters are numbers; `sh=` in a share link is somebody's token, not a screen. */
const SCREEN = /^(?:sw|sh|u_w|u_h|uaw)$/;

/**
 * The visitor fields in a page, **by name only** — for the fixture guard, which
 * must never print what it found. The same acceptances as `expectNoVisitor`: a
 * field is fine when it is empty, `REDACTED`, zeros, a documentation address,
 * or holds no digit or hex letter. Unlike `expectNoVisitor` it does not demand
 * empty inline scripts or query-free third-party resources: those rules fit a
 * people-search page and would fail every search-engine fixture, whose markup is
 * the thing its parser is tested against.
 */
export function visitorFields(html: string): string[] {
  const found = new Set<string>();
  const redacted = (v: string) => v === "" || v === "REDACTED" || /^0+$/.test(v);
  for (const match of html.matchAll(VISITOR_KEYS)) {
    const value = match[2]!;
    if (redacted(value) || CODE.test(value) || /^(?:2001:db8|192\.0\.2\.)/.test(value) || !/[0-9a-f]/i.test(value)) continue;
    found.add(`key ${match[1]}`);
  }
  for (const match of html.matchAll(VISITOR_PARAMS)) {
    // Ad servers separate parameters with `;`, which the shared pattern does not
    // stop at: `;sw=2560;sh=1440;…` captures `2560;sh=1440;…`. The value is the
    // part before the first `;` — without this a real screen size read as "not
    // a number" and passed (29 September 2026, BlockShopper's ad URL).
    const value = match[2]!.split(";")[0]!;
    if (redacted(value)) continue;
    if (SCREEN.test(match[1]!) && !/^\d+$/.test(value)) continue;
    found.add(`param ${match[1]}`);
  }
  for (const match of html.matchAll(/\bdata-disp=(["'])(.*?)\1/g)) {
    if (match[2] !== "REDACTED") found.add("attribute data-disp");
  }
  for (const match of html.matchAll(/_ezaq\s*=\s*(?:Object\.assign\(\s*)?(\{[^}]*\})/g)) {
    if (match[1] !== '{"redacted":"visitor"}') found.add("the _ezaq visitor blob");
  }
  return [...found].sort();
}
