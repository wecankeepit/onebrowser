/*
 * Plan 5c7455f: one published issue's page on the public site, at /<YYYY-MM-DD>. Reads that issue's public data and
 * the archive's index, both written by the daemon at "Publish to the web", leniently, a field missing left out:
 *   /<friday>/issue.json: { friday, weekend: {fri, sat, sun}, pdf, pages: [{n, src, card: id | null}],
 *     cards: [{id, title, sources, starts, coords}], sources: [{id, label, icon}],
 *     standing: [{title, place, repeat, url, starts, coords}] }
 *   /index.json: the archive's issues, each with its `page` ("/<friday>") once it has one.
 * The pages are shown one to a screen, by the readers' filter (bmoretgif-filter.js, the mini's own page's): a page
 * whose card passes, and every page that is no card's (the front, the key, a section's), always. Nothing is sent
 * anywhere but the reads of these two files, the pages' pictures, and what the filter asks of OpenStreetMap when the
 * reader types an address.
 */
"use strict";

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;
const ui = {
  date: document.getElementById("issue-date"),
  pdf: document.getElementById("issue-pdf"),
  state: document.getElementById("issue-state"),
  pages: document.getElementById("issue-pages"),
  filter: document.getElementById("filter"),
  standingBlock: document.getElementById("standing"),
  standing: document.getElementById("standing-list"),
  previous: document.getElementById("previous"),
  next: document.getElementById("next"),
};

/** The issue this address names: /2026-11-06, or /2026-11-06/. */
const friday = (/^\/(\d{4}-\d{2}-\d{2})\/?$/.exec(location.pathname) || [])[1] || null;

/** An address the page may link: the web's, absolute. */
function safeUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A page's picture: a file of this issue's own folder on this site, never another site's or a script's. */
function pagePicture(src) {
  if (typeof src !== "string" || !src.trim()) return null;
  try {
    const url = new URL(src, `${location.origin}/${friday}/`);
    return url.origin === location.origin && url.pathname.startsWith(`/${friday}/`) ? url.pathname : null;
  } catch {
    return null;
  }
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
  for (const child of children) if (child !== null && child !== undefined && child !== "") node.append(child);
  return node;
}

/** "Friday, November 6, 2026", or "Nov 6" short. */
function dateOf(day, short = false) {
  const at = new Date(`${day}T12:00:00Z`);
  return at.toLocaleDateString("en-US", short ? { month: "short", day: "numeric", timeZone: "UTC" } : { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const words = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
const list = (value) => (Array.isArray(value) ? value : []);

/** The issue as the page shows it; anything not as the contract says is left out. */
function issueOf(raw) {
  const cards = list(raw && raw.cards).filter((c) => c && words(c.id)).map((c) => ({ id: c.id, title: words(c.title), sources: list(c.sources).filter((s) => typeof s === "string"), starts: list(c.starts).filter((s) => typeof s === "string"), coords: c.coords || null }));
  const weekend = raw && raw.weekend && FRIDAY.test(raw.weekend.fri) ? { fri: raw.weekend.fri, sat: raw.weekend.sat, sun: raw.weekend.sun } : { fri: friday };
  return {
    weekend,
    pdf: safeUrl(raw && raw.pdf),
    pages: list(raw && raw.pages)
      .map((p) => p && { n: Number.isInteger(p.n) ? p.n : null, src: pagePicture(p.src), card: words(p.card), text: words(p.text), links: list(p.links) })
      .filter((p) => p && p.src)
      .sort((a, b) => (a.n ?? 0) - (b.n ?? 0)),
    cards,
    sources: list(raw && raw.sources).filter((s) => s && words(s.id)).map((s) => ({ id: s.id, label: words(s.label) || s.id })),
    standing: list(raw && raw.standing).filter((r) => r && words(r.title)).map((r) => ({ title: words(r.title), place: words(r.place), repeat: words(r.repeat), url: httpsUrl(r.url), starts: list(r.starts).filter((s) => typeof s === "string"), coords: r.coords || null })),
  };
}

/** A standing row's own page: an absolute https address only (plan d0d3afa). */
function httpsUrl(value) {
  const url = safeUrl(value);
  return url && url.startsWith("https:") ? url : null;
}

let issue = null;
const readerFilter = globalThis.bmoretgifFilter
  ? globalThis.bmoretgifFilter.create({ root: ui.filter, onChange: () => render() })
  : { active: () => false, cardPasses: () => true, standingPasses: () => true, coordsOf: () => null, row: () => {} };

/** A link of the printed page, laid over its picture where the PDF has it: the web's, or another page of this edition. */
function overlay(link) {
  const inside = link && /^#page-\d+$/.test(link.url) ? link.url : null;
  const href = inside || safeUrl(link && link.url);
  const box = list(link && link.box);
  if (!href || box.length !== 4 || !box.every(Number.isFinite)) return null;
  const a = el("a", { class: "over", href, "aria-label": words(link.label) || href, ...(inside ? {} : { target: "_blank", rel: "noopener" }) });
  [a.style.left, a.style.top, a.style.width, a.style.height] = box.map((n) => `${n}%`);
  return a;
}

/** The pages the filter leaves, one to a screen; the standing happenings it leaves under them. */
function render() {
  if (!issue) return;
  const byId = new Map(issue.cards.map((c) => [c.id, c]));
  const passes = (card) => readerFilter.cardPasses(card, issue.weekend);
  const shown = issue.cards.filter(passes);
  readerFilter.row(issue.sources, shown.length, issue.cards.length, issue.cards.filter((c) => !readerFilter.coordsOf(c)).length);
  ui.pages.replaceChildren();
  const of = dateOf(issue.weekend.fri);
  issue.pages.forEach((page, k) => {
    const card = page.card ? byId.get(page.card) : null;
    if (card && !passes(card)) return;
    const alt = card && card.title ? `${card.title}: page ${page.n ?? k + 1} of the edition of ${of}` : `Page ${page.n ?? k + 1} of the edition of ${of}`;
    const img = el("img", { class: "page", src: page.src, alt: page.text ? `${alt}. ${page.text}` : alt, loading: k === 0 ? "eager" : "lazy", width: 1000, height: 1359 });
    ui.pages.append(el("div", { class: "sheet", id: `page-${page.n}`, "data-card": card ? card.id : null }, img, ...page.links.map(overlay)));
  });
  ui.standing.replaceChildren();
  const rows = issue.standing.filter((row) => readerFilter.standingPasses(row, issue.weekend));
  ui.standingBlock.hidden = issue.standing.length === 0;
  if (issue.standing.length && !rows.length) ui.standing.append(el("li", { class: "quiet" }, "None with this filter."));
  for (const row of rows) {
    const title = row.url ? el("a", { href: row.url, target: "_blank", rel: "noopener" }, row.title) : row.title;
    ui.standing.append(el("li", {}, el("strong", {}, title), row.place ? `, ${row.place}` : null, row.repeat ? ` — ${row.repeat}` : null));
  }
}

/** The issues before and after this one that have a page, from the archive's index. */
function neighbours(index) {
  const pages = list(index && index.issues)
    .filter((i) => i && FRIDAY.test(i.friday) && typeof i.page === "string" && /^\/\d{4}-\d{2}-\d{2}\/?$/.test(i.page))
    .map((i) => ({ friday: i.friday, page: i.page.replace(/\/$/, "") }))
    .sort((a, b) => a.friday.localeCompare(b.friday));
  const before = pages.filter((p) => p.friday < friday).pop();
  const after = pages.find((p) => p.friday > friday);
  for (const [link, to, said] of [
    [ui.previous, before, (d) => `← the edition of ${d}`],
    [ui.next, after, (d) => `the edition of ${d} →`],
  ]) {
    if (!to) continue;
    link.href = to.page;
    link.textContent = said(dateOf(to.friday, true));
    link.hidden = false;
  }
}

async function read(path) {
  try {
    const answer = await fetch(path, { cache: "no-cache" });
    return answer.ok ? await answer.json() : null;
  } catch {
    return null;
  }
}

/** The join button, where the index names an https address for it. */
function showJoin(index) {
  if (!index || typeof index.join !== "string" || !index.join.startsWith("https://")) return;
  document.getElementById("join").href = index.join;
  document.getElementById("join-line").hidden = false;
}

async function start() {
  if (!friday) {
    ui.state.textContent = "This address names no edition; every edition is on the home page.";
    return;
  }
  ui.date.textContent = dateOf(friday);
  document.title = `bmoreTGIF ${dateOf(friday, true)}, ${friday.slice(0, 4)}`;
  const [raw, index] = await Promise.all([read(`/${friday}/issue.json`), read("/index.json")]);
  showJoin(index);
  neighbours(index);
  if (!raw) {
    ui.state.textContent = "This edition could not be read just now, or it is not on the web; the home page has every edition.";
    return;
  }
  issue = issueOf(raw);
  if (issue.pdf) {
    ui.pdf.href = issue.pdf;
    ui.pdf.hidden = false;
  }
  ui.state.hidden = true;
  ui.filter.hidden = issue.cards.length === 0;
  render();
}

start();
