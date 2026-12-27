/**
 * Card AB1b (plan: AB1 design read of 22 December 2026): the read-only probe of a lending item, through the `iarchive` profile once the owner has signed it
 * in by the owner's own hand. `scripts/ia-probe.mjs` drives the browser; what it asks the page, and what it keeps of the answer, is here so that it is tested
 * on a fixture page and not for the first time on the owner's account.
 *
 * What the probe is for (the questions the design read could not answer without a signed-in profile): whether the reader shows the owner signed in; what
 * the loan buttons say (names only); whether a borrowed page's `.BRtextLayer` is filled; whether `/fulltext/inside.php` answers without a loan; and
 * whether a page turn is a navigation. **Without `--loan` it never borrows**: it clicks nothing but the reader's own search control, and `safeToClick` refuses by
 * name every control that could take, renew, return, join a waiting list, download, or sign anything. The loan is its own step (`src/iarchive/loan.ts`, Card AB1b2).
 *
 * What it keeps: structure and labels, never a page. At most `TEXT_BUDGET` characters of page text in all of a sample, no account name, no address,
 * no cookie, no link's query string. Everything it writes goes to a folder outside the repository; fixtures are made from it by a later reading.
 */

import { ARCHIVE_PAUSE_MS, RETRY_AFTER_CAP_MS, retryAfterMs } from "../home-archive/index.ts";

/** The most page text any sample may carry (the manager's figure). */
export const TEXT_BUDGET = 200;

/**
 * How long the home-archive budget should be stopped after a 429 the probe saw, in seconds: the Archive's `Retry-After` where it asks for more than the
 * hour, the hour otherwise, at most a day (the same rule as `HomeArchive.told`). The probe only reports it: the daemon's own watch stops the budget at
 * the next page load it sees, and nothing on archive.org runs after a 429 until the time has passed.
 */
export function stopSeconds(retryAfterHeader: string | undefined | null, now: number): number {
  const asked = retryAfterMs(retryAfterHeader, now) ?? 0;
  return Math.ceil(Math.max(ARCHIVE_PAUSE_MS, Math.min(asked, RETRY_AFTER_CAP_MS)) / 1000);
}

/** A control's label that may be clicked: the reader's search control, and nothing else. */
export function safeToClick(label: string): boolean {
  const text = label.trim().toLowerCase();
  if (text === "" || text.length > 80) return false;
  if (/(borrow|return|loan|waitlist|wait list|join|renew|download|read\s*now|log\s*in|log\s*out|sign|donate|delete|remove|upload|share|flag|report|favorite|review)/.test(text)) return false;
  return /\bsearch\b/.test(text);
}

/** Emails, `@handles` and long hex/uuid strings out of a string that is about to be kept. */
export function scrubText(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(/(^|[\s"'(/])@[A-Za-z0-9_.-]+/g, "$1<handle>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b[0-9a-f]{32,}\b/gi, "<hex>");
}

/** What the page said of a search-inside call, reduced to structure: the status, the keys, how many matches, and a few characters of the first. */
export function summariseSearch(status: number, body: string): Record<string, unknown> {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { status, json: false, bytes: body.length, head: scrubText(body.replace(/\s+/g, " ").slice(0, 80)) };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { status, json: true, shape: Array.isArray(json) ? "array" : typeof json };
  const record = json as Record<string, unknown>;
  const matches = Array.isArray(record["matches"]) ? (record["matches"] as unknown[]) : null;
  const first = matches && matches.length > 0 && matches[0] && typeof matches[0] === "object" ? (matches[0] as Record<string, unknown>) : null;
  const par = first && Array.isArray(first["par"]) ? (first["par"] as unknown[]) : [];
  const firstPar = par[0] && typeof par[0] === "object" ? (par[0] as Record<string, unknown>) : null;
  return {
    status,
    json: true,
    keys: Object.keys(record).sort(),
    ...(typeof record["error"] === "string" ? { error: scrubText(String(record["error"]).slice(0, 120)) } : {}),
    matches: matches ? matches.length : null,
    ...(first
      ? {
          firstMatchKeys: Object.keys(first).sort(),
          firstSnippet: scrubText(String(first["text"] ?? "").replace(/\s+/g, " ").slice(0, 80)),
          firstParKeys: firstPar ? Object.keys(firstPar).sort() : null,
          firstPage: firstPar && typeof firstPar["page"] === "number" ? firstPar["page"] : null,
          firstBoxes: firstPar && Array.isArray(firstPar["boxes"]) ? (firstPar["boxes"] as unknown[]).length : null,
        }
      : {}),
  };
}

/**
 * The page's facts, as a script evaluated in the tab: an expression whose value is a JSON-able object. Walks every shadow root (the loan buttons
 * are in `<ia-book-actions>`'s). Collects labels and counts; reads no account name, and of the item's metadata only the keys it is told.
 */
export const FACTS_SCRIPT = String.raw`(() => {
  const BUDGET = ${TEXT_BUDGET};
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const uniq = (list) => [...new Set(list.filter((text) => text !== ""))];

  let meta = {};
  try {
    meta = JSON.parse(document.querySelector("input.js-ia-metadata").value).metadata || {};
  } catch {}
  const keep = {};
  for (const key of ["identifier", "mediatype", "access-restricted-item", "imagecount", "lending___status", "collection"]) if (meta[key] !== undefined) keep[key] = meta[key];

  const hrefs = all("a[href]").map((a) => a.getAttribute("href") || "");
  const signIn = {
    loginLinkPresent: hrefs.some((href) => /\/account\/login|\/login\b/.test(href)) || all("a,button").some((el) => /^(log ?in)$/i.test(label(el))),
    logOutLinkPresent: hrefs.some((href) => /\/account\/logout|\/logout\b/.test(href)) || all("a,button").some((el) => /^(log ?out|sign ?out)$/i.test(label(el))),
    myLoansLinkPresent: hrefs.some((href) => /\/account\/loans|\/details\/@/.test(href)) || all("a,button").some((el) => /my loans/i.test(label(el))),
  };

  const hosts = all("ia-book-actions");
  const actionRoots = hosts.flatMap((host) => (host.shadowRoot ? [host.shadowRoot] : []));
  const inActions = (selector) => actionRoots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const actionLabels = uniq(inActions("button,a,[role=button]").map(label));
  const lendingLabels = uniq(all("button,a,[role=button]").map(label).filter((text) => /borrow|return|loan|waitlist|wait list|read|browse|download|renew/i.test(text)));

  const containers = all(".BRpagecontainer").map((el) => ({
    index: el.getAttribute("data-index"),
    pageNum: el.getAttribute("data-page-num"),
    protectedClass: el.classList.contains("protected"),
    image: !!el.querySelector("img.BRpageimage"),
    words: el.querySelectorAll(".BRwordElement").length,
  }));

  const searchInputs = all("input").filter((el) => /search/i.test((el.type || "") + " " + (el.getAttribute("placeholder") || "") + " " + el.className + " " + (el.getAttribute("aria-label") || "")));
  const searchControls = all("button,a,[role=button]").filter((el) => /\bsearch\b/i.test(label(el)));

  const sampleOf = (container) => {
    if (!container) return null;
    const clone = container.cloneNode(true);
    let left = BUDGET;
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue || "";
      node.nodeValue = text.slice(0, Math.max(0, left));
      left -= node.nodeValue.length;
    }
    for (const img of clone.querySelectorAll("img")) img.removeAttribute("src");
    return clone.outerHTML;
  };
  const filled = all(".BRpagecontainer").find((el) => el.querySelector(".BRwordElement"));
  const sample = sampleOf(filled || all(".BRpagecontainer")[0] || null);

  const tree = (el, depth) => {
    if (depth > 8) return null;
    return {
      tag: el.tagName.toLowerCase(),
      ...(el.getAttribute("role") ? { role: el.getAttribute("role") } : {}),
      ...(el.className && typeof el.className === "string" ? { class: el.className.trim().slice(0, 80) } : {}),
      ...(el.getAttribute("aria-label") ? { aria: el.getAttribute("aria-label").slice(0, 60) } : {}),
      ...(el.matches("button,a,[role=button]") ? { label: label(el) } : {}),
      children: [...el.children].slice(0, 20).map((child) => tree(child, depth + 1)).filter(Boolean),
    };
  };
  const actionsTree = actionRoots.map((root) => [...root.children].slice(0, 10).map((child) => tree(child, 0)).filter(Boolean));

  return {
    url: location.origin + location.pathname,
    title: document.title.replace(/\s+/g, " ").slice(0, 120),
    metadata: keep,
    signIn,
    reader: { present: !!document.querySelector("#BookReader"), containers: containers.length, filled: containers.filter((c) => c.words > 0).length, pages: containers },
    actions: { hosts: hosts.length, shadowRoots: actionRoots.length, labels: actionLabels, lendingLabels, tree: actionsTree },
    search: {
      inputs: searchInputs.map((el) => ({ tag: el.tagName.toLowerCase(), type: el.type || null, placeholder: (el.getAttribute("placeholder") || "").slice(0, 40), class: String(el.className).slice(0, 60) })),
      controls: searchControls.map(label),
    },
    sample,
  };
})()`;

/**
 * Where the reader's search box is, as a point to click or focus: the input if it is showing, else the control that opens it (only one whose
 * label `safeToClick` allows is ever clicked: the script checks the label this returns).
 */
export const SEARCH_POINT_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const point = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 ? { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } : null;
  };
  // A control whose centre is outside the viewport is scrolled into view first (a click there would hit nothing).
  const inView = (p) => !!p && p.x >= 0 && p.y >= 0 && p.x < window.innerWidth && p.y < window.innerHeight;
  const reach = (el) => {
    let p = point(el);
    let scrolled = false;
    if (p && !inView(p)) {
      el.scrollIntoView({ block: "center", inline: "center" });
      scrolled = true;
      p = point(el);
    }
    return p ? { ...p, scrolled, viewport: { width: window.innerWidth, height: window.innerHeight } } : null;
  };
  // Only the reader's own search: the site's top bar also has a "Search", and that one leaves the book.
  const inReader = (el) => !!el.closest("#BookReader, .BRtoolbar, .BRfloat, [class*=BRsearch]") || /inside/i.test(label(el));
  const input = all("input").find((el) => /search/i.test((el.type || "") + " " + (el.getAttribute("placeholder") || "") + " " + el.className + " " + (el.getAttribute("aria-label") || "")) && inReader(el) && point(el));
  if (input) return { kind: "input", label: label(input) || "search", ...reach(input) };
  const controls = all("button,a,[role=button]").filter((el) => /\bsearch\b/i.test(label(el)) && inReader(el) && point(el));
  const control = controls.find((el) => inView(point(el))) || controls[0];
  return control ? { kind: "control", label: label(control), ...reach(control) } : null;
})()`;

/**
 * A control's label that may be clicked to turn the page: the reader's own next-page control and nothing else. Nothing that could take, return,
 * renew or leave a loan, sign in, or leave the book; not the last page, a search result or a page-number jump.
 */
export function safeToTurn(label: string): boolean {
  const text = label.trim().toLowerCase();
  if (text === "" || text.length > 60) return false;
  if (/(borrow|return|loan|waitlist|wait list|join|renew|download|read\s*now|log\s*in|log\s*out|sign|donate|delete|remove|upload|share|flag|report|favorite|review|search|zoom|fullscreen|full screen|last|end|first|previous|prev|left|back)/.test(text)) return false;
  return /\b(next page|next|flip right|page right|turn page)\b/.test(text);
}

/** The reader's own next-page control, by label, with its centre: `{label, x, y}`, or `{candidates}` (labels only) when none is safe to press. */
export const NEXT_POINT_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const point = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 ? { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } : null;
  };
  const inReader = (el) => !!el.closest("#BookReader, .BRtoolbar, .BRfloat, .BRnav, .BRpageFlip, [class*=BRicon], [class*=book_right]");
  const controls = all("button,a,[role=button],div[class*=BRicon],div[class*=book_right]").filter((el) => inReader(el) && point(el));
  const cleaned = (text) => text;
  const inView = (p) => !!p && p.x >= 0 && p.y >= 0 && p.x < window.innerWidth && p.y < window.innerHeight;
  const matching = controls.map((el) => ({ el, label: cleaned(label(el) || (/book_right\b/.test(el.className) ? "flip right" : "")) })).filter((c) => /\b(next page|next|flip right|page right|turn page)\b/i.test(c.label) && !/(last|end|rightmost|search)/i.test(c.label + " " + c.el.className));
  // The flip control that is showing, if more than one; else the first, scrolled into view when its centre is outside the viewport.
  const picked = matching.find((c) => inView(point(c.el))) || matching[0];
  if (picked) {
    let p = point(picked.el);
    let scrolled = false;
    if (!inView(p)) {
      picked.el.scrollIntoView({ block: "center", inline: "center" });
      scrolled = true;
      p = point(picked.el);
    }
    const box = picked.el.getBoundingClientRect();
    return { label: picked.label, ...(p || {}), matching: matching.length, scrolled, rect: { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }, viewport: { width: window.innerWidth, height: window.innerHeight } };
  }
  return { candidates: controls.map((el) => label(el) || el.className.toString().slice(0, 40)).filter(Boolean).slice(0, 30) };
})()`;

/** Marks every visible text input now on the page, so that the one a click brings up can be told from those that were there. Returns how many. */
export const MARK_INPUTS_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const seen = new Set(roots.flatMap((root) => [...root.querySelectorAll("input")]));
  window.__probeInputsBefore = seen;
  return seen.size;
})()`;

/**
 * The text input a click brought up: one that was not on the page when the inputs were marked, is visible, is a plain text or search field (never a
 * password, hidden, checkbox or file), and is not in the site's top bar or the Wayback box. Returns its centre and its structure (never a value), or
 * `{none: true, inputs}` with every visible input's structure so the next run can be fixed from facts.
 */
export const NEW_INPUT_SCRIPT = String.raw`(() => {
  const before = window.__probeInputsBefore || new Set();
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const inputs = roots.flatMap((root) => [...root.querySelectorAll("input")]);
  const point = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 ? { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } : null;
  };
  const chain = (el) => {
    const out = [];
    let node = el;
    for (let n = 0; node && n < 40; n += 1) {
      if (node.nodeType === 1) out.push((node.localName || "") + "#" + (node.id || "") + "." + String(node.className && node.className.baseVal !== undefined ? node.className.baseVal : node.className || ""));
      node = node.parentNode && node.parentNode.host ? node.parentNode.host : node.parentNode;
    }
    return out;
  };
  const tagOf = (c) => c.split("#")[0];
  const idOf = (c) => (c.split("#")[1] || "").split(".")[0];
  // The site's own bars and its donation form, by an ancestor's tag or id (never by a class, which is anyone's word for anything), and the reader's own chain.
  const SITE_TAG = /^(header|nav|ia-topnav|wayback-search|primary-nav|ia-dropdown-search-bar|desktop-subnav|donation-form.*|ia-donate.*)$/;
  const SITE_ID = /^(topnav|donate_reminder_form|donate_dropdown)$/;
  const READER_TAG = /^(ia-book.*|book-navigator|ia-menu-slider|ia-bookreader.*)$/;
  const inReaderChain = (el) => chain(el).some((c) => READER_TAG.test(tagOf(c)) || idOf(c) === "BookReader");
  // The donation form is refused whatever its chain. The site's bars (a "nav" is also what the reader's own panel sits in, run 3) are refused unless the field is in the reader's chain.
  const refusedBy = (el) => {
    const reader = inReaderChain(el);
    for (const c of chain(el).slice(1)) {
      const name = tagOf(c) + (idOf(c) ? "#" + idOf(c) : "");
      if (/donat/i.test(tagOf(c) + "#" + idOf(c)) || /^(donate_reminder_form|donate_dropdown)$/.test(idOf(c))) return name;
      if (!reader && (SITE_TAG.test(tagOf(c)) || SITE_ID.test(idOf(c)))) return name;
    }
    return null;
  };
  const describe = (el) => ({ type: (el.getAttribute("type") || "text").toLowerCase(), placeholder: (el.getAttribute("placeholder") || "").slice(0, 40), ariaLabel: (el.getAttribute("aria-label") || "").slice(0, 40), name: (el.getAttribute("name") || "").slice(0, 40), class: String(el.className || "").slice(0, 60), isNew: !before.has(el), refusedBy: refusedBy(el), inReader: inReaderChain(el), within: chain(el).slice(1, 6).map((c) => c.slice(0, 50)) });
  const visible = inputs.filter((el) => point(el));
  const okType = (el) => ["text", "search", ""].includes((el.getAttribute("type") || "text").toLowerCase());
  const candidates = visible.filter((el) => !before.has(el) && okType(el) && !refusedBy(el));
  // The one in the reader's own chain first (the search panel), else the first new one that is not the site's.
  const fresh = candidates.find(inReaderChain) || candidates[0];
  if (fresh) {
    let p = point(fresh);
    let scrolled = false;
    if (p && !(p.x >= 0 && p.y >= 0 && p.x < window.innerWidth && p.y < window.innerHeight)) {
      fresh.scrollIntoView({ block: "center", inline: "center" });
      scrolled = true;
      p = point(fresh);
    }
    return { found: true, ...(p || {}), scrolled, structure: describe(fresh) };
  }
  return { none: true, inputs: visible.slice(0, 20).map(describe) };
})()`;

/**
 * What the reader says of its own place, for a page turn read without the containers (a background tab runs no animation frames, so the containers may
 * never move): whether the page is visible or has focus, the page in the address (`/page/n7`), and BookReader's own current index where it has one.
 */
export const READER_STATE_SCRIPT = String.raw`(() => {
  const fromPath = (location.pathname.match(/\/page\/([^/]+)/) || [])[1] || null;
  let index = null;
  try {
    const br = window.br || window.BookReader;
    if (br && typeof br.currentIndex === "function") index = br.currentIndex();
  } catch (error) {
    index = null;
  }
  return {
    visibility: document.visibilityState,
    hasFocus: document.hasFocus(),
    path: fromPath,
    index: typeof index === "number" ? index : null,
    containers: [...document.querySelectorAll(".BRpagecontainer")].map((e) => e.getAttribute("data-index")).join(","),
  };
})()`;

/**
 * What is under a point, as structure: for a click that did nothing (the live runs of 22 and 23 December: "Flip right" and "Search inside" were clicked and
 * the page did not move), whether the click landed on the control at all. Returns the element at the point (tag, id, class; no text), whether it is inside
 * a button, link or `role=button` and that control's label and rectangle, going down through shadow roots. An expression string for a given point.
 */
export function clickTargetScript(x: number, y: number): string {
  return String.raw`((x, y) => {
    const clip = (text, n) => String(text || "").replace(/\s+/g, " ").trim().slice(0, n);
    const classes = (el) => String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "");
    let el = document.elementFromPoint(x, y);
    for (let n = 0; el && el.shadowRoot && n < 10; n += 1) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    if (!el) return { none: true, viewport };
    let control = null;
    let node = el;
    for (let n = 0; node && n < 40; n += 1) {
      if (node.nodeType === 1 && node.matches && node.matches("button,a,[role=button]")) { control = node; break; }
      node = node.parentNode && node.parentNode.host ? node.parentNode.host : node.parentNode;
    }
    const box = control ? control.getBoundingClientRect() : null;
    return {
      viewport,
      tag: el.localName,
      id: clip(el.id, 40),
      class: clip(classes(el), 60),
      insideControl: !!control,
      controlLabel: control ? clip(control.getAttribute("aria-label") || control.getAttribute("title") || control.textContent, 60) : null,
      controlRect: box ? { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) } : null,
      ariaExpanded: control ? control.getAttribute("aria-expanded") : null,
      ariaPressed: control ? control.getAttribute("aria-pressed") : null,
    };
  })(${Math.round(x)}, ${Math.round(y)})`;
}

/**
 * Whether the reader's search panel is already open: the `ia-book-search-results` element, an open content block inside it, a visible query field, and the
 * `aria-expanded` of the search controls. Read before the click, so that a click that only toggles an open panel shut is told from one that did nothing.
 */
export const SEARCH_PANEL_STATE_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
  return {
    resultsHost: all("ia-book-search-results").length,
    openContent: all(".content.open").filter(shown).length,
    queryField: all("input[type=search]").filter((el) => (el.getAttribute("name") || "") === "query" && shown(el)).length,
    controls: all("button,a,[role=button]").filter((el) => /\bsearch inside\b/i.test(label(el))).slice(0, 4).map((el) => ({ label: label(el), ariaExpanded: el.getAttribute("aria-expanded"), ariaPressed: el.getAttribute("aria-pressed"), shown: shown(el) })),
  };
})()`;

/**
 * The address of the reader's next leaf, opened by its own address as an alternative to flipping (the flip did nothing in three live runs): from the item
 * and the index the reader says it is on. `null` for an identifier or an index that is not plain.
 */
export function leafUrl(item: string, index: unknown): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(item)) return null;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 9998) return null;
  return `https://archive.org/details/${item}/page/n${index + 1}/mode/2up`;
}

export interface ReachTarget {
  none?: boolean;
  tag?: string;
  insideControl?: boolean;
  controlLabel?: string | null;
  viewport?: { width: number; height: number };
}

/**
 * Whether a click at a point would land on the control it is meant for (Card AB1b4: "Flip right" was clicked at a point where `elementFromPoint` found
 * nothing, in three runs, and the click hit nothing). Judged from what `clickTargetScript` returned at that point: the point must be inside the viewport,
 * there must be an element there, it must be inside a button, link or `role=button`, and that control's label must be the one expected (either label
 * containing the other, case apart; with `exact`, equal, trimmed and lower-cased). A `field` is reached when the element at the point is the input itself. A refusal says why, and nothing is clicked.
 */
export function reachVerdict(target: ReachTarget | null | undefined, point: { x: number; y: number }, expected: { label?: string; field?: boolean; exact?: boolean }): { ok: true } | { ok: false; why: string } {
  if (!target) return { ok: false, why: "the page did not say what is at the point" };
  const view = target.viewport;
  if (view && (point.x < 0 || point.y < 0 || point.x >= view.width || point.y >= view.height)) return { ok: false, why: `the point (${point.x}, ${point.y}) is outside the viewport (${view.width} x ${view.height})` };
  if (target.none) return { ok: false, why: "no element is at the point" };
  if (expected.field) return target.tag === "input" ? { ok: true } : { ok: false, why: `the element at the point is a ${target.tag ?? "unknown"}, not the field` };
  if (!target.insideControl) return { ok: false, why: `the element at the point (${target.tag ?? "unknown"}) is not inside a control` };
  const got = (target.controlLabel ?? "").trim().toLowerCase();
  const want = (expected.label ?? "").trim().toLowerCase();
  // `exact` (the loan step's borrow and return clicks, Card AB1d): the label at the point is the control's own label, not one that merely contains it, so that
  // an overlay labelled "Borrow for 14 days" cannot pass for a "Borrow" control.
  if (want && got && (expected.exact ? got === want : got.includes(want) || want.includes(got))) return { ok: true };
  return { ok: false, why: `the control at the point is another one (${got.slice(0, 40) || "no label"})` };
}

/**
 * The leaf to open by its address for the leaf step: one at least four away from the leaf the reader is on (a different spread, so that two leaves sharing
 * a 2-up spread cannot read as "no change"), within the leaves the reader holds if one qualifies (the farthest such), else four on, which is said.
 * `index` is BookReader's own current index; `held` the indexes of its containers. Null for an index that is not plain.
 */
export function leafTarget(index: unknown, held: readonly number[]): { index: number; within: boolean } | null {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 9990) return null;
  const far = held.filter((n) => Number.isInteger(n) && n >= 0 && Math.abs(n - index) >= 4).sort((a, b) => Math.abs(b - index) - Math.abs(a - index) || a - b);
  return far.length > 0 ? { index: far[0]!, within: true } : { index: index + 4, within: false };
}

/** The leaf indexes a `containers` string ("5,6,7,8,9,10") names. */
export function heldLeaves(containers: unknown): number[] {
  return typeof containers === "string" ? containers.split(",").map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n >= 0) : [];
}

/**
 * What the field the probe typed into holds, as facts and never its text: whether the page's focused element is an input (through shadow roots), its
 * type and name, how long its value is, and whether the value is exactly the phrase that was typed (the phrase is the probe's own). For a search that
 * made no request: was the text typed at all, and where did the keystrokes go.
 */
export function fieldStateScript(phrase: string): string {
  return String.raw`((phrase) => {
    let el = document.activeElement;
    for (let n = 0; el && el.shadowRoot && el.shadowRoot.activeElement && n < 10; n += 1) el = el.shadowRoot.activeElement;
    if (!el) return { none: true };
    const isInput = el.localName === "input";
    return {
      tag: el.localName,
      type: isInput ? (el.getAttribute("type") || "text").toLowerCase() : null,
      name: isInput ? (el.getAttribute("name") || "").slice(0, 40) : null,
      valueLength: isInput ? String(el.value || "").length : null,
      valueIsPhrase: isInput ? el.value === phrase : null,
      inForm: isInput ? !!el.closest("form") : null,
    };
  })(${JSON.stringify(phrase)})`;
}
