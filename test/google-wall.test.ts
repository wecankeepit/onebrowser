/**
 * Google's own refusal pages, told apart from markup drift (src/engines/google.ts).
 *
 * 5 October 2026, 11:03Z: googlong's search came back `parse_failed`, "the
 * results container was not where it should be". The saved page was Google
 * Search, status 200, saying "Verifying your request … You'll be able to
 * continue in a few seconds. Don't refresh this page." — Google checking the
 * request, not a layout this parser fails to read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { googleWall } from "../src/engines/google.ts";

const page = (file: string) => {
  const html = readFileSync(file, "utf8");
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
  const text = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();
  return { url: "https://www.google.com/search?q=sesov+kerib+2026+mimedikof", title, html, text };
};

describe("Google's walls", () => {
  it("calls the 'Verifying your request' page a challenge with a wait, not drift", () => {
    expect(googleWall(page("test/fixtures/google/verifying-request-2026-10-05.html"))).toEqual({
      code: "challenge",
      message: 'Google served a "Verifying your request" check instead of results',
      retryAfterSec: 900,
    });
  });

  it("still lets a page of results through, and keeps the two older walls", () => {
    expect(googleWall(page("test/fixtures/google/web-tailscale-mac-mini.html"))).toBeNull();
    expect(googleWall({ url: "https://www.google.com/sorry/index", title: "", html: "", text: "" })).toMatchObject({ code: "challenge" });
    expect(googleWall({ url: "https://consent.google.com/ml", title: "Before you continue", html: "", text: "Before you continue to Google" })).toMatchObject({ code: "consent" });
    // The words alone in a result's snippet are not the page: both halves are needed.
    expect(googleWall({ url: "https://www.google.com/search?q=x", title: "x", html: "", text: "How to fix 'verifying your request' errors in your app" })).toBeNull();
  });
});
