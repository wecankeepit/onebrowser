import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import {
  PAGE_SIGNALS_EXPRESSION,
  readEvaluatedSignals,
  type EvaluatedSignals,
} from "../src/policy/page-signals.ts";
import { classifySignals, signalsFromSnapshot } from "../src/challenge/classify.ts";
import { fixture, fixtureTitle } from "./fixtures.ts";

const SUBS = { class: "subs", login_urls: [] } as const;

/**
 * Run the real expression against a real DOM. This is the script the daemon
 * sends to Chrome, so running it anywhere but in a browser engine would prove
 * nothing.
 */
function signalsFor(name: string): EvaluatedSignals {
  const dom = new JSDOM(fixture(name), { runScripts: "outside-only" });
  const value = dom.window.eval(PAGE_SIGNALS_EXPRESSION);
  dom.window.close();
  return readEvaluatedSignals({ result: { value } });
}

describe("the page-signals expression, against the fixtures", () => {
  it("reads the title", () => {
    expect(signalsFor("cf-just-a-moment").title).toBe("Just a moment...");
    expect(signalsFor("signed-in").title).toBe("Your account");
  });

  it("finds a password field only where there is one", () => {
    expect(signalsFor("login-form").has_password_field).toBe(true);
    expect(signalsFor("login-with-captcha").has_password_field).toBe(true);
    expect(signalsFor("signed-in").has_password_field).toBe(false);
    expect(signalsFor("recaptcha").has_password_field).toBe(false);
  });

  it("finds each captcha widget", () => {
    for (const name of ["recaptcha", "hcaptcha", "turnstile"]) {
      expect(signalsFor(name).has_captcha_frame, name).toBe(true);
    }
    expect(signalsFor("signed-in").has_captcha_frame).toBe(false);
  });

  it("finds Cloudflare's markup, in the document", () => {
    expect(signalsFor("cf-chl-marker").has_cf_marker).toBe(true);
    expect(signalsFor("signed-in").has_cf_marker).toBe(false);
  });

  it("notices the unusual-traffic wording in the body", () => {
    expect(signalsFor("sorry-unusual-traffic").mentions_unusual_traffic).toBe(true);
    expect(signalsFor("signed-in").mentions_unusual_traffic).toBe(false);
  });
});

describe("classifying what the expression returned", () => {
  const classify = (name: string, over: Record<string, unknown> = {}) =>
    classifySignals(
      {
        requested_url: "https://www.example.com/account",
        final_url: "https://www.example.com/account",
        status: 200,
        ...signalsFor(name),
        ...over,
      },
      SUBS,
    );

  it("reaches the same verdict as the HTML path does", () => {
    expect(classify("cf-just-a-moment")?.kind).toBe("cf_challenge");
    expect(classify("cf-chl-marker")?.kind).toBe("cf_challenge");
    expect(classify("recaptcha")?.kind).toBe("captcha");
    expect(classify("login-form")?.kind).toBe("login");
    expect(classify("login-with-captcha")?.kind).toBe("login");
    expect(classify("signed-in")).toBeNull();
    expect(classify("forbidden", { status: 403 })?.kind).toBe("unknown");
    expect(
      classify("sorry-unusual-traffic", { final_url: "https://www.google.com/sorry/index" })?.kind,
    ).toBe("rate_limit");
  });
});

describe("a page that will not answer", () => {
  it("reports nothing rather than a wrong something", () => {
    const empty = {
      title: "",
      has_password_field: false,
      has_captcha_frame: false,
      has_cf_marker: false,
      // False when unknown: it withholds M22's guard, which is the old behaviour.
      is_whole_page: false,
      mentions_unusual_traffic: false,
    };
    expect(readEvaluatedSignals(undefined)).toEqual(empty);
    expect(readEvaluatedSignals({})).toEqual(empty);
    expect(readEvaluatedSignals({ result: { value: "nope" } })).toEqual(empty);
    expect(readEvaluatedSignals({ result: { value: { title: 7, has_cf_marker: "yes" } } })).toEqual(
      empty,
    );
  });
});

/**
 * **The two paths agree, fixture by fixture** — 29 September 2026.
 *
 * The in-page check used to count `window._cf_chl_opt` as a Cloudflare marker
 * and never computed M22's whole-page signal. fastpeoplesearch's and
 * voterrecords' homepages — ordinary pages loading Cloudflare's precursor
 * script, `cf-chl` nowhere in their markup — came back `cf_challenge` on the
 * watch path and rang the owner's phone twice, while the HTML path said
 * nothing. Now both apply the classifier's own rules, and this asserts the
 * signals and the verdict match on every fixture that can tell them apart.
 */
describe("the watch path and the HTML path agree", () => {
  const ANON = { class: "anon", login_urls: [] } as const;
  const fixtures = [
    "cf-precursor/fastpeoplesearch-home",
    "cf-precursor/voterrecords-home",
    "cf-chl-marker",
    "cf-element-on-a-page",
    "cf-just-a-moment",
    "tapesearch/auth-cf-challenge",
    "theverge/homepage-with-widget",
    "recaptcha",
    "signed-in",
  ];

  for (const name of fixtures) {
    it(`${name}: the same marker, the same page, the same verdict`, () => {
      const html = fixture(name);
      const url = "https://www.example.com/";
      const fromHtml = signalsFromSnapshot({ requested_url: url, final_url: url, title: fixtureTitle(name), html, status: 200 });
      const inPage = signalsFor(name);
      expect(inPage.has_cf_marker, "the cf marker").toBe(fromHtml.has_cf_marker);
      expect(inPage.is_whole_page, "the whole-page signal").toBe(fromHtml.is_whole_page ?? false);
      const watch = classifySignals(
        { requested_url: url, final_url: url, status: 200, ...inPage, content_replaced: false },
        ANON,
      );
      expect(watch?.kind ?? null).toBe(classifySignals(fromHtml, ANON)?.kind ?? null);
    });
  }

  it("does not call the two pages that rang the owner's phone a challenge", () => {
    for (const name of ["cf-precursor/fastpeoplesearch-home", "cf-precursor/voterrecords-home"]) {
      const url = "https://www.example.com/";
      const verdict = classifySignals(
        { requested_url: url, final_url: url, status: 200, ...signalsFor(name), content_replaced: false },
        ANON,
      );
      expect(verdict, name).toBeNull();
    }
  });

  /** The divergence itself: a global set by some script, with nothing in the document. */
  it("does not count a Cloudflare global that nothing in the document mentions", () => {
    const dom = new JSDOM("<html><head><title>A page</title></head><body><p>content</p></body></html>", {
      runScripts: "outside-only",
    });
    (dom.window as unknown as Record<string, unknown>)["_cf_chl_opt"] = { cType: "managed" };
    const value = dom.window.eval(PAGE_SIGNALS_EXPRESSION);
    expect(readEvaluatedSignals({ result: { value } }).has_cf_marker).toBe(false);
  });

  it("still counts the marker when the document carries it inline, as a real interstitial does", () => {
    expect(signalsFor("cf-chl-marker").has_cf_marker).toBe(true);
    expect(fixture("cf-chl-marker")).toMatch(/_cf_chl_opt/);
  });
});
