/**
 * A refused partner request's body, read for its reasons as booleans and a length (the manager's rulings, 3 November
 * 2026). The recipe's own run is in bcpl-wsj-recipe.e2e.test.ts; this is the reading on its own.
 */
import { describe, expect, it } from "vitest";
import { byBotDefence, cookieNames, isEntitlementArticle, renewedBy, REFUSAL_BODY_WORDS, refusalBody, type PartnerRefusal } from "../src/recipes/bcpl-wsj.ts";

const none = Object.fromEntries(REFUSAL_BODY_WORDS.map((word) => [word, false]));

describe("a refusal's body", () => {
  it("says which of the app's reasons it names, whatever their case, and keeps no text", () => {
    const body = '{"error":"NOT_ELIGIBLE","message":"This account Already redeemed an offer; Session expired","csrfToken":"abc"}';
    const read = refusalBody(body);
    expect(read).toEqual({
      captcha_delivery: false,
      datadome: false,
      body_length: body.length,
      body_has: { ...none, eligib: true, already: true, expire: true, redeem: true, csrf: true, token: true, session: true },
    });
    expect(JSON.stringify(read)).not.toContain("abc");
    expect(Object.keys(read.body_has)).toEqual([...REFUSAL_BODY_WORDS]);
  });

  it("names PerimeterX's marks, as its block answers an API call", () => {
    // Shaped on PerimeterX's documented JSON block response, not captured; the ids are invented.
    const body = JSON.stringify({ appId: "PXabc123", jsClientSrc: "/abc123/init.js", firstPartyEnabled: true, vid: "", uuid: "u-1", hostUrl: "/abc123/xhr", blockScript: "/abc123/captcha/captcha.js?a=c&u=u-1&m=0" });
    expect(refusalBody(body).body_has).toMatchObject({ appid: true, captcha: true, px: true, perimeterx: false, _pxhd: false, eligib: false });
    expect(refusalBody("<title>Access to this page has been denied.</title><div id=\"px-captcha\"></div>Press &amp; Hold to confirm you are a human (and not a bot). PerimeterX").body_has).toMatchObject({
      px: true,
      perimeterx: true,
      "px-captcha": true,
      denied: true,
      human: true,
      captcha: true,
      blocked: false,
    });
  });

  it("names a wall's marks, and tells an empty body from one that never came", () => {
    expect(refusalBody('<p>Forbidden</p><script src="https://ct.captcha-delivery.com/c.js"></script> DataDome')).toMatchObject({
      captcha_delivery: true,
      datadome: true,
      body_has: expect.objectContaining({ forbidden: true, captcha: true, eligib: false }),
    });
    expect(refusalBody("")).toEqual({ captcha_delivery: false, datadome: false, body_length: 0, body_has: none });
    expect(refusalBody(null)).toEqual({ captcha_delivery: false, datadome: false, body_length: null, body_has: none });
  });

  it("is PerimeterX's block by perimeterx or px-captcha, not by px, captcha or appid alone", () => {
    const refusal = (body: string): PartnerRefusal => ({ request: "partner.wsj.com/p/api/offer", status: 403, headers: [], content_type: true, ...refusalBody(body) });
    expect(byBotDefence(refusal('<div id="px-captcha"></div>'))).toBe(true);
    expect(byBotDefence(refusal("Powered by PerimeterX"))).toBe(true);
    expect(byBotDefence(refusal('{"appId":"PXabc","blockScript":"/captcha.js"} margin: 12px'))).toBe(false);
    expect(byBotDefence(refusal('{"error":"NOT_ELIGIBLE"}'))).toBe(false);
  });
});

describe("cookie names", () => {
  it("keeps the part before each = of a cookie header or a set-cookie line, never a value", () => {
    expect(cookieNames("_pxhd=v1; djcs_route=v2;wsjregion=na,us ; empty=", ";")).toEqual(["_pxhd", "djcs_route", "wsjregion", "empty"]);
    expect(cookieNames("a=1; Path=/; HttpOnly\nb=2; Secure", "\n")).toEqual(["a", "b"]);
    expect(cookieNames("", ";")).toEqual([]);
  });
});

describe("the entitlement check's article", () => {
  // Shapes from a recorded capture (the rule of plan 0d6ddc5): the store's front_page_index for wsj, day 2026-11-03,
  // 96 links, of which these are one of each kind; the ids and slugs are shortened or invented, the forms are not.
  it("is a WSJ story by its path, as the front page linked them on 3 November 2026, and nothing else", () => {
    expect(isEntitlementArticle("https://www.wsj.com/politics/elections/republican-anxiety-mounts-6a42c706")).toBe(true);
    expect(isEntitlementArticle("https://www.wsj.com/articles/old-form-story")).toBe(true);
    expect(isEntitlementArticle("http://127.0.0.1:5000/politics/the-xxxxy-a1b2c3d4")).toBe(true);
    for (const not of [
      "https://www.wsj.com/market-data/quotes/index/FR/PX1",
      "https://www.wsj.com/livecoverage/election-day-2026-results-1a2b3c4d",
      "https://www.wsj.com/buyside/personal-finance/best-cards-1a2b3c4d",
      "https://www.wsj.com/politics/electionshttps://www.wsj.com/politics/elections/i-went-home-to-long-island-ab12cd34",
      "https://www.wsj.com/digital-print-edition",
      "https://www.wsj.com/news/types/the-numbers",
      "not a url",
    ]) {
      expect(isEntitlementArticle(not), not).toBe(false);
    }
  });
});

describe("what an article read says of the pass", () => {
  // Every via.reader read of www.wsj.com on bcpl in the events table (9 October to 3 November 2026), as characters,
  // paragraphs and the page's characters; the rule (plan 0d6ddc5) is that the line comes from these, not from one.
  const withThePass = [[8333, 29, 16609], [12111, 41, 20479], [8381, 37, 16601], [4331, 21, 8705], [14340, 64, 16373], [14848, 66, 21921], [7592, 28, 15874], [6592, 29, 10489], [7533, 33, 11203], [11278, 38, 18552]];
  const teasers = [[613, 4, 4064], [757, 5, 7320], [643, 4, 4828], [1144, 6, 8462], [672, 7, 7382], [713, 7, 7318], [713, 7, 7830]];
  it("is renewed for every recorded read with the pass, and for no teaser nor the first live check's half-rendered page", () => {
    for (const [characters, paragraphs, page] of withThePass) expect(renewedBy({ characters: characters!, paragraphs: paragraphs!, page: page! }), `${characters}/${paragraphs}`).toBe(true);
    for (const [characters, paragraphs, page] of teasers) expect(renewedBy({ characters: characters!, paragraphs: paragraphs!, page: page! }), `${characters}/${paragraphs}`).toBe(false);
    expect(renewedBy({ characters: 2137, paragraphs: 15, page: 2150 })).toBe(false);
    expect(renewedBy({ characters: 2991, paragraphs: 15, page: 10065 })).toBe(false);
  });

  // Card w1 (plan 10aedc0): 11 November 14:50Z, a short earnings story read whole in exactly 20 paragraphs, the same
  // before and after a fresh WSJ sign-in, was called a teaser by a line of "more than 20" and held the renewal.
  it("is renewed for a short story read whole in 20 paragraphs, and still not for the largest teaser nor 2,137 / 15", () => {
    expect(renewedBy({ characters: 5002, paragraphs: 20, page: 12697 })).toBe(true);
    expect(renewedBy({ characters: 1144, paragraphs: 7, page: 8462 })).toBe(false);
    expect(renewedBy({ characters: 2137, paragraphs: 15, page: 2150 })).toBe(false);
  });
});
