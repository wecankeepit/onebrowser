/**
 * What counts as a challenge frame on a sign-in page (6 December 2026), and the two sites added by the plan's rulings of
 * that day. The frame shapes are the ones captured, signed out, on the Atlantic's /login/ page (an invisible reCAPTCHA v3
 * anchor) and the Washington Post's /subscribe/signin/ (no challenge frame at all).
 */
import { describe, expect, it } from "vitest";
import { challengeHosts, THEATLANTIC, WASHINGTONPOST } from "../src/recipes/password-form.ts";
import { recipeFor } from "../src/recipes/index.ts";

const ANCHOR_INVISIBLE = "https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&co=x&hl=en&v=v&size=invisible&cb=1";
const ANCHOR_CHECKBOX = "https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&co=x&hl=en&v=v&size=normal&cb=1";
const PANE = "https://www.google.com/recaptcha/api2/bframe?hl=en&v=v&k=key";

describe("challenge frames", () => {
  it("hands over on any Google frame, Turnstile and hCaptcha by default", () => {
    expect(challengeHosts([{ url: ANCHOR_INVISIBLE, shown: true }])).toEqual(["www.google.com"]);
    expect(challengeHosts([{ url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile", shown: true }])).toEqual(["challenges.cloudflare.com"]);
    expect(challengeHosts([{ url: "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html", shown: true }])).toEqual(["newassets.hcaptcha.com"]);
  });

  it("lets only the invisible badge's anchor be when the site's recipe says so", () => {
    expect(challengeHosts([{ url: ANCHOR_INVISIBLE, shown: true }], true)).toEqual([]);
    expect(challengeHosts([{ url: PANE, shown: false }], true)).toEqual([]);
    expect(challengeHosts([{ url: ANCHOR_CHECKBOX, shown: true }], true)).toEqual(["www.google.com"]);
    expect(challengeHosts([{ url: PANE, shown: true }], true)).toEqual(["www.google.com"]);
    expect(challengeHosts([{ url: ANCHOR_INVISIBLE, shown: true }, { url: "https://challenges.cloudflare.com/x", shown: true }], true)).toEqual(["challenges.cloudflare.com"]);
  });

  it("does not take Google's other frames or the Post's Subscribe with Google frame for a challenge", () => {
    expect(challengeHosts([{ url: "https://news.google.com/swg/ui/v1/serviceiframe?_=1", shown: true }, { url: "about:blank", shown: true }, { url: "https://js.stripe.com/v3/x", shown: true }])).toEqual([]);
  });
});

describe("the sites", () => {
  it("registers the Post and the Atlantic under the names the config will use", () => {
    expect(recipeFor("washingtonpost")?.name).toBe("washingtonpost");
    expect(recipeFor("theatlantic")?.name).toBe("theatlantic");
    expect(recipeFor("washingtonpost")?.requiredSecrets).toEqual(["account_email", "account_password"]);
  });

  it("names the Atlantic's own submit and password control, and never the emailed link", () => {
    expect("Continue").toMatch(THEATLANTIC.submitName!);
    expect("A one-time email link").not.toMatch(THEATLANTIC.submitName!);
    expect("password").toMatch(THEATLANTIC.passwordMode!);
    expect("A one-time email link").not.toMatch(THEATLANTIC.passwordMode!);
    expect(THEATLANTIC.invisibleRecaptcha).toBe(true);
    expect(WASHINGTONPOST.invisibleRecaptcha).toBeUndefined();
  });
});
