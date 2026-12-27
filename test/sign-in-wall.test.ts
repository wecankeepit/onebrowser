/**
 * A sign-in wall served at the address that was asked for.
 *
 * Strava answered `/athletes/<id>` with 200 and a page that was only a wall,
 * and `fetch` said `ok: true`. The detector reads two things from the page —
 * a heading that makes seeing it conditional on signing in, and a sign-in link
 * that would bring the visitor back here — and the hard half of the job is the
 * pages it must *not* call walls: every real page has a "Log in" somewhere.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signInWallInPlace } from "../src/consumers/googlong/fetch-page.ts";

const STRAVA = "test/fixtures/strava/athlete-in-place-wall.html";
const ATHLETE = "https://www.metuze.test/kosumafe/768915";

describe("a wall at its own address", () => {
  it("is Strava's athlete page when signed out", () => {
    expect(signInWallInPlace(ATHLETE, ATHLETE, readFileSync(STRAVA, "utf8"))).toBe(true);
  });

  it("is any page whose heading gates it and whose sign-in link comes back", () => {
    const html =
      '<nav><a href="/">Home</a></nav><h2>Sign in to view this profile</h2>' +
      '<a href="/login?next=https%3A%2F%2Fexample.org%2Fu%2Fada">Sign in</a>';
    expect(signInWallInPlace("https://example.org/u/ada", "https://example.org/u/ada", html)).toBe(true);
  });
});

describe("not a wall", () => {
  /**
   * The real pages this repository was built on: search results, profiles,
   * people searches, archives — fourteen hosts, most with a "Log in" or
   * "Sign in" in a menu, several with a return address on it.
   */
  it("is every other committed fixture", () => {
    const files = readdirSync("test/fixtures", { recursive: true, encoding: "utf8" })
      .map((f) => join("test/fixtures", f))
      .filter((f) => statSync(f).isFile() && /\.html?$/.test(f) && f !== STRAVA);
    expect(files.length).toBeGreaterThan(40);
    for (const file of files) {
      const html = readFileSync(file, "utf8");
      // The page's own address where it says one, so the return-link half is
      // asked the real question rather than a made-up one.
      const own = /<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i.exec(html)?.[1] ??
        /<meta[^>]+property="og:url"[^>]+content="([^"]+)"/i.exec(html)?.[1] ??
        "https://example.invalid/";
      expect(signInWallInPlace(own, own, html), file).toBe(false);
    }
  });

  it("is a profile with a Log in link in its menu that would bring the visitor back", () => {
    const html =
      '<header><a href="/login?redirect=https%3A%2F%2Fexample.org%2F%40ada">Log in</a></header>' +
      "<h1>Ada Example</h1><h2>1,204 pegifevev</h2><p>Posts…</p>";
    expect(signInWallInPlace("https://example.org/@ada", "https://example.org/@ada", html)).toBe(false);
  });

  /** Pinterest lays this over a profile it still shows; the profile is the answer. */
  it("is a sign-in invitation laid over a page that is still there", () => {
    const html =
      "<h1>Pinterest</h1><h2>You are signed out</h2><h3>Sign in to get the best experience</h3>" +
      '<a href="/login/?next=https%3A%2F%2Fwww.pinterest.com%2Fpinterest%2F">Continue with email</a>';
    expect(signInWallInPlace("https://www.pinterest.com/pinterest/", "https://www.pinterest.com/pinterest/", html)).toBe(false);
  });

  it("is a gating heading whose sign-in link goes somewhere else", () => {
    const html = '<h2>Log in to see more</h2><a href="/login?redirect=https%3A%2F%2Fexample.org%2Fhome">Log in</a>';
    expect(signInWallInPlace("https://example.org/u/ada", "https://example.org/u/ada", html)).toBe(false);
  });
});

it("reaches the route as auth_required, beside the redirect rule", () => {
  const source = readFileSync("src/consumers/googlong/fetch-page.ts", "utf8");
  expect(source).toMatch(/if \(signInWallInPlace\(request\.url, finalUrl, html\)\) \{\s*return failure\("auth_required"/);
});
