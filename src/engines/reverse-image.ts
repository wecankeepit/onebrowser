/**
 * Reverse image search, M29: the pages that carry a picture the caller holds.
 *
 * node2bio's row: `bing.com` and `yandex.com`, `params: { imageUrl }`, yielding
 * *"other accounts and pages carrying the same photo, from the subject's own
 * profile photo"*. The image URL is the caller's, taken from a profile page it
 * already holds; nothing here goes looking for one.
 *
 * **No `drive`, because none is needed.** Both hosts take the image address in
 * the query string, so the browser is sent to a URL and nothing is typed,
 * clicked or uploaded. `drive` is for a query the URL alone cannot run
 * (`EngineRecipe.drive`), and a recipe that types when it does not have to is
 * a recipe doing something nobody reviewed.
 *
 * ## Bing, measured 2026-09-29
 *
 * One navigation on `anon` to
 * `/images/search?view=detailv2&iss=sbi&q=imgurl:<the NASA logo on Wikimedia>`
 * answered **200 in 5.0 s** — and not at that address. Bing named the picture
 * and **redirected to a web search for the name it chose**:
 * `/search?q=Nasa&FORM=SBIESR`. That page holds two different things:
 *
 * - `#mmwebvsi`, **"Pages with this image"**: 8 anchors, each with an `m`
 *   attribute of JSON carrying the host page (`purl`), its title (`t`), its
 *   domain (`dm`), and a detail link whose `mediaurl` is the image as that page
 *   hosts it. These are the answer.
 * - ten ordinary web results for "Nasa". **These are not matches** and are
 *   never returned: they are pages about the name Bing guessed. For a logo the
 *   guess is right; for a person's photo a wrong guess would come back as rows
 *   about somebody else, which is the one failure this row cannot afford.
 *
 * The guess itself is kept, per row, as `extra.bingGuess` — labelled as what it
 * is, because a caller that reads it as an identification has been told
 * otherwise in the field name.
 *
 * **What is not yet known**, and is why an absent block fails rather than
 * reading as "no matches": only one Bing answer has been seen, and it had
 * matches. What Bing serves for an image it has never seen — no redirect, a
 * different layout, a sentence — has not been captured. So `sawContainer` is
 * the block itself, and a page without it is `parse_failed` until a capture
 * shows what "none" looks like. A loud failure that later turns out to be an
 * honest empty is cheap to relax; a silent empty that was really markup drift
 * is the defect this codebase keeps paying for.
 */
import {
  BadEngineRequest,
  registerEngine,
  type EngineRecipe,
  type EngineRequest,
  type EngineSnapshot,
  type EngineWall,
} from "./index.ts";

/**
 * The picture the weekly probe asks about: NASA's insignia on Wikimedia
 * Commons, an institution's mark that will still be there next year and is
 * nobody's business to read in a log.
 */
export const REVERSE_IMAGE_PROBE =
  "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e5/NASA_logo.svg/500px-NASA_logo.svg.png";

const MAX_IMAGE_URL = 2048;

/**
 * The one param, checked for what it is.
 *
 * An absolute http(s) address and nothing else. Credentials in it are refused
 * rather than stripped: a URL with a password in it was pasted from somewhere
 * it should not have been, and sending it on to Bing and Yandex would publish
 * it. The length cap is a guard on the query string both hosts will carry.
 */
export function validateImageParams(id: string, params: Readonly<Record<string, unknown>>): Record<string, string> {
  for (const key of Object.keys(params)) {
    if (key !== "imageUrl") {
      throw new BadEngineRequest(`${id} does not take a "${key}" param; it takes imageUrl`);
    }
  }
  const raw = params["imageUrl"];
  if (raw === undefined) throw new BadEngineRequest(`${id} needs an "imageUrl" param`);
  const text = String(raw).trim();
  if (text === "") throw new BadEngineRequest(`${id}'s "imageUrl" param is empty`);
  if (text.length > MAX_IMAGE_URL) {
    throw new BadEngineRequest(`${id}'s "imageUrl" is longer than ${MAX_IMAGE_URL} characters`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BadEngineRequest(`${id}'s "imageUrl" is not an absolute URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BadEngineRequest(`${id}'s "imageUrl" must be http or https, not ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BadEngineRequest(`${id}'s "imageUrl" carries credentials; send the address without them`);
  }
  return { imageUrl: url.toString() };
}

/**
 * The image behind a request. Empty params is the weekly prober — see
 * `probeParams`, which catches the refusal `validate` raises for its sentinel
 * key and passes `{}` — and it asks about the declared probe picture.
 */
function imageFrom(id: string, request: EngineRequest): string {
  if (Object.keys(request.params).length === 0) return REVERSE_IMAGE_PROBE;
  return validateImageParams(id, request.params)["imageUrl"]!;
}

const BING_PARSER = String.raw`(() => {
  const block = document.querySelector("#mmwebvsi");
  if (!block) return { sawContainer: false, results: [], candidates: 0 };

  function clean(text) { return (text || "").replace(/\s+/g, " ").trim(); }
  function httpOrNull(value) { return value && /^https?:\/\//.test(value) ? value : null; }

  // The name Bing chose for the picture, from the address it redirected to.
  // Kept as Bing's guess, never as an identification.
  let guess = null;
  try { guess = clean(new URL(location.href).searchParams.get("q")) || null; } catch (e) {}

  const anchors = Array.from(block.querySelectorAll("a[m]"));
  const results = [];
  const seen = {};
  anchors.forEach(function (a) {
    let m;
    try { m = JSON.parse(a.getAttribute("m")); } catch (e) { return; }
    const page = httpOrNull(m && m.purl);
    if (!page || seen[page]) return;
    const title = clean(m.t);
    if (!title) return;

    // The detail link's own parameters: the image as this page hosts it, and
    // its size. Absent ones are null, not guessed.
    let imageUrl = null, width = null, height = null;
    try {
      const detail = new URL(m.url || "", "https://www.bing.com");
      imageUrl = httpOrNull(detail.searchParams.get("mediaurl"));
      const w = parseInt(detail.searchParams.get("expw") || "", 10);
      const h = parseInt(detail.searchParams.get("exph") || "", 10);
      width = isFinite(w) ? w : null;
      height = isFinite(h) ? h : null;
    } catch (e) {}

    const img = a.querySelector("img");
    seen[page] = true;
    results.push({
      position: results.length + 1,
      url: page,
      title: title,
      snippet: "",
      publishedDate: null,
      extra: {
        domain: clean(m.dm) || null,
        imageUrl: imageUrl,
        thumbnail: httpOrNull(img && (img.getAttribute("src") || img.getAttribute("data-src"))),
        width: width,
        height: height,
        bingGuess: guess,
      },
    });
  });
  if (results.length > 0 || !block.querySelector(".iacfmit")) return { sawContainer: true, results: results, candidates: anchors.length };

  // Card BI1: Bing's newer layout, served from time to time (the same from 10 to 24 November, again on 15 and 22 December): the block keeps its id, but the
  // anchors' JSON holds no page address, title or domain (only ns, k, istk, url). They are in each .iacfmit: the title on .iacf_tt a[title], the page on
  // a.iacf_dm as Bing's redirect, bing.com/ck/a?...&u=a1<base64url>, whose u is the page's own address (decoded here, never opened), the domain as that
  // link's text, the thumbnail as before. Read only where the old layout gave nothing, and only on a page that shows the heading "Pages with this image":
  // a block with the same id and other content is not read, so it fails loudly (sawContainer false).
  const headed = Array.from(document.querySelectorAll(".vs_tab span, [role='heading'], h1, h2, h3")).some(function (e) { return clean(e.textContent) === "Pages with this image"; });
  const items = Array.from(block.querySelectorAll(".iacfmit"));
  if (!headed || items.length === 0) return { sawContainer: false, results: [], candidates: 0 };

  function pageOf(link) {
    if (!link) return null;
    let href = link.getAttribute("href") || "";
    let u = null;
    try { u = new URL(href, "https://www.bing.com/").searchParams.get("u"); } catch (e) { return null; }
    let address = null;
    if (u && /^a1[A-Za-z0-9_-]+$/.test(u)) {
      try {
        let b64 = u.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        while (b64.length % 4) b64 += "=";
        const bin = atob(b64);
        try { address = decodeURIComponent(Array.from(bin, function (c) { return "%" + ("0" + c.charCodeAt(0).toString(16)).slice(-2); }).join("")); } catch (e) { address = bin; }
      } catch (e) { return null; }
    } else if (!u) {
      address = href;
    }
    const ok = httpOrNull(address);
    if (!ok) return null;
    try {
      const host = new URL(ok).hostname.toLowerCase();
      if (host === "bing.com" || host.endsWith(".bing.com")) return null;
    } catch (e) { return null; }
    return ok;
  }

  items.forEach(function (item) {
    const link = item.querySelector("a.iacf_dm");
    const page = pageOf(link);
    if (!page || seen[page]) return;
    const titleLink = item.querySelector(".iacf_tt a[title]") || item.querySelector(".iacf_tt a");
    const title = clean(titleLink && (titleLink.getAttribute("title") || titleLink.textContent));
    if (!title) return;
    const img = item.querySelector(".mimg img");
    seen[page] = true;
    results.push({
      position: results.length + 1,
      url: page,
      title: title,
      snippet: "",
      publishedDate: null,
      extra: {
        domain: clean(link.textContent) || null,
        imageUrl: null,
        thumbnail: img ? (["src", "data-src", "data-src-hq"].map(function (n) { return httpOrNull(img.getAttribute(n)); }).filter(Boolean)[0] || null) : null,
        width: null,
        height: null,
        bingGuess: guess,
      },
    });
  });
  return { sawContainer: true, results: results, candidates: items.length };
})()`;

export const reverseImageBing: EngineRecipe = {
  id: "reverse_image_bing",
  engine: "reverse_image",
  profile: "anon",
  describe: "Bing visual search: the pages that carry the image at imageUrl",
  /**
   * node2bio's proposed Tier 1 cadence, 4 s and 20 an hour. `anon`'s
   * per-domain lever for bing.com (60 an hour) is the budget; this is the
   * runaway guard, and bing.com has no other recipe spending from it.
   */
  cadence: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  probe: REVERSE_IMAGE_PROBE,
  params: ["imageUrl"],
  derivesQuery: true,
  queryFor: (request) => imageFrom("reverse_image_bing", request),
  url(request) {
    const image = imageFrom("reverse_image_bing", request);
    return `https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:${encodeURIComponent(image)}`;
  },
  parser: BING_PARSER,
  /**
   * The block, not the page: the page is a web search either way, and waiting
   * for `#b_content` would call a page with no visual matches a success with
   * none — which, until an empty answer has been captured, is a guess.
   */
  waitFor: "#mmwebvsi",
  shell: "#b_content",
  validate: (params) => validateImageParams("reverse_image_bing", params),
};

registerEngine(reverseImageBing);

/**
 * ## Yandex, measured 2026-09-29
 *
 * One navigation on `anon` at 10:21, in a background tab through
 * `scripts/capture-page.mjs`, to `/images/search?rpt=imageview&url=<the same
 * insignia>`: **200 in 9.4 s**, no challenge, and — unlike Bing — at the address
 * it was given, with a `cbir_id` appended. A frontmost-application sampler ran
 * beside it: 697 samples, a daemon Chrome frontmost in none.
 *
 * The page holds **"Sites"** (`.CbirSites-Items`, 4 entries) and, separately,
 * 13 visually *similar* images (`.CbirSimilarList`). Only the first are pages
 * carrying this picture; similar images are other pictures, and for a person
 * they are other people. Each site entry carries:
 *
 * - the host page, twice (title link and domain link), with Yandex's own
 *   `utm_medium`/`utm_source` appended — stripped here, since they are Yandex
 *   tagging its referral and not part of the page's address;
 * - a thumbnail whose link is **the image as that page hosts it** — so
 *   `extra.imageUrl` is real on this row too — and a size mark, "753×562".
 *
 * Yandex's wall is SmartCaptcha, served at `/showcaptcha`; that address is a
 * challenge, recorded and stopped on, never worked.
 *
 * As with Bing, only an image Yandex recognised has been seen. A page without
 * the list is `parse_failed` until an empty answer has been captured.
 */
const YANDEX_PARSER = String.raw`(() => {
  const list = document.querySelector(".CbirSites-Items");
  if (!list) return { sawContainer: false, results: [], candidates: 0 };

  function clean(text) { return (text || "").replace(/\s+/g, " ").trim(); }
  function absolute(href) {
    if (!href) return null;
    try { return new URL(href, location.href).toString(); } catch (e) { return null; }
  }
  // Yandex tags the referral onto the page's address; the page's address is
  // what the caller asked for.
  function untagged(href) {
    const url = absolute(href);
    if (!url || !/^https?:/.test(url)) return null;
    const u = new URL(url);
    Array.from(u.searchParams.keys()).forEach(function (k) { if (/^utm_/.test(k)) u.searchParams.delete(k); });
    return u.toString();
  }

  const items = Array.from(list.querySelectorAll(".CbirSites-Item"));
  const results = [];
  const seen = {};
  items.forEach(function (item) {
    const link = item.querySelector(".CbirSites-ItemTitle a[href]");
    const page = untagged(link && link.getAttribute("href"));
    const title = clean(link && link.textContent);
    if (!page || !title || seen[page]) return;

    const thumbLink = item.querySelector(".CbirSites-ItemThumb a[href]");
    const img = item.querySelector(".CbirSites-ItemThumb img");
    const mark = clean(item.querySelector(".Thumb-Mark") && item.querySelector(".Thumb-Mark").textContent);
    const size = /^(\d+)\s*[×x]\s*(\d+)$/.exec(mark);
    const imageUrl = absolute(thumbLink && thumbLink.getAttribute("href"));
    const thumbnail = absolute(img && img.getAttribute("src"));
    const domain = clean(item.querySelector(".CbirSites-ItemDomain") && item.querySelector(".CbirSites-ItemDomain").textContent);

    seen[page] = true;
    results.push({
      position: results.length + 1,
      url: page,
      title: title,
      snippet: clean(item.querySelector(".CbirSites-ItemDescription") && item.querySelector(".CbirSites-ItemDescription").textContent),
      publishedDate: null,
      extra: {
        domain: domain || null,
        imageUrl: imageUrl && /^https?:/.test(imageUrl) ? imageUrl : null,
        thumbnail: thumbnail && /^https?:/.test(thumbnail) ? thumbnail : null,
        width: size ? parseInt(size[1], 10) : null,
        height: size ? parseInt(size[2], 10) : null,
        bingGuess: null,
      },
    });
  });
  return { sawContainer: true, results: results, candidates: items.length };
})()`;

/** SmartCaptcha is served at its own address, so the address says it. */
export function yandexWall(snapshot: EngineSnapshot): EngineWall | null {
  if (/\/showcaptcha\b/.test(snapshot.url) || /smartcaptcha|are you not a robot/i.test(snapshot.title)) {
    return { code: "challenge", message: "Yandex served SmartCaptcha", retryAfterSec: 900 };
  }
  return null;
}

export const reverseImageYandex: EngineRecipe = {
  id: "reverse_image_yandex",
  engine: "reverse_image",
  profile: "anon",
  describe: "Yandex image search: the sites that carry the image at imageUrl",
  /** As Bing: node2bio's proposed 4 s and 20 an hour, the only recipe on yandex.com. */
  cadence: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  probe: REVERSE_IMAGE_PROBE,
  params: ["imageUrl"],
  derivesQuery: true,
  queryFor: (request) => imageFrom("reverse_image_yandex", request),
  url(request) {
    const image = imageFrom("reverse_image_yandex", request);
    return `https://yandex.com/images/search?rpt=imageview&url=${encodeURIComponent(image)}`;
  },
  parser: YANDEX_PARSER,
  waitFor: ".CbirSites-Items",
  shell: "body",
  wall: yandexWall,
  validate: (params) => validateImageParams("reverse_image_yandex", params),
};

registerEngine(reverseImageYandex);
