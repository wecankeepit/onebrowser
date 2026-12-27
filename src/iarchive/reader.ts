/**
 * Card AB1c (contract proposals/ia-borrow.md): the reader's parsers, pure, built on what the two live looks found (probe runs of 22 December 2026,
 * 18:47Z and 19:04Z) and tested on fixtures made from their structure. Nothing here touches a page: the in-page scripts return plain data, and these
 * turn it into what the loan lifecycle (AB1d) decides on. The four things asked of a reader:
 *
 *   1. is the owner signed in                      `signedInState`
 *   2. what the lending controls say        `lendingKind`, `lendingOf`, `oneHourChoice`
 *   3. what a page's text layer holds       `PAGE_TEXT_SCRIPT` (in the page), `pageTextOf`
 *   4. what a search-inside call answered   `parseSearchInside`
 *
 * **What the looks measured, and what they did not.** Measured (runs 1 to 4, 22 December 2026, signed in, unborrowed): the account links; the lending labels
 * ("Borrow", "My loans", an info link; the 1-hour or 14-day choice is not visible before a click); the text layer of the unborrowed preview (some containers
 * filled, some empty: n5 to n10); that a top-level load is the only navigation; **and that the place stayed `n7` after a "Flip right" click in runs 3, 5 and 7
 * (unborrowed and borrowed), which is NOT evidence that a preview or a missing loan blocks a flip: run 8 (23 December, no loan) read what is under the click
 * point and found no element there, so the click had hit nothing (the control was outside the viewport or had no box).** Card AB1b4 clicks a control only where
 * `reachVerdict` says it is, and opens a leaf four or more away by its own address, so that a flip's effect can be read at all; it is unmeasured;
 * and that **`fulltext/inside.php` answers HTTP 200 with JSON
 * (`error`, `ia`, `indexed`, `matches`, `q`) whose `error` is a server-side traceback and `matches` empty**, so search-inside fails on the Archive's side without
 * a loan (probably the hOCR is private until one; not proven that a loan fixes it). NOT measured: a borrowed page's text layer, a successful search answer
 * (so `parseSearchInside` follows the BookReader's published shape, every field optional, anything else `unreadable`, never an empty success), the labels
 * after a click on "Borrow", the return control and the loan kind. All of those need one loan (AB1f).
 *
 * **14-day loans are not ours.** They are LCP-protected downloads (the manager's reading of the Terms): `oneHourChoice` returns a label only for a
 * 1-hour button and never for one that says days, download or an app, so AB1d cannot click the wrong choice by construction.
 */

/* ---------- 1. signed in ---------- */

export interface SignInFacts {
  loginLinkPresent: boolean;
  logOutLinkPresent: boolean;
  myLoansLinkPresent: boolean;
}
export type SignedIn = "signed_in" | "signed_out" | "unknown";

/** Signed in when the log-out or my-loans link is there; signed out only when the log-in link is there and neither of those is; else not known. */
export function signedInState(facts: SignInFacts | null | undefined): SignedIn {
  if (!facts) return "unknown";
  if (facts.logOutLinkPresent || facts.myLoansLinkPresent) return "signed_in";
  if (facts.loginLinkPresent) return "signed_out";
  return "unknown";
}

/* ---------- 2. the lending controls ---------- */

export type LendingKind = "borrow_1h" | "borrow_14d" | "borrow" | "return" | "waitlist" | "renew" | "read" | "download" | "my_loans" | "info" | "other";

/** What a control's label is. Order matters: the specific loan words before the general "borrow". */
export function lendingKind(label: string): LendingKind {
  const text = label.replace(/\s+/g, " ").trim().toLowerCase();
  if (text === "") return "other";
  if (/\b(return|give back)\b/.test(text)) return "return";
  if (/\b(wait ?list|join the wait|waiting list)\b/.test(text)) return "waitlist";
  if (/\brenew\b/.test(text)) return "renew";
  if (/\bmy loans\b/.test(text)) return "my_loans";
  if (/\b(get more info|more info|learn more|how (it|this) works|lending library)\b/.test(text) && !/^borrow/.test(text)) return "info";
  if (/\bdownload\b|\bepub\b|\bpdf\b|\badobe\b|\bapp\b/.test(text)) return "download";
  if (/\bborrow\b/.test(text)) {
    if (/\b(1|one)[ -]?hour\b/.test(text)) return "borrow_1h";
    if (/\b(14|fourteen)[ -]?days?\b/.test(text) || /\b2 weeks\b/.test(text)) return "borrow_14d";
    return "borrow";
  }
  if (/\b(read now|read online|continue reading|browse)\b/.test(text)) return "read";
  return "other";
}

export interface Lending {
  /** A control that starts a loan is there (the 1-hour one, an unspecified "Borrow", or the 14-day one). */
  canBorrow: boolean;
  /** The 1-hour button is named, or "Borrow" alone is there (its choice shows only after the click). */
  oneHourPossible: boolean;
  /** The 14-day choice is named: never clicked. */
  fourteenDayNamed: boolean;
  /** A "Return" control: a loan is open. */
  loaned: boolean;
  waitlist: boolean;
  myLoansLink: boolean;
  /** How many labels of each kind (names only, no label text beyond the kind). */
  kinds: Partial<Record<LendingKind, number>>;
}

export function lendingOf(labels: readonly string[]): Lending {
  const kinds: Partial<Record<LendingKind, number>> = {};
  for (const label of labels) {
    const kind = lendingKind(label);
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  const has = (kind: LendingKind) => (kinds[kind] ?? 0) > 0;
  return {
    canBorrow: has("borrow_1h") || has("borrow") || has("borrow_14d"),
    oneHourPossible: has("borrow_1h") || has("borrow"),
    fourteenDayNamed: has("borrow_14d"),
    loaned: has("return"),
    waitlist: has("waitlist"),
    myLoansLink: has("my_loans"),
    kinds,
  };
}

/**
 * The only label a loan click may be: the 1-hour choice (or a bare "Borrow", which opens the choice). Never a label that names days, a download, an
 * app, a wait list, a renewal or a return: those are other steps or not ours.
 */
export function oneHourChoice(label: string): boolean {
  const kind = lendingKind(label);
  return kind === "borrow_1h" || kind === "borrow";
}

/* ---------- 3. a page's text layer ---------- */

/** In the page: the text of each page container, as paragraphs of lines of words, with nothing else (no images, no coordinates). */
export const PAGE_TEXT_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const containers = roots.flatMap((root) => [...root.querySelectorAll(".BRpagecontainer")]);
  return containers.map((container) => {
    const layer = container.querySelector(".BRtextLayer") || container;
    const paragraphs = [...layer.querySelectorAll(".BRparagraphElement")];
    const blocks = paragraphs.length > 0 ? paragraphs : [layer];
    return {
      index: container.getAttribute("data-index"),
      pageNum: container.getAttribute("data-page-num"),
      paragraphs: blocks.map((block) => {
        const lines = [...block.querySelectorAll(".BRlineElement")];
        const parts = lines.length > 0 ? lines : [block];
        return parts.map((line) => [...line.querySelectorAll(".BRwordElement")].map((word) => word.textContent || "").join(" ").replace(/\s+/g, " ").trim());
      }),
    };
  });
})()`;

export interface RawPage {
  index: string | null;
  pageNum: string | null;
  paragraphs: string[][];
}

export interface PageText {
  /** The reader's leaf (`data-index`), a number; null where it did not say. */
  leaf: number | null;
  /** The reader's label for the page (`n7`, `page5`). */
  pageNum: string | null;
  text: string;
  words: number;
  /** No text at all: a blank page, or a text layer that has not loaded. The two cannot be told apart from here, so the caller must not say "blank". */
  empty: boolean;
}

// Zero-width and control characters the reader's layer can carry, and the soft hyphen.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\ufeff\u00ad]/g;

/** A line break inside a word ("exam-" / "ple") is joined; any other break is a space. */
function joinLines(lines: readonly string[]): string {
  let out = "";
  for (const raw of lines) {
    const line = raw.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
    if (line === "") continue;
    if (out === "") out = line;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(line)) out = out.slice(0, -1) + line;
    else out += " " + line;
  }
  return out;
}

export function pageTextOf(raw: RawPage): PageText {
  const text = raw.paragraphs
    .map((lines) => joinLines(lines))
    .filter((paragraph) => paragraph !== "")
    .join("\n\n")
    .normalize("NFC");
  const leaf = raw.index !== null && /^\d{1,6}$/.test(raw.index) ? Number(raw.index) : null;
  const words = text === "" ? 0 : text.split(/\s+/).length;
  return { leaf, pageNum: raw.pageNum, text, words, empty: words === 0 };
}

/** The pages in the reader's order (by leaf), each leaf once (the first with text wins over an empty duplicate), whatever order the containers were in. */
export function pagesOf(raws: readonly RawPage[]): PageText[] {
  const byLeaf = new Map<number, PageText>();
  const unnamed: PageText[] = [];
  for (const raw of raws) {
    const page = pageTextOf(raw);
    if (page.leaf === null) {
      unnamed.push(page);
      continue;
    }
    const seen = byLeaf.get(page.leaf);
    if (!seen || (seen.empty && !page.empty)) byLeaf.set(page.leaf, page);
  }
  return [...[...byLeaf.values()].sort((a, b) => a.leaf! - b.leaf!), ...unnamed];
}

/* ---------- 4. a search-inside answer ---------- */

export interface SearchMatch {
  /** The page the Archive named for the match (`par[0].page`): its numbering against the reader's leaves is for AB1d to measure. */
  page: number | null;
  /** The snippet with the Archive's `{{{hit}}}` marks removed. */
  snippet: string;
  hits: string[];
}

export type SearchInside =
  | { kind: "ok"; query: string | null; indexed: boolean | null; matches: SearchMatch[]; total: number }
  | { kind: "no_access" }
  | { kind: "rate_limited" }
  /**
   * The Archive's side failed. Either a 5xx, or (probe run 4, 22 December 2026: an unborrowed book, HTTP 200, JSON with the keys `error`, `ia`, `indexed`,
   * `matches`, `q`) a **200 whose `error` is not empty**: it held a Python traceback from their `inside-hocr` script, with `matches` empty. That is never
   * "0 hits": a caller that took it for none would tell a reader the book does not say the thing. `message` is the first line only, bounded, and never a path.
   */
  | { kind: "upstream"; status: number; message?: string }
  /** The body was not JSON, or JSON of a shape this parser does not know: never an empty success. */
  | { kind: "unreadable"; status: number; why: string };

export const MAX_MATCHES = 50;
const ERROR_CHARS = 80;

/** The first line of an error, bounded, with no path in it: the traceback's own lines name the Archive's servers' files and are not ours to keep. */
function errorLine(value: unknown): string {
  const first = String(typeof value === "string" ? value : "error").split(/\r?\n/)[0]!.replace(/\/[\w.\-/]+/g, "").replace(/\s+/g, " ").trim();
  return (first === "" ? "error" : first).slice(0, ERROR_CHARS);
}
const SNIPPET_CHARS = 300;

export function parseSearchInside(status: number, body: string): SearchInside {
  if (status === 429) return { kind: "rate_limited" };
  if (status === 401 || status === 403) return { kind: "no_access" };
  if (status >= 500) return { kind: "upstream", status };
  if (status < 200 || status >= 300) return { kind: "unreadable", status, why: `status ${status}` };
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { kind: "unreadable", status, why: "not JSON" };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { kind: "unreadable", status, why: "not an object" };
  const record = json as Record<string, unknown>;
  // Before anything else is read: an `error` that is not empty outranks an empty `matches`, which is what a failed search also carries.
  const failed = record["error"];
  if (failed !== undefined && failed !== null && failed !== "" && failed !== false) return { kind: "upstream", status, message: errorLine(failed) };
  const matches = record["matches"];
  if (!Array.isArray(matches)) return { kind: "unreadable", status, why: "no matches list" };
  const parsed: SearchMatch[] = [];
  for (const item of matches.slice(0, MAX_MATCHES)) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const text = typeof entry["text"] === "string" ? entry["text"] : "";
    const hits = [...text.matchAll(/\{\{\{([\s\S]*?)\}\}\}/g)].map((m) => m[1]!.trim()).filter(Boolean);
    const snippet = text.replace(/\{\{\{([\s\S]*?)\}\}\}/g, "$1").replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS);
    const par = Array.isArray(entry["par"]) ? entry["par"][0] : null;
    const page = par && typeof par === "object" && typeof (par as Record<string, unknown>)["page"] === "number" ? ((par as Record<string, unknown>)["page"] as number) : null;
    if (snippet !== "") parsed.push({ page, snippet, hits });
  }
  return {
    kind: "ok",
    query: typeof record["q"] === "string" ? record["q"].slice(0, 200) : null,
    indexed: typeof record["indexed"] === "boolean" ? record["indexed"] : null,
    matches: parsed,
    total: matches.length,
  };
}
