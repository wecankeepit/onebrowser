/**
 * The Verge was walled by a widget it merely contained, 15 September 2026.
 *
 * The owner signed in by hand-off. The first keep-alive answered
 * `captcha: a bot check outside a login form` and raised a challenge that gated
 * the profile; the second, twenty seconds later, did the same. The owner
 * then looked at the very same page in the live view: the ordinary signed-in
 * homepage, "ACCOUNT" in the header, stories rendered, no puzzle anywhere. The
 * only overlay was a Penske consent banner. The candidate read, on that same
 * visit, had found a rendered navigation with an "Open Notifications" button —
 * so the daemon had already recorded evidence that this was a whole page, in a
 * different sentence, and nothing put the two together.
 *
 * The rule was "a captcha widget and no password field". An invisible
 * reCAPTCHA, a Turnstile behind a newsletter box, a check on a comment form:
 * all widgets on pages that are not walls, and all over the ordinary web. The
 * rule could not tell "this page contains a check" from "this page **is** one".
 *
 * Both directions are tested here, which is the only way this fix is worth
 * anything: the interstitials in `test/fixtures` must still be caught.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  captchaKind,
  classify,
  contentWasReplaced,
  looksLikeAWholePage,
  type ProfileFacts,
} from "../src/challenge/classify.ts";

const fixture = (name: string) => readFileSync(`test/fixtures/${name}`, "utf8");

const verge: ProfileFacts = { class: "subs", login_urls: ["https://www.theverge.com/auth/login*"] };

const snapshot = (html: string, over: Record<string, unknown> = {}) => ({
  requested_url: "https://www.theverge.com/",
  final_url: "https://www.theverge.com/",
  title: "The Verge",
  html,
  status: 200,
  headers: {},
  ...over,
});

describe("a page that contains a bot check", () => {
  /**
   * The fixture is constructed rather than captured — the daemon does not keep
   * the page a challenge was raised on, which is itself worth knowing and is
   * why two people spent an exchange guessing about a page neither could see.
   * What it reproduces is the shape the owner described, and the shape is
   * what the rule turns on.
   */
  it("is not a wall, when it arrived with its own navigation and its own links", () => {
    const page = fixture("theverge/homepage-with-widget.html");
    expect(looksLikeAWholePage(page)).toBe(true);
    expect(classify(snapshot(page), verge)).toBeNull();
  });

  /** And the widget is still recognised — it is simply not a verdict. */
  it("still names the widget it found, so a verdict can be argued with", () => {
    expect(captchaKind(fixture("theverge/homepage-with-widget.html"))).toBe("reCAPTCHA");
    expect(captchaKind(fixture("turnstile.html"))).toBe("Cloudflare Turnstile");
    expect(captchaKind(fixture("hcaptcha.html"))).toBe("hCaptcha");
    expect(captchaKind("<p>nothing here</p>")).toBeNull();
  });
});

/**
 * The other direction, which is what stops this fix from being a hole. Every
 * interstitial in the repo must still be caught.
 */
describe("a page that is a bot check", () => {
  for (const name of ["recaptcha.html", "hcaptcha.html", "turnstile.html"]) {
    it(`still calls ${name} a captcha`, () => {
      const page = fixture(name);
      expect(looksLikeAWholePage(page), "an interstitial is not a whole page").toBe(false);
      expect(classify(snapshot(page, { title: "Verify you are human" }), verge)).toMatchObject({
        kind: "captcha",
      });
    });
  }

  it("still calls Cloudflare's interstitial a cf_challenge, which never reached the captcha rule", () => {
    expect(
      classify(snapshot(fixture("cf-just-a-moment.html"), { title: "Just a moment..." }), verge),
    ).toMatchObject({ kind: "cf_challenge" });
  });

  /**
   * A login page carrying a captcha is still a login page, unchanged: the
   * password field decides that before this rule is reached.
   */
  it("still calls a captcha beside a password field a login", () => {
    expect(classify(snapshot(fixture("login-with-captcha.html")), verge)).toMatchObject({
      kind: "login",
    });
  });

  /**
   * **The counterexample that was already in this repo**, and the reason the
   * rule is not "does this look like a page".
   *
   * scholar.archive.org's ALTCHA page — met live on 11 September, and the
   * reason self-hosted checks are recognised at all — has a navigation and
   * seventeen of its own links. My first version of this fix waved it through,
   * and the suite said so immediately. A measure of how much page there is
   * cannot tell the site's chrome wrapped around a challenge from the site's
   * chrome around its content.
   *
   * What separates them is that the challenge **replaced what was asked for**:
   * `/search?q=...` went out and `/verify` came back. The Verge was asked for
   * `/` and answered `/`.
   */
  it("still catches a challenge wearing the site's own navigation", () => {
    const page = fixture("ia-scholar/verify.html");
    expect(looksLikeAWholePage(page), "it does look like a whole page, and that is the trap").toBe(
      true,
    );
    expect(
      classify(
        snapshot(page, {
          requested_url: "https://scholar.archive.org/search?q=vukuzes",
          final_url: "https://scholar.archive.org/verify",
          title: "Verify",
        }),
        verge,
      ),
    ).toMatchObject({ kind: "captcha" });
  });

  /** A query string changing is not the content being replaced. */
  it("does not read a tracking parameter as a redirect to a challenge", () => {
    expect(contentWasReplaced("https://www.theverge.com/", "https://www.theverge.com/?utm=x")).toBe(
      false,
    );
    expect(
      contentWasReplaced("https://scholar.archive.org/search?q=a", "https://scholar.archive.org/verify"),
    ).toBe(true);
  });

  /**
   * The residual edge, said out loud: a challenge served in place, at the URL
   * asked for, wearing a full navigation, would be missed. Cloudflare's is
   * caught earlier by title and marker; this is the narrow remainder, and being
   * wrong this way costs a keep-alive that answers `unknown` rather than a live
   * profile gated on every tick.
   */
  it("would miss a challenge served in place behind a full navigation, and that is the trade", () => {
    const inPlace =
      "<header><nav>" +
      Array.from({ length: 12 }, (_, i) => `<a href="/x${i}">x</a>`).join("") +
      "</nav></header>" +
      '<iframe src="https://challenges.cloudflare.com/turnstile/v0/api.js"></iframe>';
    expect(classify(snapshot(inPlace), verge)).toBeNull();
  });
});

/**
 * A wall the keep-alive can no longer find comes down, M22.
 *
 * An amendment to section 9's resolution rule: a keep-alive whose
 * classification of the challenge's own URL is "not a wall" retires the row as
 * `auto`. It is a stronger fact than the navigation-completed one `autoResolve`
 * acts on elsewhere — the classifier looked and found nothing — and it is the
 * same fact the row was raised on, read the other way.
 *
 * Both the Verge and the Washington Post had rows raised by the captcha bug
 * above, and both kept gating their profiles after the fix because nothing
 * retired what the navigation watch had not seen.
 */
describe("retiring a wall that is no longer there", () => {
  it("resolves the row when the same URL no longer classifies", async () => {
    const { registry } = await import("./helpers.ts").then(async () => {
      const { Registry } = await import("../src/registry/index.ts");
      const { Store } = await import("../src/store/index.ts");
      const { parseConfig } = await import("../src/config/load.ts");
      const { configYaml, TEST_QUIET_FILE } = await import("./helpers.ts");
      return {
        registry: new Registry({
          config: parseConfig(configYaml()),
          store: new Store(":memory:"),
          version: "0.1.0",
          startedAt: new Date(),
          bindAddress: "127.0.0.1",
          port: 7700,
          quietFile: TEST_QUIET_FILE,
        }),
      };
    });

    const raised = registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/",
      reason: "a bot check outside a login form",
    });
    expect(registry.store.openChallenges("nytimes").map((c) => c.id)).toContain(raised.id);

    // What a clean keep-alive on the same URL now reports.
    registry.resolveIfNoLongerWalled(
      "nytimes",
      "https://www.nytimes.com/",
      200,
      "https://www.nytimes.com/",
    );
    expect(registry.store.openChallenges("nytimes")).toEqual([]);
    expect(registry.store.challenge(raised.id)!.resolution).toBe("auto");
  });

  /**
   * **The 13 September defect must stay fixed**, and this is the test that says
   * so, because the amendment lifts the exact guard that fixed it.
   *
   * `autoResolve` refuses a challenge whose path is the one just landed on: the
   * daemon had retired a fourteen-hour-old bot check on scholar.archive.org for
   * the third time, having "completed cleanly" on `/verify`. It retired a bot
   * check because it had successfully loaded the bot check.
   *
   * What makes lifting that safe here is that this path is only reached when
   * the classifier **read the page and found no wall**. A navigation to a wall
   * still completes; a classification of a wall still says "wall". So the
   * scholar page, classified, still classifies — and no row is retired,
   * because `resolveIfNoLongerWalled` is never called on it.
   */
  it("does not retire a wall the keep-alive was never visiting", async () => {
    /**
     * The defect this amendment recreated, and the test that caught it.
     *
     * scholar.archive.org's ALTCHA page has a navigation and seventeen links,
     * so on a **direct** visit to `/verify` — same path in and out — the
     * captcha rule classifies it as not a wall. An unscoped amendment would
     * then have retired a live wall for the fourth time.
     *
     * The classification is still permissive there, and that is a known edge
     * written down above. What makes it harmless is that a keep-alive visits
     * the page the owner named, and no clean reading of a different page is
     * evidence about a wall standing somewhere else.
     */
    expect(
      classify(
        snapshot(fixture("ia-scholar/verify.html"), {
          requested_url: "https://scholar.archive.org/verify?next=/search",
          final_url: "https://scholar.archive.org/verify?next=/search",
          title: "Verify",
        }),
        verge,
      ),
      "a direct visit to the wall's own page no longer classifies, which is why the scoping matters",
    ).toBeNull();

    const { Registry } = await import("../src/registry/index.ts");
    const { Store } = await import("../src/store/index.ts");
    const { parseConfig } = await import("../src/config/load.ts");
    const { configYaml, TEST_QUIET_FILE } = await import("./helpers.ts");
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/verify?next=/a",
      reason: "a proof-of-work check",
    });

    // The keep-alive visits the homepage and finds it clean. The wall stands at
    // `/verify`, which it was never visiting, and it stays.
    registry.resolveIfNoLongerWalled(
      "nytimes",
      "https://www.nytimes.com/",
      200,
      "https://www.nytimes.com/",
    );
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });

  /** And `autoResolve` itself still refuses the same-path retirement. */
  it("leaves autoResolve's own guard alone", async () => {
    const { Registry } = await import("../src/registry/index.ts");
    const { Store } = await import("../src/store/index.ts");
    const { parseConfig } = await import("../src/config/load.ts");
    const { configYaml, TEST_QUIET_FILE } = await import("./helpers.ts");
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/verify?next=/a",
      reason: "a bot check",
    });
    // A navigation that merely completed on the wall's own path retires nothing.
    registry.autoResolve("nytimes", "https://www.nytimes.com/verify?next=/b", 200);
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });

  /**
   * And an error page retires nothing, which is `autoResolve`'s own caution and
   * the reason this goes through it rather than around it. On 12 September that
   * guard stopped an eight-hour-old bot check being retired because a 503
   * "completed cleanly".
   */
  it("retires nothing on an error page, however clean the classification", async () => {
    const { Registry } = await import("../src/registry/index.ts");
    const { Store } = await import("../src/store/index.ts");
    const { parseConfig } = await import("../src/config/load.ts");
    const { configYaml, TEST_QUIET_FILE } = await import("./helpers.ts");
    const registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });

    registry.raiseChallenge({
      profile: "nytimes",
      kind: "captcha",
      url: "https://www.nytimes.com/",
      reason: "a bot check",
    });
    registry.resolveIfNoLongerWalled(
      "nytimes",
      "https://www.nytimes.com/",
      503,
      "https://www.nytimes.com/",
    );
    expect(registry.store.openChallenges("nytimes")).toHaveLength(1);
  });
});

/**
 * The same defect, one rule up, found live on The Atlantic the same night.
 *
 * `cf_challenge` fires on "a cf-chl element is in the document", which cannot
 * tell a Cloudflare element **on** a page from a Cloudflare page served
 * **instead of** one — the identical failure the captcha rule had, in a rule
 * that sits above it and therefore wins.
 *
 * The daemon recorded both halves of the contradiction in one visit:
 *
 *     23:15:51  keepalive.completed   ok in 2328ms: signed in; the marker is there
 *     23:14:53  challenge.detected    cf_challenge: a cf-chl marker in the document
 *                                     (https://www.theatlantic.com/)
 *
 * A signed-in homepage, at the URL that was asked for, classified as a wall. It
 * gated the profile for 58 seconds and sent one notification, then retired
 * itself under the amended §9 resolution rule — the self-healing working, which
 * is not an excuse for the classification.
 *
 * Both directions again, because the fix is only worth something if the real
 * interstitials are still caught.
 */
describe("a Cloudflare element on a page that is not a Cloudflare page", () => {
  const atlantic: ProfileFacts = { class: "subs", login_urls: [] };
  const onAtlantic = (html: string) => ({
    requested_url: "https://www.theatlantic.com/",
    final_url: "https://www.theatlantic.com/",
    title: "The Atlantic",
    html,
    status: 200,
    headers: {},
  });

  it("is not a wall, when the page arrived whole at the URL that was asked for", () => {
    const page = fixture("cf-element-on-a-page.html");
    expect(looksLikeAWholePage(page)).toBe(true);
    expect(classify(onAtlantic(page), atlantic)).toBeNull();
  });

  /**
   * And the real thing is still caught — checked rather than assumed, which is
   * how the first captcha fix was found to wave through scholar's ALTCHA page.
   *
   * The captured Cloudflare interstitial is a minimal page: `looksLikeAWholePage`
   * says false for both cf fixtures, which is what makes an interstitial
   * recognisable in the first place.
   */
  it("still catches the captured interstitials, both of them", () => {
    const real = fixture("tapesearch/auth-cf-challenge.html");
    expect(looksLikeAWholePage(real)).toBe(false);
    expect(classify(onAtlantic(real), atlantic)?.kind).toBe("cf_challenge");

    const marker = fixture("cf-chl-marker.html");
    expect(looksLikeAWholePage(marker)).toBe(false);
    expect(classify(onAtlantic(marker), atlantic)?.kind).toBe("cf_challenge");
  });

  /**
   * And a whole page carrying the element, served somewhere else, is still a
   * wall. This is the half `is_whole_page` alone gets wrong: scholar's ALTCHA
   * page has a navigation and seventeen links, and the thing that gives it away
   * is that it is not the page anybody asked for.
   */
  it("is still a wall when the challenge replaced what was asked for", () => {
    const page = fixture("cf-element-on-a-page.html");
    const moved = { ...onAtlantic(page), final_url: "https://www.theatlantic.com/cdn-div/challenge" };
    expect(contentWasReplaced(moved.requested_url, moved.final_url)).toBe(true);
    expect(classify(moved, atlantic)?.kind).toBe("cf_challenge");
  });

  /**
   * And the title rule above it is untouched. A page titled "Just a moment..."
   * is Cloudflare's own interstitial by its own words, and nothing about
   * looking like a page should reach it.
   */
  it("leaves the title rule alone", () => {
    const real = fixture("tapesearch/auth-cf-challenge.html");
    const asAPage = { ...onAtlantic(real), title: "Just a moment..." };
    expect(classify(asAPage, atlantic)?.reason).toContain("Just a moment");
  });
});
