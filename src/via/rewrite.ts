/**
 * Turning a page the mini fetched into a page the owner's phone can read,
 * plan section 14 (M11).
 *
 * Every URL in the document is rewritten to come back through `/via/`, so a
 * link goes to the next via page rather than out to the site directly — which
 * would be fetched by the phone, without the session, and would ask for a
 * login. Scripts are removed: nothing the site sent executes on the reader's
 * device, which is most of what makes this safe to point at anything.
 *
 * Done as a DOM pass rather than with regular expressions. HTML is not a
 * regular language, and a rewriter that misses one attribute leaks a direct
 * request to the site from the reader's own address.
 */

export interface RewriteOptions {
  /** The page's own URL, so relative references resolve. */
  base: string;
  profile: string;
  /**
   * `/via/<profile>` — see docs/api.md for why the query form. A string rather
   * than a function because this whole options object is serialised into the
   * page: `rewriteDocument` runs inside Chrome, on the rendered DOM, which is
   * what the plan asks for and is also the only place jsdom is not needed.
   */
  viaPrefix: string;
  fetchedAt: string;
  /**
   * How this device wants links written.
   *
   * `via` sends every link back through the proxy, so following one stays
   * inside the session and the reader's browser never talks to the site.
   * `direct` writes the real URLs, so one switch exits and browsing is ordinary
   * again — assets still come through the proxy, or the page would not render
   * for a reader who is not signed in to the site.
   *
   * The owner asked for this because leaving meant clicking "open directly"
   * on every page. It is a per-device setting rather than a per-request one for
   * the same reason.
   */
  mode?: "via" | "direct" | "split";
  /**
   * Which view this page is, M36: the mirror (absent) or the reader view. In
   * the reader view a link is written with `&view=reader`, so following one
   * stays in reader; the toolbar offers the other view either way.
   */
  view?: "mirror" | "reader";
  /** A line for the toolbar, M36: why a reader view asked for came back as the full page. */
  note?: string;
  /**
   * Split-DNS mode only: the domains the daemon is authoritative for.
   *
   * Under split DNS the phone's resolver already sends these names here, so a
   * link to one needs no rewriting at all — it is the site's own URL and it
   * arrives at the front. Everything else is out of scope, and its assets are
   * proxied through a path on the *current* name rather than through the
   * onebrowser origin, so a page keeps one origin and its own cookies.
   */
  inScope?: readonly string[];
  /** Strip scripts. Only a test turns this off. */
  stripScripts?: boolean;
}

/**
 * Is this URL's host one the split DNS answers for?
 *
 * Same rule as everywhere else in M15: the domain, or something under it, and
 * emphatically not a name that merely ends with the same letters.
 */
export function inScopeHost(url: string, domains: readonly string[]): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

/**
 * The banner, plan section 14: which client fetched this, when, and the two
 * ways out. Inline styles because the page's own stylesheet is the site's and
 * cannot be trusted to leave this alone.
 *
 * A window shade, 9 October 2026: on the owner's phone the toolbar wrapped
 * to seven lines and, being sticky, left the page the lower half of the
 * screen. It is a native `<details>`, closed on every width (a width rule
 * would need a script, and nothing on a via page runs): one summary line at
 * least 44 px tall, and a tap opens exactly what the toolbar always held.
 * Sticky is on the `<details>`, since a sticky summary would stick only within
 * its own parent; closed, that box is the summary line.
 */
export function banner(options: RewriteOptions, pageUrl: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const style =
    "all:initial;display:block;font:14px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;" +
    "background:#111;color:#eee;position:sticky;top:0;z-index:2147483647;";
  const summaryStyle =
    "all:initial;display:block;box-sizing:border-box;min-height:44px;padding:0 14px;" +
    "font:inherit;line-height:44px;color:inherit;cursor:pointer;white-space:nowrap;overflow:hidden;" +
    "text-overflow:ellipsis;user-select:none;-webkit-user-select:none;";
  const contentsStyle = "display:block;padding:0 14px 10px;";
  const link = "color:#8ab4f8;text-decoration:underline;margin-left:14px;";
  const button =
    "font:inherit;margin-left:14px;padding:2px 8px;background:#333;color:#eee;" +
    "border:1px solid #555;border-radius:4px;cursor:pointer;";

  const mode = options.mode === "direct" ? "direct" : options.mode === "split" ? "split" : "via";
  const next = mode === "via" ? "direct" : "via";

  /**
   * A form rather than a script. Nothing on a via page runs, and that has to
   * stay true of the banner too — an exception made for our own markup is
   * still an exception, and the next person to read this would reasonably
   * conclude scripts are allowed here.
   */
  const rewritten = options.mode === "via" || options.mode === undefined ? `${options.viaPrefix}?url=` : "";
  const switcher =
    `<form method="post" action="/via/mode" style="all:initial;display:inline;">` +
    `<input type="hidden" name="mode" value="${next}">` +
    `<input type="hidden" name="return" value="${escape(rewritten + (rewritten ? encodeURIComponent(pageUrl) : ""))}">` +
    `<button type="submit" style="${button}">` +
    (next === "direct" ? "leave reading mode" : "back to reading mode") +
    `</button></form>`;

  /**
   * An address bar, because the installed app does not have one.
   *
   * Added to a home screen, the via app is a browser with no way to type a
   * URL — every page has to be arrived at from somewhere else. This is the
   * field that makes it self-contained. Same-origin GET, so it arrives as
   * `Sec-Fetch-Site: same-origin` and is fetched without a confirm step, and
   * the profile is left to the resolver rather than guessed here.
   *
   * A form, like the mode switch, for the same reason: nothing on a via page
   * runs, and an exception made for our own markup is still an exception.
   */
  const field =
    "font:inherit;margin-left:14px;padding:2px 6px;min-width:14rem;background:#000;" +
    "color:#eee;border:1px solid #555;border-radius:4px;";
  const address =
    `<form method="get" action="/via" style="all:initial;display:inline;">` +
    `<input name="url" type="url" inputmode="url" placeholder="https://…" required ` +
    `autocomplete="off" autocapitalize="off" spellcheck="false" style="${field}">` +
    `<button type="submit" style="${button}">Go</button></form>`;

  /**
   * The other view of this page, M36: "reader view" on the mirror, "full page"
   * on the reader. A plain link to the same address with or without
   * `view=reader`; the device's via/direct mode is not touched.
   */
  const thisPage = `${options.viaPrefix}?url=${encodeURIComponent(pageUrl)}`;
  const otherView =
    options.view === "reader"
      ? `<a style="${link}" href="${escape(thisPage)}">full page</a>`
      : `<a style="${link}" href="${escape(`${thisPage}&view=reader`)}">reader view</a>`;
  const note = options.note ? `<span style="margin-left:14px;color:#f2c94c;">${escape(options.note)}</span>` : "";
  // The shade's one line: the profile and the view, and that a note waits inside.
  const summary =
    `<summary style="${summaryStyle}">via <strong>${escape(options.profile)}</strong> · ` +
    (options.view === "reader" ? "reader view" : "full page") +
    (options.note ? ` · <span style="color:#f2c94c;">note</span>` : "") +
    ` ▸</summary>`;

  return (
    `<details id="onebrowser-via-banner" style="${style}">` +
    summary +
    `<div style="${contentsStyle}">` +
    `<span>via <strong>${escape(options.profile)}</strong> · ${escape(options.fetchedAt)} · ` +
    `<strong>${mode}</strong></span>` +
    `<a style="${link}" href="${escape(pageUrl)}" rel="noreferrer noopener">open directly</a>` +
    otherView +
    `<a style="${link}" href="/ui/live/${encodeURIComponent(options.profile)}">open in live view</a>` +
    note +
    switcher +
    address +
    `</div></details>`
  );
}

/**
 * Rewrite one document. `doc` is a DOM Document — jsdom in tests, the browser's
 * own in production, since the snapshot is taken from the live page.
 */
export function rewriteDocument(doc: Document, options: RewriteOptions): void {
  // Declared inside, because this function is serialised into the page and
  // cannot reach anything at module scope.
  const URL_ATTRIBUTES = ["href", "src", "poster", "data-src", "action"];

  /**
   * Assets are marked, because they must not become navigations.
   *
   * A rewritten `<img src>` is fetched by the reader's browser and comes back
   * to the same route. Without this it would open a page in the profile, spend
   * a pacing slot, and cost a full render — for one image. Marked, the route
   * fetches it with the profile's cookies and no navigation at all, which is
   * what the plan asks for.
   *
   * An `<a href>` is a link and stays a navigation; a `<link rel=stylesheet
   * href>` is an asset even though the attribute is the same, so the decision
   * is made from the element rather than from the attribute name.
   */
  const isAsset = (element: Element, attribute: string): boolean => {
    const tag = element.tagName.toLowerCase();
    if (attribute === "src" || attribute === "poster" || attribute === "data-src") return true;
    if (attribute === "href" && (tag === "link" || tag === "image" || tag === "use")) return true;
    return false;
  };

  /**
   * Under split DNS the page is served under the site's own name, so most URLs
   * are already right: the phone's resolver sends them back here. Only what
   * lies outside the answered domains needs redirecting, and it goes to a path
   * on *this* name rather than to the onebrowser origin, so the page keeps one
   * origin and the browser keeps its cookies for it.
   */
  const splitHref = (url: string, asset: boolean): string => {
    const scope = options.inScope ?? [];
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return url;
    }
    const inside = scope.some((domain) => host === domain || host.endsWith(`.${domain}`));
    if (inside) return url;
    // Out of scope. A link there is left alone — following it leaves the
    // daemon's world, which is the honest thing for a name it does not serve —
    // but an asset has to render, so it comes back through this name.
    if (!asset) return url;
    return `/__onebrowser/asset?url=${encodeURIComponent(url)}`;
  };

  const viaHref = (url: string, asset = false) => {
    if (options.mode === "split") return splitHref(url, asset);
    // In direct mode a link is just a link. Assets keep coming through the
    // proxy either way: they are fetched with the profile's session, and a
    // reader's own browser would be asked to log in for half of them.
    if (options.mode === "direct" && !asset) return url;
    return `${options.viaPrefix}?url=${encodeURIComponent(url)}${asset ? "&as=asset" : options.view === "reader" ? "&view=reader" : ""}`;
  };

  const resolve = (value: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed) return null;
    // Fragments stay where they are; they never leave the page.
    if (trimmed.startsWith("#")) return null;
    // A data: or blob: reference is already inline and has nowhere to go.
    if (/^(data|blob|about|javascript|mailto|tel|sms):/i.test(trimmed)) return null;
    try {
      return new URL(trimmed, options.base).toString();
    } catch {
      return null;
    }
  };

  /**
   * The second line: the route's content-security-policy is what stops a script
   * on a via page, and this takes away what would have been one.
   */
  const ADDRESSES = [
    "href", "src", "action", "data", "poster", "data-src", "background", "ping", "cite",
    "longdesc", "codebase", "manifest", "icon", "lowsrc", "dynsrc",
  ];
  // An SVG animation writes an address into the element it moves.
  const ANIMATED = ["values", "to", "from", "by"];
  const runs = (value: string): boolean =>
    // A browser drops tabs and line breaks inside the word, and blanks before it.
    /(^|;)javascript:/i.test(value.replace(/[\u0000-\u0020]/g, ""));
  const disarm = (root: Document | DocumentFragment) => {
    // A meta refresh is a navigation the reader did not ask for.
    for (const element of [...root.querySelectorAll('script, embed, applet, meta[http-equiv="refresh" i]')]) {
      element.remove();
    }
    // Innermost first, keeping what an <object> shows when it cannot load.
    for (const object of [...root.querySelectorAll("object")].reverse()) {
      for (const param of [...object.querySelectorAll(":scope > param")]) param.remove();
      object.replaceWith(...object.childNodes);
    }
    for (const element of [...root.querySelectorAll("*")]) {
      const animation = /^(animate|set)/i.test(element.localName);
      for (const attribute of [...element.attributes]) {
        const name = attribute.localName.toLowerCase();
        // Inline handlers are scripts wearing a different hat, and srcdoc is a whole page of them.
        const gone =
          name.startsWith("on") ||
          name === "srcdoc" ||
          name === "formaction" ||
          ((ADDRESSES.includes(name) || (animation && ANIMATED.includes(name))) && runs(attribute.value));
        if (gone) element.removeAttributeNode(attribute);
      }
    }
    for (const template of [...root.querySelectorAll("template")]) {
      const content = (template as HTMLTemplateElement).content;
      if (!content) continue;
      disarm(content);
      for (const base of [...content.querySelectorAll("base")]) base.remove();
    }
  };
  if (options.stripScripts !== false) disarm(doc);

  /**
   * A srcset as the HTML spec reads it, 9 October 2026: a URL is a run of
   * non-whitespace, and the comma that separates candidates is the one after a
   * candidate's descriptors (or a URL's own trailing comma). Splitting on every
   * comma cut The Baltimore Banner's resizer URLs at `focal=x,y`, which broke
   * their `auth` signature: the resizer refused, the asset route answered 502,
   * and the tablet, choosing a <picture> source, showed a broken lead image.
   */
  const parseSrcset = (value: string): Array<{ url: string; descriptors: string }> => {
    const candidates: Array<{ url: string; descriptors: string }> = [];
    let at = 0;
    while (at < value.length) {
      while (at < value.length && /[\s,]/.test(value[at]!)) at += 1;
      if (at >= value.length) break;
      let end = at;
      while (end < value.length && !/\s/.test(value[end]!)) end += 1;
      let url = value.slice(at, end);
      at = end;
      let descriptors = "";
      if (url.endsWith(",")) {
        url = url.replace(/,+$/, "");
      } else {
        let depth = 0;
        const start = at;
        while (at < value.length) {
          const ch = value[at]!;
          if (ch === "(") depth += 1;
          else if (ch === ")") depth = Math.max(0, depth - 1);
          else if (ch === "," && depth === 0) break;
          at += 1;
        }
        descriptors = value.slice(start, at).trim();
        at += 1;
      }
      if (url) candidates.push({ url, descriptors });
    }
    return candidates;
  };

  /**
   * An image as Chrome showed it, 9 October 2026. A lazy page leaves `src` a
   * placeholder (empty, or a tiny inline gif) and the real address in
   * `data-src` / `data-srcset` or only in what Chrome chose (`currentSrc`).
   * The reader's device runs none of the page's scripts, so the real address
   * has to be in `src` and `srcset` before the rewrite below routes them.
   * `loading`, `crossorigin` and `referrerpolicy` go: each image is fetched
   * once, eagerly, from this daemon, with the reader's cookie.
   */
  const placeholder = (src: string | null): boolean =>
    !src || !src.trim() || (/^data:/i.test(src.trim()) && src.trim().length < 512);
  for (const img of [...doc.querySelectorAll("img")] as HTMLImageElement[]) {
    const current = typeof img.currentSrc === "string" ? img.currentSrc : "";
    if (/^https?:/i.test(current) && placeholder(img.getAttribute("src"))) img.setAttribute("src", current);
    const dataSrc = img.getAttribute("data-src");
    if (dataSrc && placeholder(img.getAttribute("src"))) img.setAttribute("src", dataSrc);
    const dataSrcset = img.getAttribute("data-srcset");
    if (dataSrcset && !img.getAttribute("srcset")) img.setAttribute("srcset", dataSrcset);
  }
  for (const source of [...doc.querySelectorAll("picture source")]) {
    const dataSrcset = source.getAttribute("data-srcset");
    if (dataSrcset && !source.getAttribute("srcset")) source.setAttribute("srcset", dataSrcset);
  }
  for (const media of [...doc.querySelectorAll("img, source, picture")]) {
    for (const attribute of ["loading", "crossorigin", "referrerpolicy"]) media.removeAttribute(attribute);
  }

  for (const element of [...doc.querySelectorAll("*")]) {
    for (const name of URL_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value === null) continue;
      const absolute = resolve(value);
      if (!absolute) continue;
      element.setAttribute(name, viaHref(absolute, isAsset(element, name)));
    }

    // srcset is a list, and missing it leaves a phone fetching images directly.
    const srcset = element.getAttribute("srcset");
    if (srcset) {
      element.setAttribute(
        "srcset",
        parseSrcset(srcset)
          .map(({ url, descriptors }) => {
            const absolute = resolve(url);
            // Every srcset candidate is an image.
            const ref = absolute ? viaHref(absolute, true) : url;
            return descriptors ? `${ref} ${descriptors}` : ref;
          })
          .join(", "),
      );
    }
  }

  // A <base> left in place would undo every rewrite above.
  for (const base of [...doc.querySelectorAll("base")]) base.remove();
}
