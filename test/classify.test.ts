import { describe, expect, it } from "vitest";
import { fixture, fixtureTitle } from "./fixtures.ts";
import {
  challengeId,
  classify,
  classifyUrl,
  hasCaptchaFrame,
  isCloudflareChallenge,
  hasPasswordField,
  isInterstitial,
  isSorryPath,
  matchesGlob,
  type PageSnapshot,
} from "../src/challenge/classify.ts";

const SUBS = { class: "subs", login_urls: ["https://myaccount.nytimes.com/auth/login*"] } as const;
const ANON = { class: "anon", login_urls: [] } as const;

function page(over: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    requested_url: "https://www.nytimes.com/account",
    final_url: "https://www.nytimes.com/account",
    title: "Your Account",
    html: "<html><body><h1>Your Account</h1></body></html>",
    status: 200,
    ...over,
  };
}

describe("matchesGlob", () => {
  it("treats * as a wildcard and everything else literally", () => {
    expect(matchesGlob("https://a.example/login*", "https://a.example/login?next=%2F")).toBe(true);
    expect(matchesGlob("https://a.example/login*", "https://a.example/login")).toBe(true);
    expect(matchesGlob("https://a.example/login*", "https://a.example/account")).toBe(false);
  });

  it("does not let a dot in the pattern match any character", () => {
    expect(matchesGlob("https://a.example/x", "https://aXexample/x")).toBe(false);
  });

  it("ignores case, since hosts are case-insensitive", () => {
    expect(matchesGlob("https://A.example/login*", "https://a.example/login")).toBe(true);
  });
});

describe("hasPasswordField", () => {
  it("finds a password input however it is written", () => {
    for (const html of [
      '<input type="password">',
      "<input type=password name=p>",
      "<INPUT TYPE='PASSWORD'>",
      '<input class="x" type = "password" >',
    ]) {
      expect(hasPasswordField(html), html).toBe(true);
    }
  });

  it("does not fire on ordinary pages", () => {
    expect(hasPasswordField('<input type="text" name="password">')).toBe(false);
    expect(hasPasswordField("<p>password</p>")).toBe(false);
  });
});

describe("classify", () => {
  it("says nothing is wrong with a signed-in page", () => {
    expect(classify(page(), SUBS)).toBeNull();
  });

  it("classifies a redirect to the profile's own login URL as login", () => {
    const result = classify(
      page({ final_url: "https://myaccount.nytimes.com/auth/login?redirect=%2Faccount" }),
      SUBS,
    );
    expect(result).toEqual({
      kind: "login",
      reason: "the final URL matches one of the profile's login_urls",
    });
  });

  it("classifies an unexpected password field on a subs page as login", () => {
    const result = classify(page({ html: '<form><input type="password"></form>' }), SUBS);
    expect(result?.kind).toBe("login");
    expect(result?.reason).toMatch(/password field/);
  });

  it("does not fire on a password field when a login page was what was asked for", () => {
    const snapshot = page({
      requested_url: "https://myaccount.nytimes.com/auth/login",
      final_url: "https://example.com/after",
      html: '<form><input type="password"></form>',
    });
    expect(classify(snapshot, SUBS)).toBeNull();
  });

  it("does not use the password rule on anon, which has no session to lose", () => {
    expect(classify(page({ html: '<input type="password">' }), ANON)).toBeNull();
  });

  it("classifies an unexplained 403 as unknown", () => {
    expect(classify(page({ status: 403 }), SUBS)).toEqual({
      kind: "unknown",
      reason: "HTTP 403, not otherwise classified",
    });
  });

  it("prefers login over unknown when both could apply", () => {
    const snapshot = page({ status: 403, html: '<input type="password">' });
    expect(classify(snapshot, SUBS)?.kind).toBe("login");
  });

  it("tolerates a navigation that reported no status", () => {
    expect(classify(page({ status: null }), SUBS)).toBeNull();
  });
});

describe("interstitials", () => {
  it("classifies HTTP 429 as rate_limit", () => {
    expect(classify(page({ status: 429 }), ANON)).toEqual({ kind: "rate_limit", reason: "HTTP 429" });
  });

  it("classifies a /sorry/ page saying unusual traffic as rate_limit", () => {
    const snapshot = page({
      final_url: "https://www.google.com/sorry/index?continue=x",
      html: "<p>Our veninal have detected unusual traffic from your computer network.</p>",
    });
    expect(classify(snapshot, ANON)?.kind).toBe("rate_limit");
  });

  it("does not fire on a /sorry/ page that says nothing of the kind", () => {
    const snapshot = page({ final_url: "https://example.com/sorry/oops", html: "<p>Not found</p>" });
    expect(classify(snapshot, ANON)).toBeNull();
  });

  it("recognises the /sorry/ path whatever the host, so a fixture can prove it", () => {
    expect(isSorryPath("https://www.google.com/sorry/index")).toBe(true);
    expect(isSorryPath("http://sorry.localhost:8101/sorry/index?n=1")).toBe(true);
    expect(isSorryPath("https://example.com/not-sorry/")).toBe(false);
    expect(isSorryPath("not a url")).toBe(false);
  });

  it("classifies a captcha widget outside a login form as captcha", () => {
    for (const src of [
      "https://www.google.com/recaptcha/api2/anchor",
      "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html",
      "https://challenges.cloudflare.com/turnstile/v0/x",
    ]) {
      const snapshot = page({ html: `<div><iframe src="${src}"></iframe></div>` });
      expect(classify(snapshot, ANON)?.kind, src).toBe("captcha");
    }
  });

  it("treats a captcha next to a password field as a careful login page, not an interstitial", () => {
    const snapshot = page({
      html: '<form><input type="password"><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe></form>',
      final_url: "https://myaccount.nytimes.com/auth/login",
    });
    expect(classify(snapshot, SUBS)?.kind).toBe("login");
  });

  it("puts rate_limit ahead of login, since the breaker needs to hear first", () => {
    const snapshot = page({
      status: 429,
      final_url: "https://myaccount.nytimes.com/auth/login",
      html: '<input type="password">',
    });
    expect(classify(snapshot, SUBS)?.kind).toBe("rate_limit");
  });

  it("names the two kinds that feed the breaker", () => {
    expect(isInterstitial("rate_limit")).toBe(true);
    expect(isInterstitial("captcha")).toBe(true);
    for (const kind of ["login", "unknown", "cf_challenge"] as const) {
      expect(isInterstitial(kind), kind).toBe(false);
    }
  });

  it("hasCaptchaFrame ignores a mere mention of the word", () => {
    expect(hasCaptchaFrame("<p>please solve the recaptcha</p>")).toBe(false);
  });
});

/**
 * One saved page per thing a site can do, classified through the same function
 * the daemon uses. If a rule is ever loosened, one of these starts matching the
 * wrong kind.
 */
describe("every rule against its fixture", () => {
  const snapshotOf = (name: string, over: Partial<PageSnapshot> = {}): PageSnapshot => ({
    requested_url: "https://www.example.com/account",
    final_url: "https://www.example.com/account",
    title: fixtureTitle(name),
    html: fixture(name),
    status: 200,
    ...over,
  });

  const cases: Array<[string, string | null, Partial<PageSnapshot>?]> = [
    ["cf-just-a-moment", "cf_challenge"],
    ["cf-chl-marker", "cf_challenge"],
    ["cf-forbidden", "cf_challenge", { status: 403, headers: { server: "cloudflare" } }],
    ["sorry-unusual-traffic", "rate_limit", { final_url: "https://www.google.com/sorry/index" }],
    ["recaptcha", "captcha"],
    ["hcaptcha", "captcha"],
    ["turnstile", "captcha"],
    ["login-form", "login"],
    ["login-with-captcha", "login"],
    ["signed-in", null],
    ["forbidden", "unknown", { status: 403 }],
  ];

  for (const [name, kind, over] of cases) {
    it(`classifies ${name} as ${kind ?? "nothing wrong"}`, () => {
      const result = classify(snapshotOf(name, over), SUBS);
      expect(result?.kind ?? null, name).toBe(kind);
    });
  }

  it("does not call a plain 403 a Cloudflare challenge", () => {
    // Same status, no Cloudflare anywhere: that is `unknown`, not cf_challenge.
    expect(isCloudflareChallenge(snapshotOf("forbidden", { status: 403 }))).toBeNull();
    expect(
      isCloudflareChallenge(snapshotOf("cf-forbidden", { status: 403, headers: { server: "nginx" } })),
    ).toBeNull();
  });

  it("puts cf_challenge ahead of everything else in the table", () => {
    const both = snapshotOf("cf-just-a-moment", {
      status: 429,
      final_url: "https://myaccount.nytimes.com/auth/login",
    });
    expect(classify(both, SUBS)?.kind).toBe("cf_challenge");
  });
});

describe("classifyUrl, which is all the navigation watch can see", () => {
  it("catches a /sorry/ navigation from the URL alone", () => {
    expect(classifyUrl("http://sorry.localhost:8101/sorry/index")).toEqual({
      kind: "rate_limit",
      reason: "navigated to a /sorry/ interstitial",
    });
  });

  it("says nothing about an ordinary URL", () => {
    expect(classifyUrl("https://www.nytimes.com/section/world")).toBeNull();
    expect(classifyUrl("about:blank")).toBeNull();
  });
});

describe("challengeId", () => {
  it("sorts by time so the attention list and the event log line up", () => {
    const earlier = challengeId(1_700_000_000_000);
    const later = challengeId(1_700_000_001_000);
    expect(earlier < later).toBe(true);
    expect(earlier).toMatch(/^ch_[0-9A-Z]+$/);
  });

  it("does not collide within the same millisecond", () => {
    const ids = new Set(Array.from({ length: 200 }, () => challengeId(1_700_000_000_000)));
    expect(ids.size).toBeGreaterThan(190);
  });
});

/**
 * The check scholar.archive.org put in front of every first search, met live on
 * 11 September 2026. Four googlong searches came back `parse_failed` — which
 * googlong reports as markup drift, so it would have sent somebody to fix a
 * parser that was working perfectly.
 *
 * It is not a third-party captcha in an iframe. It is ALTCHA: a proof-of-work
 * widget the site hosts itself, no iframe and no third party, which is close to
 * the point of it. The daemon recognises it and stops there; answering a bot
 * check is not something it does.
 */
describe("a bot check the site hosts itself", () => {
  const verify = fixture("ia-scholar/verify");

  it("is a captcha, which is an interstitial and feeds the breaker", () => {
    const result = classify(
      {
        requested_url: "https://scholar.archive.org/search?q=vukuzes+model+nubiramodid",
        final_url: "https://scholar.archive.org/verify",
        title: fixtureTitle("ia-scholar/verify"),
        html: verify,
        status: 200,
        headers: {},
      },
      { class: "anon", login_urls: [] },
    );

    expect(result?.kind).toBe("captcha");
    expect(isInterstitial(result!.kind)).toBe(true);
  });

  it("is found by the widget rather than by the page's prose", () => {
    // The wording of an explanation changes; a field named altcha does not.
    expect(hasCaptchaFrame('<input type="hidden" name="altcha" id="id_altcha">')).toBe(true);
    expect(hasCaptchaFrame("<altcha-widget challengeurl=/altcha></altcha-widget>")).toBe(true);
    expect(hasCaptchaFrame('<script src="/static/altcha/altcha.min.js" type="module"></script>')).toBe(true);
    expect(hasCaptchaFrame("<p>an nadamopa liva-bopebo tedikikevegita</p>")).toBe(false);
  });

  it("is a login challenge, not an interstitial, when it guards a password field", () => {
    // A bot check next to a password box is a login page being careful.
    const result = classify(
      {
        requested_url: "https://example.com/in",
        final_url: "https://example.com/in",
        title: "Sign in",
        html: '<form><input type="password"><input name="altcha"></form>',
        status: 200,
        headers: {},
      },
      { class: "subs", login_urls: [] },
    );
    expect(result?.kind).toBe("login");
  });
});
