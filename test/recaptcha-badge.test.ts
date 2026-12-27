/**
 * reCAPTCHA's invisible badge is not a check — ruled 30 October 2026.
 *
 * Condé Nast's select-account page, met on wired's front-page read at 09:11Z, carries one button ("Continue with same
 * account") and the invisible reCAPTCHA's badge in its corner. Both producers called it a CAPTCHA: the fetch path
 * ("reCAPTCHA") and the watch ("unrecognised widget"). The badge's markup is the captured Strava page's
 * (test/fixtures/strava/athlete-in-place-wall.html), since the challenge kept only its address and title; the
 * select-account page below is constructed from the manager's look at it in the live view.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { classify, hasCaptchaFrame, isRecaptchaBadgeTag } from "../src/challenge/classify.ts";
import { PAGE_SIGNALS_EXPRESSION, readEvaluatedSignals } from "../src/policy/page-signals.ts";

const STRAVA = readFileSync("test/fixtures/strava/athlete-in-place-wall.html", "utf8");
const BADGE_SRC = "https://www.google.com/recaptcha/enterprise/anchor?ar=1&amp;k=key&amp;co=co&amp;hl=en&amp;v=v&amp;pokeb=light&amp;size=invisible&amp;badge=vofalusisev&amp;anchor-ms=20000&amp;pozotel-ms=30000&amp;cb=cb";
const BADGE = `<div class="grecaptcha-badge" data-style="vofalusisev" style="width: 256px; height: 60px; display: block; position: fixed; bottom: 14px; right: -186px;"><div class="grecaptcha-logo"><iframe title="reCAPTCHA" width="256" height="60" role="presentation" frameborder="0" scrolling="no" src="${BADGE_SRC}"></iframe></div></div>`;
const PUZZLE = `<div style="visibility: visible; position: absolute; width: 400px; height: 580px;"><iframe title="recaptcha challenge expires in two minutes" width="400" height="580" src="https://www.google.com/recaptcha/enterprise/bframe?hl=en&amp;v=v&amp;k=key"></iframe></div>`;
const CHECKBOX = `<iframe title="reCAPTCHA" width="304" height="78" src="https://www.google.com/recaptcha/api2/anchor?ar=1&amp;k=key&amp;size=normal"></iframe>`;

const SELECT_ACCOUNT_URL = "https://id.condenast.com/interaction/abc/select-account?xid=x&prompt=select_account%20consent";
const selectAccount = (extra = "") =>
  `<!doctype html><html><head><title>Select an account</title></head><body><main><h1>Select an account</h1>` +
  `<p>You're already signed in to WIRED. Would you like to continue with the same account?</p>` +
  `<form method="post" action="/interaction/abc/select-account"><button type="submit">Continue with same account</button></form></main>${BADGE}${extra}</body></html>`;
const WIRED = { class: "subs", login_urls: ["https://www.wired.com/account/sign-in*", "https://id.condenast.com/*"] } as const;
const snapshot = (html: string) => ({ requested_url: "https://www.wired.com/", final_url: SELECT_ACCOUNT_URL, title: "Select an account", html, status: 200 });

function evaluate(html: string) {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  const value = dom.window.eval(PAGE_SIGNALS_EXPRESSION);
  dom.window.close();
  return readEvaluatedSignals({ result: { value } });
}

describe("the badge's frame", () => {
  it("is the captured Strava page's only reCAPTCHA frame, and that page no longer has a check on the HTML path", () => {
    const frames = STRAVA.match(/<iframe\b[^>]*recaptcha[^>]*>/gi) ?? [];
    expect(frames).toHaveLength(1);
    expect(isRecaptchaBadgeTag(frames[0]!)).toBe(true);
    expect(hasCaptchaFrame(STRAVA)).toBe(false);
  });

  it.each([
    [`<iframe src="${BADGE_SRC}">`, true, "enterprise, size=invisible after &amp;"],
    ['<iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible">', true, "api2, size first"],
    [CHECKBOX, false, "the checkbox's anchor, size=normal"],
    ['<iframe src="https://www.google.com/recaptcha/api2/anchor?k=a&size=invisiblex">', false, "a longer word"],
    ['<iframe src="https://www.google.com/recaptcha/enterprise/bframe?size=invisible">', false, "the puzzle's frame, whatever its query says"],
  ])("%s → %s (%s)", (tag, badge) => {
    expect(isRecaptchaBadgeTag(tag)).toBe(badge);
  });

  it("leaves the puzzle and the checkbox counted, beside the badge or not", () => {
    expect(hasCaptchaFrame(`<body>${BADGE}</body>`)).toBe(false);
    expect(hasCaptchaFrame(`<body>${BADGE}${PUZZLE}</body>`)).toBe(true);
    expect(hasCaptchaFrame(`<body>${CHECKBOX}</body>`)).toBe(true);
  });
});

describe("Condé Nast's select-account page", () => {
  it("is wired's login on the HTML path (its login_urls), not a CAPTCHA; with a puzzle shown it is still a CAPTCHA", () => {
    expect(classify(snapshot(selectAccount()), WIRED)).toEqual({ kind: "login", reason: "the final URL matches one of the profile's login_urls" });
    expect(classify(snapshot(selectAccount(PUZZLE)), WIRED)).toMatchObject({ kind: "captcha" });
  });

  it("has no check on the in-page path either, which reads the same pattern; the puzzle and the checkbox still count", () => {
    expect(evaluate(selectAccount()).has_captcha_frame).toBe(false);
    expect(evaluate(selectAccount(PUZZLE)).has_captcha_frame).toBe(true);
    expect(evaluate(`<body>${CHECKBOX}</body>`).has_captcha_frame).toBe(true);
  });
});
