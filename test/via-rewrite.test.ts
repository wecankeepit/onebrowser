/**
 * Rewriting a page so the reader's device never talks to the site.
 *
 * That is the whole safety property. A reference the rewriter misses is fetched
 * by the phone, from the phone's own address, without the session — which at
 * best fails and at worst tells the site a second device is reading.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { rewriteDocument, banner, type RewriteOptions } from "../src/via/rewrite.ts";

const BASE = "https://www.example.com/section/article";
const options: RewriteOptions = {
  base: BASE,
  profile: "pgcmls",
  fetchedAt: "2026-09-06T20:00:00Z",
  viaPrefix: "/via/pgcmls",
};

function rewrite(html: string, over: Partial<RewriteOptions> = {}) {
  const dom = new JSDOM(html, { url: BASE });
  rewriteDocument(dom.window.document, { ...options, ...over });
  return dom.window.document;
}

const target = (el: Element | null, attribute = "href") =>
  decodeURIComponent(
    (el?.getAttribute(attribute) ?? "").replace(/^.*\?url=/, "").replace(/&as=asset$/, ""),
  );

/** Marked as an asset, so the route fetches it rather than navigating to it. */
const isAsset = (el: Element | null, attribute = "src") =>
  (el?.getAttribute(attribute) ?? "").endsWith("&as=asset");

describe("every reference comes back through via", () => {
  it("rewrites links, images and forms", () => {
    const doc = rewrite(`
      <a id="a" href="/next">next</a>
      <img id="i" src="../pic.png">
      <form id="f" action="https://other.example.org/search"></form>
      <video id="v" poster="/poster.jpg"></video>
    `);
    expect(target(doc.getElementById("a"))).toBe("https://www.example.com/next");
    expect(target(doc.getElementById("i"), "src")).toBe("https://www.example.com/pic.png");
    expect(target(doc.getElementById("f"), "action")).toBe("https://other.example.org/search");
    expect(target(doc.getElementById("v"), "poster")).toBe("https://www.example.com/poster.jpg");
  });

  /**
   * A rewritten image comes back to the same route. Unmarked it would open a
   * page in the profile and spend a pacing slot — for one image.
   */
  it("marks assets so they are fetched rather than navigated to", () => {
    const doc = rewrite(`
      <a id="a" href="/next">next</a>
      <img id="i" src="/pic.png">
      <link id="css" rel="stylesheet" href="/style.css">
      <video id="v" poster="/p.jpg"></video>
    `);
    expect(isAsset(doc.getElementById("i"))).toBe(true);
    expect(isAsset(doc.getElementById("v"), "poster")).toBe(true);
    // Same attribute name, different element: a stylesheet is an asset and a
    // link is a link.
    expect(isAsset(doc.getElementById("css"), "href")).toBe(true);
    expect(isAsset(doc.getElementById("a"), "href")).toBe(false);
  });

  it("rewrites every candidate in a srcset, not just the first", () => {
    const doc = rewrite(`<img id="i" srcset="/a.png 1x, /b.png 2x, /c.png 3x">`);
    const srcset = doc.getElementById("i")!.getAttribute("srcset")!;
    expect(srcset.split(",")).toHaveLength(3);
    for (const candidate of srcset.split(",")) {
      expect(candidate.trim().startsWith("/via/pgcmls?url=")).toBe(true);
      // Every candidate is an image, so every candidate is an asset.
      expect(candidate).toContain("&as=asset");
    }
    // And the descriptors survive, or the phone picks the wrong image.
    expect(srcset).toContain(" 2x");
    expect(srcset).toContain(" 3x");
  });

  it("keeps the profile in every rewritten URL", () => {
    const doc = rewrite(`<a id="a" href="/x">x</a>`, {
      profile: "tapesearch",
      viaPrefix: "/via/tapesearch",
    });
    expect(doc.getElementById("a")!.getAttribute("href")).toContain("/via/tapesearch?");
  });

  it("leaves alone what has nowhere to go", () => {
    const doc = rewrite(`
      <a id="frag" href="#section">jump</a>
      <a id="mail" href="mailto:someone@example.com">mail</a>
      <a id="tel" href="tel:+15551234">call</a>
      <img id="inline" src="data:image/gif;base64,R0lGOD">
    `);
    expect(doc.getElementById("frag")!.getAttribute("href")).toBe("#section");
    expect(doc.getElementById("mail")!.getAttribute("href")).toBe("mailto:someone@example.com");
    expect(doc.getElementById("tel")!.getAttribute("href")).toBe("tel:+15551234");
    expect(doc.getElementById("inline")!.getAttribute("src")).toContain("data:image/gif");
  });

  /**
   * A <base> is the one tag that can undo the whole pass: every relative URL
   * on the page would resolve against it in the reader's browser instead.
   */
  it("removes a base tag, which would undo every rewrite", () => {
    const doc = rewrite(`<base href="https://cdn.example.com/"><a id="a" href="/x">x</a>`);
    expect(doc.querySelector("base")).toBeNull();
    expect(target(doc.getElementById("a"))).toBe("https://www.example.com/x");
  });
});

describe("nothing the site sent executes on the reader's device", () => {
  it("removes scripts, inline and external", () => {
    const doc = rewrite(`
      <script>window.x = 1</script>
      <script src="/app.js"></script>
      <p id="p">text</p>
    `);
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(doc.getElementById("p")).not.toBeNull();
  });

  it("removes inline handlers, which are scripts wearing a different hat", () => {
    const doc = rewrite(`<button id="b" onclick="steal()" onmouseover="also()">go</button>`);
    const button = doc.getElementById("b")!;
    expect(button.getAttribute("onclick")).toBeNull();
    expect(button.getAttribute("onmouseover")).toBeNull();
  });

  it("removes a meta refresh, which navigates without being asked", () => {
    const doc = rewrite(`<meta http-equiv="refresh" content="0;url=https://elsewhere.example/">`);
    expect(doc.querySelector('meta[http-equiv="refresh" i]')).toBeNull();
  });
});

describe("the banner", () => {
  it("names the profile, the time, and both ways out", () => {
    const html = banner(options, BASE);
    expect(html).toContain("pgcmls");
    expect(html).toContain("2026-09-06T20:00:00Z");
    expect(html).toContain("open directly");
    expect(html).toContain("/ui/live/pgcmls");
    // The page it came from, so "open directly" actually goes there.
    expect(html).toContain(BASE);
  });

  it("escapes what it puts in, because a page title is the site's text", () => {
    const html = banner({ ...options, profile: '"><script>x</script>' }, BASE);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

/**
 * The window shade, 9 October 2026: on the owner's phone the toolbar wrapped
 * to seven lines and, sticky, left the page half the screen. It is a native
 * <details> now, closed on every width, with no script.
 */
describe("the banner as a window shade", () => {
  const shade = (over: Partial<RewriteOptions> = {}) => {
    const doc = new JSDOM(banner({ ...options, ...over }, BASE)).window.document;
    const details = doc.getElementById("onebrowser-via-banner") as HTMLDetailsElement;
    const summary = details.querySelector(":scope > summary")!;
    return { doc, details, summary };
  };

  it("is closed by default, and one summary line names the profile and the view", () => {
    const { details, summary } = shade();
    expect(details.tagName).toBe("DETAILS");
    expect(details.open).toBe(false);
    expect(details.hasAttribute("open")).toBe(false);
    expect(summary.textContent).toBe("via pgcmls · full page ▸");
    expect(shade({ view: "reader" }).summary.textContent).toBe("via pgcmls · reader view ▸");
  });

  it("is a tap target a thumb can hit, and stays at the top while it is shut", () => {
    const { details, summary } = shade();
    expect(summary.getAttribute("style")).toContain("min-height:44px");
    expect(summary.getAttribute("style")).toContain("white-space:nowrap");
    expect(details.getAttribute("style")).toContain("position:sticky");
    expect(details.getAttribute("style")).toContain("all:initial");
  });

  it("marks a note on the summary line, and says it in full inside", () => {
    const note = "the reader view found too little on this page, so this is the full page";
    const { details, summary } = shade({ note });
    expect(summary.textContent).toBe("via pgcmls · full page · note ▸");
    expect(summary.textContent).not.toContain(note);
    expect(details.textContent).toContain(note);
    expect(shade().summary.textContent).not.toContain("note");
  });

  it("holds exactly what the toolbar held, behind the summary", () => {
    const { details, summary } = shade({ mode: "via" });
    const inside = [...details.children].filter((child) => child !== summary);
    expect(inside).toHaveLength(1);
    const body = inside[0]!;
    expect(body.textContent).toContain("2026-09-06T20:00:00Z");
    expect(body.querySelector(`a[href="${BASE}"]`)!.textContent).toBe("open directly");
    expect(body.querySelector('a[href="/ui/live/pgcmls"]')!.textContent).toBe("open in live view");
    expect(body.querySelector('a[href*="view=reader"]')!.textContent).toBe("reader view");
    expect(body.querySelector('form[action="/via/mode"] button')!.textContent).toBe("leave reading mode");
    expect(body.querySelector('form[action="/via"] input[name="url"]')).not.toBeNull();
    expect(body.querySelector('form[action="/via"] button')!.textContent).toBe("Go");
  });

  it("opens and shuts with no script", () => {
    const { doc, details } = shade();
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    for (const element of doc.querySelectorAll("*")) {
      for (const attribute of element.getAttributeNames()) expect(attribute.startsWith("on"), attribute).toBe(false);
    }
    expect(details.outerHTML).not.toContain("javascript:");
  });
});

/**
 * Entering and leaving reading mode in one gesture.
 *
 * The owner asked for this because leaving meant pressing "open directly" on
 * every page. It is per device rather than per request for the same reason: one
 * switch out, and browsing is ordinary until they switch back.
 */
describe("direct mode", () => {
  const direct = (html: string) => rewrite(html, { mode: "direct" });

  it("writes real links, so following one leaves", () => {
    const doc = direct(`<a id="a" href="/next">next</a>`);
    expect(doc.getElementById("a")!.getAttribute("href")).toBe("https://www.example.com/next");
  });

  /**
   * Assets keep coming through the proxy either way. They are fetched with the
   * profile's session, and a reader's own browser would be asked to log in for
   * half of them — a page that renders as a column of broken images is not
   * "ordinary browsing".
   */
  it("still routes assets through via, or the page does not render", () => {
    const doc = direct(`<img id="i" src="/pic.png"><link id="c" rel="stylesheet" href="/s.css">`);
    expect(doc.getElementById("i")!.getAttribute("src")).toContain("/via/pgcmls?url=");
    expect(doc.getElementById("i")!.getAttribute("src")).toContain("as=asset");
    expect(doc.getElementById("c")!.getAttribute("href")).toContain("as=asset");
  });

  it("leaves via mode exactly as it was", () => {
    const doc = rewrite(`<a id="a" href="/next">next</a><img id="i" src="/p.png">`);
    expect(doc.getElementById("a")!.getAttribute("href")).toContain("/via/pgcmls?url=");
    expect(doc.getElementById("i")!.getAttribute("src")).toContain("as=asset");
  });

  it("still runs nothing, whichever mode it is in", () => {
    const doc = direct(`<script>x()</script><button id="b" onclick="y()">go</button>`);
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(doc.getElementById("b")!.getAttribute("onclick")).toBeNull();
  });
});

describe("the banner's switch", () => {
  it("says which mode it is in and offers the other one", () => {
    const inVia = banner({ ...options, mode: "via" }, BASE);
    expect(inVia).toContain("<strong>via</strong>");
    expect(inVia).toContain('value="direct"');
    expect(inVia).toContain("leave reading mode");

    const inDirect = banner({ ...options, mode: "direct" }, BASE);
    expect(inDirect).toContain("<strong>direct</strong>");
    expect(inDirect).toContain('value="via"');
    expect(inDirect).toContain("back to reading mode");
  });

  /**
   * A form, not a script. Nothing on a via page runs, and an exception made for
   * our own markup is still an exception — the next person to read this would
   * reasonably conclude scripts are allowed here.
   */
  it("is a form, because nothing on a via page runs", () => {
    const html = banner({ ...options, mode: "via" }, BASE);
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/via/mode"');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
  });
});

/**
 * The address field, because the installed app has no address bar.
 *
 * Added to a home screen, the via app is a browser with no way to type a URL —
 * every page has to be arrived at from somewhere else. This is what makes it
 * self-contained.
 */
describe("the banner's address field", () => {
  const options: RewriteOptions = {
    profile: "pgcmls",
    fetchedAt: "2026-09-07T22:30:00.000Z",
    viaPrefix: "/via/pgcmls",
    mode: "via",
    base: "https://example.com/x",
  };

  it("offers somewhere to type a URL", () => {
    const html = banner(options, "https://example.com/x");
    expect(html).toContain('name="url"');
    expect(html).toContain('type="url"');
    expect(html).toContain(">Go</button>");
  });

  /**
   * Same-origin GET, so it arrives as `Sec-Fetch-Site: same-origin` and is
   * fetched without the confirm step a foreign link gets.
   */
  it("submits to the fetching route on this origin", () => {
    expect(banner(options, "https://example.com/x")).toContain('action="/via"');
  });

  /** Nothing on a via page runs, and our own markup is not an exception. */
  it("is a form, with no script anywhere in the banner", () => {
    const html = banner(options, "https://example.com/x");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
  });

  it("still carries the mode switch beside it", () => {
    expect(banner(options, "https://example.com/x")).toContain('action="/via/mode"');
  });
});

/**
 * 9 October 2026: a Baltimore Banner article reached the tablet with a broken
 * lead image. Its <picture> sources were the site's resizer, whose URLs carry
 * `focal=x,y` and an `auth` signature; splitting the srcset on every comma cut
 * each URL at the focal point, the resizer refused it, and the asset route
 * answered 502.
 */
describe("images as the reader's device needs them", () => {
  const RESIZED = "https://www.example.com/resizer/v2/ABC.jpg?auth=deadbeef&width=750&focal=1012,560&quality=80";

  it("keeps a comma inside a srcset URL, and still splits the candidates", () => {
    const doc = rewrite(
      `<picture><source id="s" srcset="${RESIZED} 750w, /small.jpg 320w"></picture>` +
        `<img id="i" srcset="/a,b.png 1x,/c.png 2x">`,
    );
    const sourceSet = doc.getElementById("s")!.getAttribute("srcset")!;
    const candidates = sourceSet.split(/,\s+(?=\/via)/);
    expect(candidates).toHaveLength(2);
    expect(decodeURIComponent(candidates[0]!.replace(/^.*\?url=/, "").replace(/&as=asset.*$/, ""))).toBe(RESIZED);
    expect(candidates[0]).toMatch(/ 750w$/);
    const imgSet = doc.getElementById("i")!.getAttribute("srcset")!;
    expect(decodeURIComponent(imgSet)).toContain("https://www.example.com/a,b.png");
    expect(imgSet).toContain(" 2x");
  });

  it("promotes data-src and data-srcset over a placeholder, and leaves a real src alone", () => {
    const doc = rewrite(
      `<img id="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/real.jpg" data-srcset="/real.jpg 1x, /real2.jpg 2x">` +
        `<img id="empty" data-src="/empty.jpg">` +
        `<img id="real" src="/kept.jpg" data-src="/other.jpg">` +
        `<picture><source id="ps" data-srcset="/p.jpg 1x"></picture>`,
    );
    expect(target(doc.getElementById("lazy"), "src")).toBe("https://www.example.com/real.jpg");
    expect(isAsset(doc.getElementById("lazy"))).toBe(true);
    expect(decodeURIComponent(doc.getElementById("lazy")!.getAttribute("srcset")!)).toContain("https://www.example.com/real2.jpg");
    expect(target(doc.getElementById("empty"), "src")).toBe("https://www.example.com/empty.jpg");
    expect(target(doc.getElementById("real"), "src")).toBe("https://www.example.com/kept.jpg");
    expect(decodeURIComponent(doc.getElementById("ps")!.getAttribute("srcset")!)).toContain("https://www.example.com/p.jpg");
  });

  it("prefers what Chrome showed, currentSrc, over a placeholder src", () => {
    const dom = new JSDOM(`<img id="c" src="">`, { url: BASE });
    Object.defineProperty(dom.window.document.getElementById("c")!, "currentSrc", { value: "https://cdn.example.com/shown.jpg" });
    rewriteDocument(dom.window.document, options);
    expect(target(dom.window.document.getElementById("c"), "src")).toBe("https://cdn.example.com/shown.jpg");
  });

  it("drops loading, crossorigin and referrerpolicy, so each image comes once with the reader's cookie", () => {
    const doc = rewrite(
      `<picture loading="lazy"><source id="s" srcset="/a.jpg" crossorigin="anonymous"></picture>` +
        `<img id="i" src="/b.jpg" loading="lazy" crossorigin="anonymous" referrerpolicy="no-referrer">`,
    );
    for (const id of ["s", "i"]) {
      for (const attribute of ["loading", "crossorigin", "referrerpolicy"]) {
        expect(doc.getElementById(id)!.hasAttribute(attribute), `${id} ${attribute}`).toBe(false);
      }
    }
  });
});
