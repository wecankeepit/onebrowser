/**
 * Card OL1: the other machines, in words. Pure, so a test can read it. The text never has an address in it; an address is only ever the href
 * of the link, and only for a node that is alive and said where its pages are.
 */

/** "14:03", or "14:03 on 22 Dec" when it was not today. `now` is a Date, for the test. */
export function sinceWords(iso, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (at.toDateString() === now.toDateString()) return time;
  return `${time} on ${at.getDate()} ${at.toLocaleDateString("en-US", { month: "short" })}`;
}

/** The same page on another machine: that node's origin, this page's path and query. Null where the address is not an http(s) one. */
export function samePageThere(url, here) {
  if (typeof url !== "string") return null;
  try {
    const there = new URL(url);
    if (there.protocol !== "http:" && there.protocol !== "https:") return null;
    return new URL(`${here.pathname}${here.search}`, there.origin).href;
  } catch {
    return null;
  }
}

/** One node as a line: `{text, link, href}`; `link` (the words of the link) and `href` are null where there is nothing to open (silent, unknown, or no address said). */
export function nodeWords(node, here, now = new Date()) {
  if (node.alive === null) return { text: `${node.node}: not known now`, link: null, href: null };
  if (!node.alive) {
    const since = node.since ? sinceWords(node.since, now) : "";
    return { text: since ? `${node.node}: silent since ${since}` : `${node.node}: not seen`, link: null, href: null };
  }
  const href = samePageThere(node.url, here);
  return { text: `${node.node}: alive`, link: href ? "open this page there" : null, href };
}

/** The whole line's parts, or null where there is nothing to show (no other node). */
export function lineWords(body, here, now = new Date()) {
  const nodes = body && Array.isArray(body.nodes) ? body.nodes : [];
  if (!nodes.length) return null;
  return nodes.map((node) => nodeWords(node, here, now));
}
