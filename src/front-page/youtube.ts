/**
 * The owner's YouTube home page as a front-page source, M32 (5 October
 * 2026): what YouTube is putting in front of this viewer today, as calm text.
 *
 * **Only the feed is read.** The extraction walks the home grid's own items in
 * page order and nothing else, so the guide (subscriptions, library, explore),
 * the account menu, the topic chips, the search box and the masthead are never
 * in the text: furniture is not stripped after the fact, it is never taken.
 * An item is a card — a video or a playlist — or a shelf (Shorts, a playlist
 * row), which is labelled as one; each carries its title, its channel, its
 * duration, and its views and age when the card shows them.
 *
 * **Keyed by video id.** A link is canonicalised to
 * `https://www.youtube.com/watch?v=<id>` or `/shorts/<id>`, nothing else in
 * its query, so the archive's index and "new compared to" follow the video,
 * not its title, which a channel may change.
 *
 * **The feed is infinite.** The read stops at `maxItems` (60) or when two
 * scrolls add nothing, and the text's first line says how far it went.
 *
 * Measured on anon, 5 October 2026: signed out with no history the home page
 * shows no cards ("try searching"), so the card markup was read off a public
 * institution's channel grid, which uses the same items: `ytd-rich-item-renderer
 * > yt-lockup-view-model`, the title on `h3[title]`, the link
 * `a[href="/watch?v=…"]`, the duration in a `badge-shape`, views and age as
 * `yt-content-metadata-view-model` spans with aria-labels ("94 thousand
 * views", "5 days ago").
 */
import type { Framing } from "./model.ts";

export const YOUTUBE_MAX_ITEMS = 60;

/** The scroll's stop: enough items in the home grid. */
export function youtubeEnough(maxItems = YOUTUBE_MAX_ITEMS): string {
  return `document.querySelectorAll("ytd-rich-grid-renderer ytd-rich-item-renderer").length >= ${maxItems}`;
}

/** The in-page expression: the home grid's items, in order, as text and links. */
export function youtubeExtractExpression(maxItems = YOUTUBE_MAX_ITEMS): string {
  return `(() => {
  const MAX = ${JSON.stringify(maxItems)};
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const grid = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer') || document.querySelector("ytd-rich-grid-renderer");
  const links = [];
  const numberOf = new Map();
  const lines = [];
  let items = 0;

  const canonical = (href) => {
    let u;
    try { u = new URL(href, location.href); } catch { return null; }
    const v = u.searchParams.get("v");
    if (u.pathname === "/watch" && v && /^[A-Za-z0-9_-]{6,}$/.test(v)) return { url: "https://www.youtube.com/watch?v=" + v, playlist: u.searchParams.has("list") };
    const short = /^\\/shorts\\/([A-Za-z0-9_-]{6,})/.exec(u.pathname);
    if (short) return { url: "https://www.youtube.com/shorts/" + short[1], playlist: false };
    return null;
  };

  const describe = (card) => {
    if (card.closest("ytd-ad-slot-renderer") || card.querySelector("ytd-ad-slot-renderer")) return null;
    const a = card.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
    if (!a) return null;
    const link = canonical(a.getAttribute("href"));
    if (!link) return null;
    const heading = card.querySelector("h3[title]");
    const title = norm(heading ? heading.getAttribute("title") : "") || norm((card.querySelector("h3") || {}).innerText) || norm(a.getAttribute("title")) || norm(a.innerText);
    if (!title) return null;
    const rows = [...card.querySelectorAll("yt-content-metadata-view-model > div, yt-content-metadata-view-model .yt-content-metadata-view-model__metadata-row")]
      .map((row) => norm(row.innerText)).filter(Boolean);
    const said = [...card.querySelectorAll("yt-content-metadata-view-model span[aria-label]")].map((s) => norm(s.getAttribute("aria-label"))).filter(Boolean);
    const facts = said.filter((s) => /views?|watching|ago|streamed|premiere|scheduled/i.test(s));
    const channel = rows.find((row) => !facts.some((f) => row.includes(f)) && !/views?|ago|watching|•/i.test(row)) || "";
    if (/^sponsored$/i.test(channel)) return null;
    const badge = card.querySelector("badge-shape");
    const duration = badge ? norm(badge.innerText) : "";
    return { link, title, channel, duration, facts };
  };

  const add = (d, prefix) => {
    if (items >= MAX) return;
    let n = numberOf.get(d.link.url);
    if (n === undefined) {
      n = links.length + 1;
      numberOf.set(d.link.url, n);
      links.push({ n, url: d.link.url, text: d.title });
    }
    items += 1;
    const kind = d.link.playlist ? "Playlist: " : d.link.url.includes("/shorts/") ? "Short: " : "";
    const bits = [d.channel, d.duration, ...d.facts].filter(Boolean);
    lines.push(prefix + "⟦" + n + "⟧ " + kind + d.title + (bits.length ? " — " + bits.join(" · ") : ""));
  };

  const contents = grid ? (grid.querySelector("#contents") || grid) : null;
  if (contents) {
    for (const child of contents.children) {
      if (items >= MAX) break;
      const tag = child.tagName.toLowerCase();
      if (tag === "ytd-rich-item-renderer") {
        const d = describe(child);
        if (d) add(d, "");
      } else if (tag === "ytd-rich-section-renderer") {
        const shelfTitle = norm((child.querySelector("#title, h2") || {}).innerText) || "a shelf";
        const cards = [...child.querySelectorAll("ytd-rich-item-renderer, ytm-shorts-lockup-view-model, yt-lockup-view-model")]
          .filter((el, i, all) => !all.some((other) => other !== el && other.contains(el)));
        const before = lines.length;
        lines.push("");
        lines.push("Shelf: " + shelfTitle);
        for (const card of cards) {
          if (items >= MAX) break;
          const d = describe(card);
          if (d) add(d, "  ");
        }
        if (lines.length === before + 2) lines.splice(before, 2);
        else lines.push("");
      }
    }
  }
  const reach = "YouTube's home feed, read to " + items + (items === 1 ? " item" : " items") + (items >= MAX ? " (the cap)." : " (it stopped there).");
  return { title: document.title, finalUrl: location.href, text: [reach, "", ...lines].join("\\n").replace(/\\n{3,}/g, "\\n\\n").trim(), links };
})()`;
}

/** The narrative's question for this source: a feed, not a publication. */
export const YOUTUBE_FRAMING: Framing = {
  question: "what is YouTube putting in front of this viewer today?",
  subjects: "a video, a channel, or a person in one",
  never: "YouTube or the feed",
};
