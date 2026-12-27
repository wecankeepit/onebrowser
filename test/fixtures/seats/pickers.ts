/**
 * Card au-c (the audit au1's Q3): pages in the form a site gives them, for the tests that fed the seat code a cleaner
 * page than any site does.
 *
 * - `installPage`: jsdom with an `innerText` that breaks lines between block elements and collapses white space as a
 *   page's CSS does (a two-line menu item is two block children, never a literal newline in one text node), and
 *   `getClientRects` empty for a hidden element, as the seat tests have always had it.
 * - `PICKERS`: each site's model picker open, with its mode switch, as the stored catalogs (24 November, 09:17Z to
 *   09:21Z) and the looks recorded in docs/api.md (cards w3, w3b, w3d, w3e, n6, pk1) describe them. Where a part was
 *   never measured, the fixture leaves it out and says so.
 * - `pickRead`: our reading's own `pick` code run on such a page, its answer as the stream would hand it on;
 *   `pickedRead`: the turn's own `picked` code the same way (card au-d).
 */
import { JSDOM } from "jsdom";
import type { SeatSite } from "../../../src/seats/catalog.ts";
import { READING_FNS, snippetsFor, TURN_FNS } from "../../../src/seats/snippets.ts";
import { SITE_DRIVERS } from "../../../src/seats/sites.ts";

/** Elements a page lays out as blocks (the user agent's own sheet); a custom element is inline unless styled. */
const BLOCK = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIALOG", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "MENU", "NAV", "OL", "PRE", "SECTION", "SUMMARY", "TABLE", "TR", "UL"]);

const hidden = (el: Element) => el.hasAttribute("hidden") || /display:\s*none/.test(el.getAttribute("style") ?? "");

/**
 * `innerText` as a page gives it, near enough for our fixtures (the HTML standard's "rendered text collection steps"):
 * white space collapsed to one space, none at a line's ends; a line break around each block, two around a paragraph,
 * one for a `br`; a `pre` kept as written, and so a contenteditable box, which the sites draw with `white-space:
 * pre-wrap` (ProseMirror's and Quill's own rule); nothing of a hidden element.
 */
export function innerTextOf(root: Element): string {
  const items: (string | number)[] = [];
  const walk = (node: Node, pre: boolean) => {
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      items.push(pre ? text : text.replace(/[ \t\n\r\f]+/g, " "));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (hidden(el) || el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
    if (el.tagName === "BR") return void items.push("\n");
    const lines = el.tagName === "P" ? 2 : BLOCK.has(el.tagName) ? 1 : 0;
    if (lines) items.push(lines);
    for (const child of el.childNodes) walk(child, pre || el.tagName === "PRE" || el.getAttribute("contenteditable") === "true");
    if (lines) items.push(lines);
  };
  for (const child of root.childNodes) walk(child, root.tagName === "PRE" || root.getAttribute("contenteditable") === "true");
  // Required line breaks: none at either end, the most of a run where they meet.
  while (typeof items[0] === "number") items.shift();
  while (typeof items.at(-1) === "number") items.pop();
  let out = "";
  let pending = 0;
  for (const item of items) {
    if (typeof item === "number") pending = Math.max(pending, item);
    else {
      if (pending) out = out.replace(/ +$/, "") + "\n".repeat(pending);
      out += pending ? item.replace(/^ +/, "") : item;
      pending = 0;
    }
  }
  // A collapsed space at a line's start or end is not rendered; nor two in a row across elements. Text kept as written
  // (pre, a box) is left as it is.
  if (root.tagName === "PRE" || root.getAttribute("contenteditable") === "true") return out;
  return out
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n");
}

/** jsdom with a page's `innerText` and the seat tests' boxes (none for a hidden element). */
export function installPage(dom: JSDOM): JSDOM {
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return innerTextOf(this); }, configurable: true });
  dom.window.Element.prototype.getClientRects = function (this: Element) {
    return (this.closest('[hidden],[style*="display: none"]') ? [] : [{}]) as unknown as DOMRectList;
  };
  return dom;
}

/** A picker item: its label, and its description as a second block line where the site shows one. */
const item = (role: "menuitemradio" | "menuitemcheckbox", label: string, description: string | null, checked: boolean) =>
  `<div role="${role}" aria-checked="${checked}"><div>${label}</div>${description ? `<div>${description}</div>` : ""}</div>`;

/** The state a picker is drawn in. */
export interface PickerState {
  /** The mode the switch shows. */
  mode: string;
  /** The checked model's label, as the picker lists it. */
  model: string;
  /** The effort: a slider's stop (chatgpt.com) or a checked level's name (gemini); null where none is drawn. */
  effort: number | string | null;
  /** Card SE1b: the slider's own line as the menu draws it ("Instant, 1 of 3."), a text of the menu; none where not drawn. */
  line?: string;
  /** A slider of another count of stops than the site's own (a site that changed: card au-a's finding 19). */
  stops?: number;
  /**
   * The checked model's description line, where the site's own is not the one to draw (chatgpt.com's named models
   * carry none as measured; a test may give one).
   */
  description?: string;
  /** Checked items of another shown menu that stands before the picker in the page (a tools menu's "Memory"). */
  before?: string[];
  /**
   * Card G2 (worker one's look of 15:10Z, 15 December 2026): gemini's rows as the page draws them since 15 December: an icon's name as a
   * text child ("check_small" before a checked row's label, "keyboard_arrow_right" after "Thinking level"), an "Auto" row first, and the
   * thinking level's current word on its entry.
   */
  icons?: boolean;
  /** With `icons`: the thinking level's own list not opened (a hover that did not open it); the level shows only on its entry's second line. */
  closed?: boolean;
}

/** The checked items of a menu standing before the picker, where a state names them. */
const beforeMenu = (before: string[] | undefined) => (before?.length ? `<div role="menu">${before.map((b) => item("menuitemcheckbox", b, null, true)).join("")}</div>` : "");
/** A model list with the checked model in it, at the end where the site's own list does not hold it (a test's catalog). */
const withModel = <T,>(list: T[], model: string, has: (entry: T) => boolean, make: () => T) => (list.some(has) ? list : [...list, make()]);

/**
 * Each site's open model picker with its mode switch. Every part from the stored catalog or a recorded look:
 * - chatgpt.com (pk1, w3, w3b, n6): a header switch "Chat"/"Work" of pressed buttons; the picker's models as
 *   menuitemradio, "Default" with its description line (w3e: "Recommended set of models", turn 220); Chat's named
 *   models one line (turns 215, 216); whether Work's named models carry a description is not measured: drawn without
 *   one. The effort a slider (Work five stops, measured 19:44Z on 23 November; Chat three).
 * - gemini.google.com (w3, w3d, w3e): a Chat/Task switch of pressed buttons under the box; models as two-line items
 *   ("Everyday help" / "4 Hydrogen"); in Chat the "Thinking level" list hovered open beside them, its levels two-line
 *   items ("Low" / "Fast and efficient", measured 00:33Z on 24 November). Task has no level.
 * - claude.ai (w3b): a radiogroup at the top of the sidebar, "Claude" and "Code", shown as icons (their aria-label
 *   only); the model picker's items with a description line. Where claude.ai's effort sits in its picker is not
 *   measured (finding 25 of the audit), so no effort is drawn.
 */
export const PICKERS: Record<SeatSite, (state: PickerState) => string> = {
  "chatgpt.com": ({ mode, model, effort, stops, line, description, before }) => {
    const own = mode === "work" ? ["Default", "GPT-6 Luna", "GPT-6.2 Astra", "GPT-6.2 Sol", "GPT-6.1 Sol", "GPT-6.1 Terra", "GPT-6 Astra", "GPT-6 Sol", "GPT-5.6 Sol", "GPT-5.6 Terra", "GPT-5.6 Luna"] : ["GPT-6.2", "GPT-6", "GPT-5.6 Sol"];
    const models = withModel(own, model, (m) => m === model, () => model);
    const max = (stops ?? (mode === "work" ? 5 : 3)) - 1;
    const describe = (m: string) => (m === model && description !== undefined ? description : m === "Default" ? "Recommended set of models" : null);
    return [
      `<header><button aria-pressed="${mode === "chat"}">Chat</button><button aria-pressed="${mode === "work"}">Work</button></header>`,
      beforeMenu(before),
      `<div role="menu">${models.map((m) => item("menuitemradio", m, describe(m), m === model)).join("")}`,
      typeof effort === "number" ? `<div role="slider" aria-valuenow="${effort}" aria-valuemax="${max}"></div>${line ? `<div>${line}</div>` : ""}` : "",
      `</div>`,
    ].join("");
  },
  "gemini.google.com": ({ mode, model, effort, description, before, icons, closed }) => {
    if (icons) {
      const row = (label: string, note: string, checked: boolean, lock = false) => `<div role="menuitemradio" aria-checked="${checked}">${checked ? "<span>check_small</span>" : ""}<div>${label}</div><div>${note}</div>${lock ? "<span>lock</span>" : ""}</div>`;
      const named = withModel<[string, string]>([["Everyday help", "4 Hydrogen"], ["Deeper analysis", "4 Neon"], ["Code &amp; complex work", "4 Carbon"]], model, ([m]) => m.replace("&amp;", "&") === model, () => [model, description ?? "4 Hydrogen"]).map(([m, d]): [string, string] => [m, description !== undefined && m.replace("&amp;", "&") === model ? description : d]);
      const levels: [string, string][] = [["Low", "Fast and efficient"], ["Medium", "Balanced depth"], ["High", "Extra thorough"]];
      return [
        beforeMenu(before),
        `<div role="menu">${row("Auto", "Adapts to your needs", false)}${named.map(([m, d]) => row(m, d, m.replace("&amp;", "&") === model, m.startsWith("Code"))).join("")}<div role="menuitem"><div>Thinking level</div><div>${typeof effort === "string" ? effort : "Low"}</div><span>keyboard_arrow_right</span></div></div>`,
        mode === "chat" && typeof effort === "string" && !closed ? `<div role="menu">${levels.map(([l, d]) => row(l, d, l === effort)).join("")}</div>` : "",
        `<div class="ql-editor" contenteditable="true"></div><div><button aria-pressed="${mode === "chat"}">Chat</button><button aria-pressed="${mode === "task"}">Task</button></div>`,
      ].join("");
    }
    // A test catalog's model (as "All-around help") drawn with the measured second line's form, "4 Hydrogen".
    const models = withModel<[string, string]>([["Everyday help", "4 Hydrogen"], ["Deeper analysis", "4 Neon"], ["Code &amp; complex work", "4 Carbon"]], model, ([m]) => m.replace("&amp;", "&") === model, () => [model, description ?? "4 Hydrogen"]).map(([m, d]): [string, string] => [m, description !== undefined && m.replace("&amp;", "&") === model ? description : d]);
    // Low's second line measured 00:33Z, 24 November; Medium's and High's are not recorded (the turn tests' words).
    const levels: [string, string][] = [["Low", "Fast and efficient"], ["Medium", "Balanced depth"], ["High", "Extra thorough"]];
    return [
      beforeMenu(before),
      `<div role="menu">${models.map(([m, d]) => item("menuitemradio", m, d, m.replace("&amp;", "&") === model)).join("")}<div role="menuitem">Thinking level</div></div>`,
      mode === "chat" && typeof effort === "string" ? `<div role="menu">${levels.map(([l, d]) => item("menuitemradio", l, d, l === effort)).join("")}</div>` : "",
      `<div class="ql-editor" contenteditable="true"></div><div><button aria-pressed="${mode === "chat"}">Chat</button><button aria-pressed="${mode === "task"}">Task</button></div>`,
    ].join("");
  },
  "claude.ai": ({ mode, model }) => {
    const models: [string, string][] = [["Fable 5.2", "Most capable"], ["Opus 5.5", "For complex tasks"], ["Sonnet 5.5", "Smart, efficient model for everyday use"], ["Haiku 5.5", "Fastest for quick answers"]];
    return [
      `<nav><div role="radiogroup"><button role="radio" aria-checked="${mode === "chat"}" aria-label="Claude"></button><button role="radio" aria-checked="${mode === "code"}" aria-label="Code"></button></div></nav>`,
      `<div role="menu">${models.map(([m, d]) => item("menuitemradio", m, d, m === model)).join("")}</div>`,
    ].join("");
  },
};

/** The page a site's reading starts on (its host only matters to the code). */
const URLS: Record<SeatSite, string> = { "chatgpt.com": "https://chatgpt.com/", "gemini.google.com": "https://gemini.google.com/app", "claude.ai": "https://claude.ai/new" };

/** A code run on `html` after its bootstrap, awaited where the browser tool would await it. */
async function runOn(site: SeatSite, boot: string, code: string, html: string): Promise<string> {
  const dom = installPage(new JSDOM(`<!doctype html><body>${html}</body>`, { url: URLS[site], runScripts: "outside-only" }));
  dom.window.eval(boot);
  return String(await (code.startsWith("await ") ? dom.window.eval(code.slice("await ".length)) : dom.window.eval(code)));
}

/** Our reading's `pick` code for `mode`, run on `html` after the reading's bootstrap: its answer, as the stream hands it on. */
export async function pickRead(site: SeatSite, name: string, mode: string, html: string): Promise<string> {
  const s = snippetsFor(SITE_DRIVERS[site], name, READING_FNS);
  return runOn(site, s.boot!, s.pick(mode), html);
}

/**
 * Card au-d: the turn's own `picked` code on the picker a state draws, after the turn's bootstrap; parsed. The call is
 * not awaited by the browser tool, so it is run at once here.
 */
export function pickedRead(site: SeatSite, name: string, state: PickerState): { seat: "picked"; checked: string[]; items: string[]; slider: { now: number; max: number } | null; line?: string | null } {
  const s = snippetsFor(SITE_DRIVERS[site], name, TURN_FNS);
  const dom = installPage(new JSDOM(`<!doctype html><body>${PICKERS[site](state)}</body>`, { url: URLS[site], runScripts: "outside-only" }));
  dom.window.eval(s.boot!);
  return JSON.parse(String(dom.window.eval(s.picked!)));
}
