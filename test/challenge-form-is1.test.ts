/**
 * Card IS1 (23 December 2026): the Internet Archive's session check is named a bot check, and rests scholar.archive.org alone.
 *
 * `ia_scholar` answered `parse_failed` on 5, 12 and 19 December with "classifier=none wall=none status=200 landed=/search": the page is titled
 * "Session Verification", carries a form named `challenge` that posts to `/_challenge`, and has no widget the classifier knew. googlong alerts on
 * `parse_failed` as markup drift. The fixture is the saved page of 19 December with its four hidden values (`ip`, `ts`, `diff`, `tries`) made up.
 * The manager's ruling: no challenge row, no breaker count, no phone, no hold; the engine rests by itself; the ALTCHA check stays as it was.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines, engineFor } from "../src/engines/index.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { readFileSync } from "node:fs";
import { pendingChallengeFor } from "../src/challenge/pending.ts";
import { captchaKind, classify, hasCaptchaFrame, isInterstitial, type PageSnapshot } from "../src/challenge/classify.ts";
import { hasChallengeForm, SESSION_CHECK_HOST, SESSION_REST_SEC, SessionRest, sessionCheckAnswer, sessionRest } from "../src/challenge/session-check.ts";
import { plainWhy } from "../src/failing/names.ts";
import { fixture, fixtureTitle } from "./fixtures.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

await loadEngines();

const anon = { class: "anon", login_urls: [] } as const;
const asked = "https://scholar.archive.org/search?q=semicolon+punctuation+history";
const check = fixture("ia-scholar/session-verification");
const results = fixture("ia-scholar/search-semicolon-punctuation-history");
const recipe = engineFor("ia_scholar")!;
const snap = (html: string, title = "") => ({ url: asked, title, html, text: "" });
const page = (html: string, title: string, over: Partial<PageSnapshot> = {}): PageSnapshot => ({ requested_url: asked, final_url: asked, title, html, status: 200, headers: {}, ...over });

describe("the page is found by its structure", () => {
  it("the saved page is the check, with only made-up values", () => {
    expect(hasChallengeForm(check)).toBe(true);
    expect(hasChallengeForm(check.replace(/<title>.*?<\/title>/s, "<title>Checking</title>"))).toBe(true);
    expect(check).toContain('name="ip" value="203.0.113.7"');
    expect(check.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g)).toEqual(["203.0.113.7"]);
  });

  it("the ALTCHA page, a normal results page and a Wayback-like page are not it", () => {
    expect(hasChallengeForm(fixture("ia-scholar/verify"))).toBe(false);
    expect(hasChallengeForm(results)).toBe(false);
    expect(hasChallengeForm("<html><title>Wayback Machine</title><body><nav></nav><a href='/web/2020/'>x</a></body></html>")).toBe(false);
  });

  it("an ordinary page that merely has a form named challenge is not it", () => {
    for (const form of [
      '<form name="challenge" action="/search" method="get"><input name="q"></form>',
      '<form name="challenge"><input name="q"></form>',
      '<form name="challenge" action="/challenges/new"></form>',
      '<form name="signup" action="https://archive-it.org/_challenge"></form>',
      '<form action="/_challenge"></form>',
      '<div name="challenge" action="/_challenge"></div>',
      '<form name="challenge" action="/_challenge/more"></form>',
    ]) expect(hasChallengeForm(`<!doctype html><title>Daily puzzle</title><h1>A puzzle</h1>${form}`), form).toBe(false);
  });

  it("is read off one tag whatever the order, quotes and case of its attributes", () => {
    for (const form of [
      '<form method="post" target="post" action="https://archive-it.org/_challenge" name="challenge">',
      "<form name='challenge' action='/_challenge'>",
      "<FORM NAME=challenge ACTION=/_challenge?x=1#y>",
      '<form action="/_challenge/" name="Challenge">',
    ]) expect(hasChallengeForm(`<body>${form}</form></body>`), form).toBe(true);
  });
});

describe("it is not a wall: the classifier does not know it", () => {
  it("is no captcha, no interstitial and no widget, so no row, breaker count or phone can follow", () => {
    expect(hasCaptchaFrame(check)).toBe(false);
    expect(captchaKind(check)).toBeNull();
    expect(classify(page(check, fixtureTitle("ia-scholar/session-verification")), anon)).toBeNull();
  });

  it("the ALTCHA check is a captcha and an interstitial exactly as before", () => {
    const verify = fixture("ia-scholar/verify");
    const found = classify(page(verify, fixtureTitle("ia-scholar/verify"), { final_url: "https://scholar.archive.org/verify" }), anon);
    expect(found?.kind).toBe("captcha");
    expect(isInterstitial(found!.kind)).toBe(true);
    expect(captchaKind(verify)).toBe("ALTCHA");
  });
});

describe("the engine's own wall() answers challenge and asks to rest", () => {
  it("says challenge, rest, with no retry figure of its own, for the check page and for nothing else", () => {
    const wall = recipe.wall!(snap(check, "Session Verification"));
    expect(wall).toMatchObject({ code: "challenge", rest: true });
    expect(wall?.message).toContain(SESSION_CHECK_HOST);
    expect(recipe.wall!(snap(results, "scholar"))).toBeNull();
    // The rate-limit page is as it was: a wall to wait out, no rest of its own.
    const limited = recipe.wall!(snap("<p>Rate limit reached</p>", "Rate limit reached"));
    expect(limited).toMatchObject({ code: "rate_limited", retryAfterSec: 900 });
    expect(limited?.rest).toBeUndefined();
  });
});

describe("the rest: an hour, six hours, then a day", () => {
  it("lengthens with each sighting, lets one request through at each end, and a results page clears it", () => {
    let now = 1_000_000;
    const rest = new SessionRest(() => now);
    const host = SESSION_CHECK_HOST;
    expect(rest.left(host)).toBeNull();
    expect(rest.met(host)).toBe(SESSION_REST_SEC[0]);
    expect(rest.left(host)).toBe(3_600);
    now += 1_800_000;
    expect(rest.left(host)).toBe(1_800);
    now += 1_800_000;
    expect(rest.left(host)).toBeNull();
    expect(rest.met(host)).toBe(SESSION_REST_SEC[1]);
    now += SESSION_REST_SEC[1] * 1000;
    expect(rest.met(host)).toBe(SESSION_REST_SEC[2]);
    now += SESSION_REST_SEC[2] * 1000;
    expect(rest.met(host)).toBe(86_400);
    rest.clear(host);
    expect(rest.left(host)).toBeNull();
    expect(rest.met(host)).toBe(3_600);
  });

  it("rests one host only", () => {
    const rest = new SessionRest(() => 0);
    rest.met(SESSION_CHECK_HOST);
    for (const other of ["archive.org", "web.archive.org", "www.archive.org", "archive-it.org", "www.google.com"]) expect(rest.left(other), other).toBeNull();
  });
});

describe("the route while it rests", () => {
  let registry: Registry;
  let store: Store;
  beforeEach(() => {
    store = new Store(":memory:");
    registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  });
  const ask = (id = "ia_scholar") =>
    runEngine(registry, engineFor(id)!, { q: "semicolon history", page: 1, gl: null, hl: null, params: {} } as never, { patienceMs: 0 });
  const verdict = () => store.recentEvents(50).filter((e) => e.type === "engine.verdict").at(-1)?.msg ?? "";

  it("refuses ia_scholar without opening the site, with the seconds left, and writes no row, count or notice", async () => {
    const seconds = sessionRest(registry).met(SESSION_CHECK_HOST);
    const answer = (await ask()) as { error: { code: string; message: string; retryAfterSec?: number } };
    expect(answer.error.code).toBe("challenge");
    expect(answer.error.retryAfterSec).toBeLessThanOrEqual(seconds);
    expect(answer.error.retryAfterSec).toBeGreaterThan(seconds - 5);
    expect(answer.error.message).toContain("bot check");
    expect(verdict()).toContain("decided by the wall gate");
    expect(store.openChallenges("anon")).toHaveLength(0);
    expect(registry.breakerState("anon").state).not.toBe("open");
    expect(store.counters("anon").interstitials_today).toBe(0);
  });

  it("a second request within the day opens nothing either, and still writes nothing", async () => {
    sessionRest(registry).met(SESSION_CHECK_HOST);
    await ask();
    const first = verdict();
    const answer = (await ask()) as { error: { code: string } };
    expect(answer.error.code).toBe("challenge");
    expect(first).toContain("decided by the wall gate");
    expect(verdict()).toContain("decided by the wall gate");
    expect(store.openChallenges("anon")).toHaveLength(0);
    expect(store.counters("anon").navigations_today).toBe(0);
    // Two verdict lines, and nothing about a challenge, a breaker or a pause.
    const types = new Set(store.recentEvents(500).map((e) => e.type));
    expect([...types].filter((t) => /^(challenge|policy|attention|holds?)\./.test(t))).toEqual([]);
  });

  it("the ALTCHA page still writes its row and its sighting, as the route does for it", () => {
    const verify = fixture("ia-scholar/verify");
    const found = classify(page(verify, fixtureTitle("ia-scholar/verify"), { final_url: "https://scholar.archive.org/verify" }), anon)!;
    const outcome = registry.recordInterstitial({ profile: "anon", kind: found.kind, url: "https://scholar.archive.org/verify", reason: found.reason, during: "session" });
    expect(outcome.challenge.kind).toBe("captcha");
    expect(store.openChallenges("anon")).toHaveLength(1);
    expect(pendingChallengeFor(registry, "anon", "https://web.archive.org/web/2020/https://example.com/")).not.toBeNull();
    // And the session check, met by the same route, wrote neither.
    expect(store.counters("anon").interstitials_today).toBe(1);
  });

  it("the engine's answer for the page carries no raw page, whatever was asked: it holds this machine's own address", async () => {
    const wall = recipe.wall!(snap(check, "Session Verification"))!;
    const answer = sessionCheckAnswer(registry, wall, SESSION_CHECK_HOST) as unknown as Record<string, unknown>;
    expect(answer).not.toHaveProperty("raw");
    expect(JSON.stringify(answer)).not.toContain("203.0.113.7");
    expect(JSON.stringify(answer)).not.toContain("challenge\" action");
    // And the route's own branch for it does not build `raw` back in.
    const route = readFileSync("src/consumers/googlong/fetch.ts", "utf8");
    const branch = route.slice(route.indexOf("if (wall?.rest) {"), route.indexOf("if (wall) {\n      looked.step"));
    expect(branch.length).toBeGreaterThan(50);
    expect(branch).not.toMatch(/raw/);
  });

  it("an anonymous fetch of scholar.archive.org is refused during the rest, with the seconds, and no other host is", async () => {
    const asks = (url: string) => runFetch(registry, { url, profile: "anonymous" }) as unknown as Promise<{ error?: { code: string; message: string; retryAfterSec?: number } }>;
    const before = await asks("https://scholar.archive.org/work/x");
    expect(before.error?.message ?? "").not.toContain("bot check");
    const seconds = sessionRest(registry).met(SESSION_CHECK_HOST);
    const during = await asks("https://scholar.archive.org/work/x");
    expect(during.error?.code).toBe("challenge");
    expect(during.error?.message).toContain("bot check");
    expect(during.error?.retryAfterSec).toBeLessThanOrEqual(seconds);
    expect(during.error?.retryAfterSec).toBeGreaterThan(seconds - 5);
    for (const other of ["https://web.archive.org/web/2020/https://example.com/", "https://archive.org/details/x", "https://example.com/"]) {
      expect((await asks(other)).error?.message ?? "", other).not.toContain("bot check");
    }
    expect(store.openChallenges("anon")).toHaveLength(0);
    // The rest did not lengthen: the refusal asked nothing of the site.
    expect(sessionRest(registry).left(SESSION_CHECK_HOST)).toBeLessThanOrEqual(seconds);
  });

  it("stops nothing else: web.archive.org and the rest of archive.org are still allowed, other engines are not refused for it, home-archive is untouched", async () => {
    sessionRest(registry).met(SESSION_CHECK_HOST);
    for (const url of ["https://web.archive.org/web/2020/https://example.com/", "https://archive.org/details/x", "https://scholar.archive.org/search?q=x"]) {
      expect(pendingChallengeFor(registry, "anon", url), url).toBeNull();
    }
    expect(sessionRest(registry).left("web.archive.org")).toBeNull();
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(0);
    expect(registry.breakerState("anon").state).not.toBe("open");
    await ask("quodb");
    expect(verdict()).not.toContain("wall gate");
    expect(verdict()).not.toContain("resting");
  });
});

describe("what the weekly check and the failing block say", () => {
  it("'not checked: challenge' reads as the site showing a bot check; other checks read as before", () => {
    expect(plainWhy("not checked: challenge")).toBe("the site shows a bot check");
    expect(plainWhy("captcha: a bot check outside a login form")).toBe("a check stands in the way");
  });
});
