/**
 * A frame nobody can see is not a bot check — ruled 29 September 2026.
 *
 * familytreenow's zero-results page came back `captcha` because the ad stack
 * had injected a 0×0 `display: none` `recaptcha/api2/aframe` into that load and
 * not into the results page two minutes earlier. M22's whole-page guard could
 * not help — the site has no `<nav>` or landmark — and the fetch path acts on
 * the verdict before a recipe's own `wall()`, so an empty people search would
 * have recorded an interstitial and fed the breaker, intermittently.
 *
 * The signal has two producers, and both are tested here: the HTML rule in
 * `classify.ts`, which the engine fetch path and keep-alives use, and the
 * in-page expression in `page-signals.ts`, which the navigation watch runs on
 * every page. Fixing one would have left the watch raising the same row on the
 * same page — the seam this file's last block spans.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { classify, hasCaptchaFrame, isHiddenFrameTag } from "../src/challenge/classify.ts";
import { PAGE_SIGNALS_EXPRESSION, readEvaluatedSignals } from "../src/policy/page-signals.ts";
import { fixture } from "./fixtures.ts";

const ANON = { class: "anon", login_urls: [] } as const;
const URL_ = "https://www.familytreenow.com/search/genealogy/results";

function snapshot(html: string) {
  return { requested_url: URL_, final_url: URL_, title: "Search Results", html, status: 200 };
}

const RECAPTCHA = "https://www.google.com/recaptcha/api2/anchor?k=abc";

describe("which frame tags are hidden", () => {
  it.each([
    ['<iframe src="x" width="0" height="0">', "zero width and height"],
    ['<iframe src="x" width="0">', "zero width alone"],
    ["<iframe src=x height=0>", "unquoted zero height"],
    ['<iframe src="x" width="0px">', "zero with a unit"],
    ['<iframe src="x" style="display: none;">', "display none"],
    ['<iframe src="x" style="visibility:hidden">', "visibility hidden"],
    ['<iframe src="x" style="border:0; width: 0px; height: 60px">', "zero width in the style"],
    ['<iframe src="x" hidden>', "the hidden attribute"],
  ])("%s is hidden (%s)", (tag) => {
    expect(isHiddenFrameTag(tag)).toBe(true);
  });

  it.each([
    ['<iframe src="x" width="304" height="78">', "a checkbox's size"],
    ['<iframe src="x" width="100">', "a width that merely ends in zero"],
    ['<iframe src="x">', "no size declared"],
    ['<iframe src="x" style="width: 300px; height: 65px; border: none">', "a sized style"],
    ['<iframe src="x" style="line-height: 0; max-width: 0">', "properties that only end in width or height"],
    ['<iframe src="x" style="width: 0.5em">', "a fractional width"],
    ['<iframe src="x" title="hidden gem">', "the word in an attribute value"],
  ])("%s is shown (%s)", (tag) => {
    expect(isHiddenFrameTag(tag)).toBe(false);
  });
});

describe("the HTML rule", () => {
  it("does not call familytreenow's zero page a challenge any more", () => {
    const html = readFileSync("test/fixtures/familytreenow/results-none.html", "utf8");
    expect(hasCaptchaFrame(html)).toBe(false);
    expect(classify(snapshot(html), ANON)).toBeNull();
  });

  it("still calls a shown widget on a page that is not a whole page a captcha", () => {
    const html = `<html><body><iframe src="${RECAPTCHA}" width="304" height="78"></iframe></body></html>`;
    expect(classify(snapshot(html), ANON)).toMatchObject({ kind: "captcha" });
  });

  /** One hidden frame must not excuse a shown one beside it. */
  it("counts a shown widget even when a hidden one comes first", () => {
    const html =
      `<iframe src="https://www.google.com/recaptcha/api2/aframe" width="0" height="0"></iframe>` +
      `<iframe src="${RECAPTCHA}" width="304" height="78"></iframe>`;
    expect(hasCaptchaFrame(html)).toBe(true);
  });

  it("does not let a hidden frame hide a self-hosted check, which is not a frame", () => {
    const html = `<iframe src="${RECAPTCHA}" style="display:none"></iframe><altcha-widget></altcha-widget>`;
    expect(hasCaptchaFrame(html)).toBe(true);
  });
});

/**
 * In the daemon this expression runs in Chrome, which has layout; jsdom has
 * none and no `checkVisibility`. So the tag-and-style branch runs as-is below,
 * and the layout branch is exercised by stubbing the two calls Chrome answers.
 */
function evaluate(html: string, layout?: { visible: boolean; width: number; height: number }) {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  if (layout) {
    const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
    proto["checkVisibility"] = () => layout.visible;
    proto["getBoundingClientRect"] = () => ({ width: layout.width, height: layout.height });
  }
  const value = dom.window.eval(PAGE_SIGNALS_EXPRESSION);
  dom.window.close();
  return readEvaluatedSignals({ result: { value } });
}

describe("the in-page signal", () => {
  it("does not see familytreenow's hidden aframe as a captcha", () => {
    const html = readFileSync("test/fixtures/familytreenow/results-none.html", "utf8");
    expect(evaluate(html).has_captcha_frame).toBe(false);
  });

  it("still finds each shown widget", () => {
    for (const name of ["recaptcha", "hcaptcha", "turnstile"]) {
      expect(evaluate(fixture(name)).has_captcha_frame, name).toBe(true);
    }
  });

  it("asks Chrome's layout, so a frame hidden by an ancestor is not a check", () => {
    const html = `<div style="display:none"><iframe src="${RECAPTCHA}"></iframe></div>`;
    expect(evaluate(html, { visible: false, width: 304, height: 78 }).has_captcha_frame).toBe(false);
  });

  it("and a frame laid out at zero area is not one either", () => {
    const html = `<iframe src="${RECAPTCHA}"></iframe>`;
    expect(evaluate(html, { visible: true, width: 0, height: 0 }).has_captcha_frame).toBe(false);
  });

  it("while a frame Chrome shows at a real size is", () => {
    const html = `<iframe src="${RECAPTCHA}"></iframe>`;
    expect(evaluate(html, { visible: true, width: 304, height: 78 }).has_captcha_frame).toBe(true);
  });
});

describe("the two producers agree", () => {
  it.each([
    ["familytreenow/results-none", "the ad-injected aframe"],
    ["familytreenow/results-public-figure", "no frame at all"],
    ["theverge/homepage-with-widget", "M22's invisible reCAPTCHA"],
    ["recaptcha", "a shown checkbox"],
    ["hcaptcha", "a shown hCaptcha"],
    ["turnstile", "a shown Turnstile"],
    ["signed-in", "an ordinary page"],
  ])("%s (%s)", (name) => {
    const html = fixture(name);
    expect(evaluate(html).has_captcha_frame).toBe(hasCaptchaFrame(html));
  });
});
