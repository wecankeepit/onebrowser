/*
 * Plan 359c0b6: bmoreTGIF's public page. Reads index.json at the site's root (worker one's, written at each publish)
 * and shows the latest issue, how to get it Fridays, and every issue newest first. Nothing editable, nothing about
 * readers, nothing sent anywhere: one read of the index, then the pictures it names.
 *
 * The index is worker one's (docs/api.md, "The public site's data"), read leniently, a field missing left out:
 *   { issues: [{ friday: "YYYY-MM-DD", pdf, thumb: {src, width, height} | null, pages: ["pages/YYYYMMDD/page-001.jpg", …] | null,
 *                counts: {oneWeekend, multiWeekend, soldOut, standing, upcoming} (null: no such section), quote, sources,
 *                standing: [{ title, place, repeat, url }] (plan d0d3afa: the issue's standing rows, on this page, never in the PDF),
 *                page: "/<friday>" (plan 5c7455f: the issue's own page on this site, once published to the web) }] }.
 * `join`, at the top, is the join button's address; without one the button stays hidden.
 */
"use strict";

const INDEX = "index.json";

/** An address the page may link or load: the web's, or one beside it. Never a script's. */
function safeUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value, document.baseURI);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A standing row's own page: an absolute https address only (plan d0d3afa); anything else is its title as text. */
function httpsUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** An issue's standing rows as the index gives them, in its order: a row needs its title; place, repeat and url only when given. */
function standingOf(rows) {
  if (!Array.isArray(rows)) return [];
  const words = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return rows.filter((row) => row && typeof row === "object" && words(row.title)).map((row) => ({ title: words(row.title), place: words(row.place), repeat: words(row.repeat), url: httpsUrl(row.url) }));
}

/** The index's issues, each as the page shows it, newest first; anything without a Friday left out. */
function issuesOf(index) {
  const list = index && Array.isArray(index.issues) ? index.issues : [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw.friday !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.friday)) continue;
    const counts = raw.counts && typeof raw.counts === "object" ? raw.counts : {};
    // A section the issue had with nothing in it (0), or did not have (null): not said.
    const count = (key) => (Number.isInteger(counts[key]) && counts[key] > 0 ? counts[key] : 0);
    const thumb = raw.thumb && typeof raw.thumb === "object" ? safeUrl(raw.thumb.src) : null;
    const size = (n) => (Number.isInteger(n) && n > 0 ? n : null);
    out.push({
      friday: raw.friday,
      pdf: safeUrl(raw.pdf),
      thumb: thumb ? { src: thumb, width: size(raw.thumb.width) ?? 612, height: size(raw.thumb.height) ?? 792 } : null,
      pages: Array.isArray(raw.pages) ? raw.pages.map(safeUrl).filter(Boolean) : [],
      counts: { oneWeekend: count("oneWeekend"), multiWeekend: count("multiWeekend"), soldOut: count("soldOut"), standing: count("standing"), upcoming: count("upcoming") },
      quote: typeof raw.quote === "string" && raw.quote.trim() ? raw.quote.trim() : null,
      sources: Array.isArray(raw.sources) ? raw.sources.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : [],
      standing: standingOf(raw.standing),
      page: typeof raw.page === "string" && /^\/\d{4}-\d{2}-\d{2}\/?$/.test(raw.page) ? raw.page.replace(/\/$/, "") : null,
    });
  }
  return out.sort((a, b) => b.friday.localeCompare(a.friday));
}

/** "Friday, March 27, 2026", or "Mar 27, 2026" short. */
function dateOf(friday, short = false) {
  const at = new Date(`${friday}T12:00:00Z`);
  return at.toLocaleDateString("en-US", short ? { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" } : { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "41 this weekend, 9 multi-weekend, 2 sold out, 14 standing, 3 upcoming": what an issue carried, none of a kind left out. */
function countsLine(counts) {
  return [
    [counts.oneWeekend, "this weekend"],
    [counts.multiWeekend, "multi-weekend"],
    [counts.soldOut, "sold out"],
    [counts.standing, "standing"],
    [counts.upcoming, "upcoming"],
  ]
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${n} ${what}`)
    .join(", ");
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
  for (const child of children) if (child !== null && child !== undefined && child !== "") node.append(child);
  return node;
}

/** An issue's overview: its counts, the week's quote, its sources; each only when it has one. */
function overview(issue, cls = "overview") {
  const said = countsLine(issue.counts);
  // As written: every quote carries its own marks (the reader's read, e166aeb).
  const quote = issue.quote ? el("span", { class: "quote" }, issue.quote) : null;
  const sources = issue.sources.length ? el("span", { class: "sources" }, `from ${issue.sources.join(", ")}`) : null;
  if (!said && !quote && !sources) return null;
  return el("p", { class: cls }, said ? el("span", { class: "counts" }, said) : null, quote, sources);
}

/** The latest issue: its date, its PDF, what it carried, and its pages as they print (else its first page). */
function showLatest(issue) {
  const section = document.getElementById("latest");
  if (!issue) return;
  section.hidden = false;
  document.getElementById("latest-date").textContent = dateOf(issue.friday);
  const pdf = document.getElementById("latest-pdf");
  if (issue.pdf) pdf.href = issue.pdf;
  else pdf.hidden = true;
  // Its own page, once it is on the web (plan 5c7455f).
  const page = document.getElementById("latest-page");
  if (issue.page) {
    page.href = issue.page;
    page.hidden = false;
  }
  if (!issue.pdf && !issue.page) pdf.closest("p").hidden = true;
  const said = overview(issue);
  const line = document.getElementById("latest-overview");
  if (said) line.replaceWith(Object.assign(said, { id: "latest-overview" }));
  else line.hidden = true;
  const pages = document.getElementById("latest-pages");
  pages.replaceChildren();
  const of = dateOf(issue.friday);
  if (issue.pages.length) {
    issue.pages.forEach((src, k) => pages.append(el("img", { class: "page", src, alt: `Page ${k + 1} of the edition of ${of}`, loading: k === 0 ? "eager" : "lazy", width: 612, height: 792 })));
  } else if (issue.thumb) {
    const cover = el("img", { class: "page cover", src: issue.thumb.src, alt: `The first page of the edition of ${of}`, width: issue.thumb.width, height: issue.thumb.height });
    pages.append(issue.pdf ? el("a", { href: issue.pdf, "aria-label": `Read the edition of ${of}` }, cover) : cover);
  }
  showStanding(issue, pages);
  const noAccount = document.getElementById("no-account-pdf");
  if (issue.pdf) {
    noAccount.href = issue.pdf;
    noAccount.hidden = false;
  }
}

/** The latest issue's standing happenings under its pages, one compact line each: its title (linked to its own page), place, repeat. */
function showStanding(issue, pages) {
  if (!issue.standing.length) return;
  const list = el("ul", { class: "standing-list" });
  for (const row of issue.standing) {
    const title = row.url ? el("a", { href: row.url, target: "_blank", rel: "noopener" }, row.title) : row.title;
    list.append(el("li", {}, el("strong", {}, title), row.place ? `, ${row.place}` : null, row.repeat ? ` — ${row.repeat}` : null));
  }
  pages.after(el("div", { class: "standing", id: "latest-standing" }, el("h3", { id: "latest-standing-h" }, "standing happenings"), list));
}

/** Every issue before the latest, newest first (the latest is above): its first page and date, a link to its PDF, and what it carried. */
function showArchive(issues) {
  const list = document.getElementById("issues");
  const state = document.getElementById("archive-state");
  list.replaceChildren();
  state.textContent = issues.length ? `${issues.length} edition${issues.length === 1 ? "" : "s"} before it, newest first.` : "No edition before it yet.";
  for (const issue of issues) {
    const short = dateOf(issue.friday, true);
    const thumb = issue.thumb ? el("img", { class: "thumb", src: issue.thumb.src, alt: "", loading: "lazy", width: issue.thumb.width, height: issue.thumb.height }) : el("span", { class: "thumb none", "aria-hidden": "true" }, "no picture");
    const when = el("span", { class: "when" }, short);
    // Its own page when it is on the web (plan 5c7455f), else its PDF.
    const head = issue.page
      ? el("a", { href: issue.page, "aria-label": `The edition of ${dateOf(issue.friday)}, its page` }, thumb, when)
      : issue.pdf
        ? el("a", { href: issue.pdf, "aria-label": `The edition of ${dateOf(issue.friday)}, its PDF` }, thumb, when)
        : el("div", {}, thumb, when);
    list.append(el("li", { class: "issue", "data-friday": issue.friday }, head, overview(issue)));
  }
}

/** The join button, where the index names an https address for it. */
function showJoin(index) {
  if (!index || typeof index.join !== "string" || !index.join.startsWith("https://")) return;
  document.getElementById("join").href = index.join;
  document.getElementById("join-line").hidden = false;
}

async function start() {
  let index = null;
  try {
    const answer = await fetch(INDEX, { cache: "no-cache" });
    if (answer.ok) index = await answer.json();
  } catch {
    index = null;
  }
  if (!index) {
    document.getElementById("archive-state").textContent = "The archive could not be read just now; the feed has every edition.";
    return;
  }
  showJoin(index);
  const issues = issuesOf(index);
  showLatest(issues[0] || null);
  showArchive(issues.slice(1));
}

start();
