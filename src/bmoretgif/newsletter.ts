/**
 * A newsletter as a page, M40 (plan bfe846c): the mail's HTML is the page.
 * Its text top to bottom with each link marked `⟦n⟧` and each picture
 * `⟦img n⟧`, the links and pictures numbered in reading order, as the
 * in-page extraction numbers a page's (extract.ts), so the listings step reads
 * a newsletter as it reads any curator's page.
 *
 * Read here in Node, never in a browser: the mail is not a page any profile
 * should open. A tolerant reading of mail HTML, not a parser: scripts, styles,
 * comments and the hidden preheader left out; block elements as line breaks;
 * http(s) links only; a picture whose declared size is an icon's left out.
 */
import type { FrontLink } from "../front-page/files.ts";
import type { TgifExtracted, TgifImage } from "./extract.ts";

/** A picture declared smaller than this on both sides is an icon or a spacer. */
const MIN_IMAGE_SIDE = 120;
const MAX_LINKS = 400;
const MAX_IMAGES = 160;

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", zwnj: "", zwj: "", shy: "",
};

/** Named entities mail uses, and numeric references. */
export function decodeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

const BLOCK = /^(p|div|li|ul|ol|h[1-6]|section|article|header|footer|tr|table|tbody|br|dt|dd|figure|figcaption|blockquote|center|hr)$/i;
const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? decodeHtml(m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const webUrl = (href: string | null): string | null => {
  if (!href) return null;
  try {
    const url = new URL(href.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
};

/**
 * Hosts whose links only redirect, counting the click (1da27e5 (a)): Constant Contact's `*.cc.rs6.net/tn.jsp`,
 * Mailchimp's, SendGrid's. Their links are never read, never shown, never anyone's page; each is unwrapped to its
 * destination before any rule sees it, or dropped.
 */
export const TRACKER_HOSTS = ["rs6.net", "list-manage.com", "sendgrid.net", "lnks.gd", "safelinks.protection.outlook.com", "urldefense.com"];
/** The only trackers ever asked where they lead (the owner's opt-in, b2da4d8); any other is unwrapped or dropped. */
export const RESOLVED_TRACKER_HOSTS = ["rs6.net", "list-manage.com", "sendgrid.net", "lnks.gd"];

const onResolvedHost = (url: string) => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return RESOLVED_TRACKER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
};
/** The parameters a redirector carries its destination in, when it carries it at all. */
const DESTINATION_PARAMS = ["url", "q", "u", "redirect", "target", "dest", "destination", "link"];

export function isTracker(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return TRACKER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) || (/(^|\.)google\.com$/.test(host) && new URL(url).pathname === "/url");
  } catch {
    return false;
  }
}

/** A tracker's destination from its own parameters; null when it carries none (Constant Contact's `f=` is opaque). */
export function unwrapped(url: string): string | null {
  if (!isTracker(url)) return null;
  const params = new URL(url).searchParams;
  for (const name of DESTINATION_PARAMS) {
    const found = webUrl(params.get(name));
    if (found && !isTracker(found)) return found;
  }
  return null;
}

/**
 * Every tracker link of the page unwrapped: from its own parameters, else by `locate` (one Location-only request a
 * hop, the owner's opt-in of b2da4d8); one that cannot be is dropped, its words kept and its mark taken out.
 */
export async function resolveTrackers(page: TgifExtracted, locate: (url: string) => Promise<string | null>): Promise<{ page: TgifExtracted; resolved: number; failed: number }> {
  let resolved = 0;
  let failed = 0;
  let text = page.text;
  const links: FrontLink[] = [];
  for (const link of page.links) {
    if (!isTracker(link.url)) {
      links.push(link);
      continue;
    }
    let destination = unwrapped(link.url);
    if (!destination && onResolvedHost(link.url)) {
      const located = await locate(link.url).catch(() => null);
      destination = located ? (unwrapped(located) ?? (isTracker(located) ? null : webUrl(located))) : null;
    }
    if (destination) {
      resolved++;
      links.push({ ...link, url: destination });
    } else {
      failed++;
      text = text.replace(new RegExp(` ?⟦${link.n}⟧`, "g"), "");
    }
  }
  return { page: { ...page, text, links }, resolved, failed };
}

/** The mail's HTML as an extracted page: its subject the title, its sign-up page the address. */
export function newsletterExtracted(html: string, title: string, finalUrl: string): TgifExtracted {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|noscript|template|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    // The preheader and other text the mail hides from its reader.
    .replace(/<(span|div|td|p|table)\b[^>]*style\s*=\s*["'][^"']*(?:display\s*:\s*none|max-height\s*:\s*0|mso-hide\s*:\s*all)[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi, " ");

  const links: FrontLink[] = [];
  const linkNumber = new Map<string, number>();
  const images: TgifImage[] = [];
  const imageNumber = new Map<string, number>();
  const out: string[] = [];
  let open: FrontLink | null = null;
  let openWords: string[] = [];

  for (const m of cleaned.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>|([^<]+)/gi)) {
    if (m[4] !== undefined) {
      const words = decodeHtml(m[4]).replace(/\s+/g, " ");
      out.push(words);
      if (open) openWords.push(words);
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2]!.toLowerCase();
    const attrs = m[3] ?? "";
    if (BLOCK.test(tag)) out.push("\n");
    if (tag === "a") {
      if (closing) {
        if (open && !open.text) open.text = openWords.join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
        open = null;
        continue;
      }
      const url = webUrl(attr(attrs, "href"));
      open = null;
      openWords = [];
      if (!url) continue;
      let n = linkNumber.get(url);
      if (n === undefined) {
        if (links.length >= MAX_LINKS) continue;
        n = links.length + 1;
        linkNumber.set(url, n);
        links.push({ n, url, text: "" });
      }
      open = links[n - 1]!;
      out.push(` ⟦${n}⟧ `);
      continue;
    }
    if (tag === "img" && !closing) {
      const src = webUrl(attr(attrs, "src"));
      if (!src) continue;
      const width = Number(attr(attrs, "width")) || 0;
      const height = Number(attr(attrs, "height")) || 0;
      if ((width || height) && Math.max(width, height) < MIN_IMAGE_SIDE) continue;
      let n = imageNumber.get(src);
      if (n === undefined) {
        if (images.length >= MAX_IMAGES) continue;
        n = images.length + 1;
        imageNumber.set(src, n);
        images.push({ n, src, alt: (attr(attrs, "alt") ?? "").replace(/\s+/g, " ").trim().slice(0, 200), width, height });
      }
      out.push(` ⟦img ${n}⟧ `);
      // A picture that is a link names it when the link has no words.
      if (open && !openWords.length) openWords.push(attr(attrs, "alt") ?? "");
    }
  }
  const text = out
    .join("")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, finalUrl, text, links, images };
}
