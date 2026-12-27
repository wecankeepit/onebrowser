/**
 * Card AB1f1 (contract proposals/ia-borrow.md; the manager's rulings of 22 December 2026): the real `Reader` of the loan lifecycle, over the `iarchive`
 * profile's own background tab. Exported and NOT wired: nothing in `main.ts` builds it, the route stays `not_enabled`, no config names the profile.
 *
 * **The tab.** `readerFactory` is handed a way to open a page (`openPage`: in the daemon, `registryPageOpener`, which wakes the profile and opens a
 * *background* tab by target id, as the fetch route does, never a foreground one) and makes one `CdpReader` for each request or wake. The runner closes it
 * (`close()`, once per exit); the reader never touches a tab it did not open. A page that cannot be opened is an error, never a fallback to another tab.
 *
 * **One press.** `#press` is the only place in this file that clicks. It reads what is at the point (`clickTargetScript`), applies `reachVerdict`
 * (`exact` for the loan step's borrow and return, so an overlay "Borrow for 14 days" cannot pass for "Borrow"; substring for the flip and the search
 * control), and clicks only if the verdict allows it; else it answers `false` and nothing is pressed. A source test pins that `mouseClick(` appears once.
 *
 * **A 429 on any archive.org response.** The page's responses are watched, all of them (documents, scripts, images, XHR, the inside call): a 429 (with its
 * Retry-After), a refused or dropped connection, and 5xx answers go to `told` (`HomeArchive.told`), and a stop raises a flag; the next call of any kind
 * throws `IArchiveStopped` before anything is done. A challenge met by this tab (a 403 or 503 document) raises `ReaderChallenge` the same way, and
 * nothing presses anything after it, a return included.
 *
 * **A search answer is ours.** Only a `/fulltext/inside.php` response that arrived after this search began, with `q` equal to our phrase, is read; an older
 * response (a previous search's) is never taken for it.
 *
 * **Nothing kept.** Page text is returned to the runner and nowhere else: no error, event or log here carries any (errors name the step, not the page).
 *
 * **Double counting (ruled).** A top-level navigation (open, reload) is recorded by the navigation watch on the `home-archive` base and the runner also takes
 * a `page` step before it: two base slots for one navigation. That errs on the slow side and is accepted; marking the tab so the watch skips it would be an
 * opening to guard.
 */
import type { Browser, BrowserContext, Page } from "playwright-core";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { IArchiveStopped } from "./index.ts";
import { clickTargetScript, FACTS_SCRIPT, MARK_INPUTS_SCRIPT, NEW_INPUT_SCRIPT, NEXT_POINT_SCRIPT, READER_STATE_SCRIPT, reachVerdict, safeToTurn, SEARCH_POINT_SCRIPT, type ReachTarget } from "./probe.ts";
import { LOAN_CONTROLS_SCRIPT, LOAN_TIMER_SCRIPT, type Control } from "./loan.ts";
import { PAGE_TEXT_SCRIPT, pagesOf, signedInState, type RawPage, type SignedIn, type SignInFacts } from "./reader.ts";
import { ReaderFailure, type IdentityRefusal, type Reader } from "./lifecycle.ts";
import { pendingChallengeFor } from "../challenge/pending.ts";
import type { Registry } from "../registry/index.ts";
import { retryAfterMs, type ArchiveAnswer } from "../home-archive/index.ts";
import { classify } from "../challenge/classify.ts";

/** What the reader needs of a page: the narrowest thing a fake can be and the Playwright page can be adapted to. */
export interface ReaderResponse {
  url: string;
  status: number;
  /** The resource type (`document`, `script`, `image`, `xhr`, `fetch`, ...). */
  type: string;
  headers: Record<string, string>;
  body(): Promise<string>;
}

export interface ReaderPage {
  goto(url: string): Promise<void>;
  reload(): Promise<void>;
  /** Evaluate an expression in the page and return its (JSON) value. */
  evaluate(script: string): Promise<unknown>;
  /** The page's address now (after redirects and the reader's own history changes). */
  url(): string;
  mouseClick(x: number, y: number): Promise<void>;
  insertText(text: string): Promise<void>;
  pressEnter(): Promise<void>;
  onResponse(handler: (response: ReaderResponse) => void): () => void;
  onFailure(handler: (failure: { url: string; error: string }) => void): () => void;
  close(): Promise<void>;
}

/** A challenge met by this tab's own page: the work ends, and nothing presses anything after it. */
export class ReaderChallenge extends Error {
  constructor() {
    super("archive.org put up a challenge on the reader's tab");
    this.name = "ReaderChallenge";
  }
}

/** The tab landed on a page that is not our item's (a redirect to another item): everything ends, a return included, and the row goes to the sweep. */
export class ReaderAstray extends Error {
  constructor() {
    super("the reader's tab is not on its item's page");
    this.name = "ReaderAstray";
  }
}

/** A step of the reader that did not work, named, never with the page's words. */
export class ReaderStepFailed extends Error {
  readonly step: string;
  constructor(step: string) {
    super(`the reader's ${step} step failed`);
    this.name = "ReaderStepFailed";
    this.step = step;
  }
}

export const FLIP_SETTLE_MS = 1_500;
export const SEARCH_WAIT_MS = 15_000;
const SEARCH_POLL_MS = 250;
/** A held leaf with no words may not have filled yet (1.5 s after a flip is short): read again up to this long before calling it empty. */
export const LEAF_FILL_MS = 6_000;
const LEAF_POLL_MS = 500;
/** The reader and `ia-book-actions` render late (the probe waits 8 s): poll up to this long for a definite sign-in state and the lending section. */
export const PAGE_READY_MS = 12_000;
const READY_POLL_MS = 1_000;
/** The search field, after the control that opens it is pressed (the probe used 4 s). */
export const SEARCH_FIELD_MS = 4_000;
/** What the ladder's classifier needs of the document the tab is on. */
export const DOCUMENT_SCRIPT = "({ title: document.title, html: document.documentElement.outerHTML.slice(0, 400000) })";
const ARCHIVE_HOST = /(^|\.)archive\.org$/i;
const INSIDE_PATH = /\/fulltext\/inside\.php/;

/** The previous-page control, by label: the mirror of `safeToTurn`, and nothing that could take, return or leave a loan. */
export function safeToTurnBack(label: string): boolean {
  const text = label.trim().toLowerCase();
  if (text === "" || text.length > 60) return false;
  if (/(borrow|return|loan|waitlist|wait list|join|renew|download|read\s*now|log\s*in|log\s*out|sign|donate|delete|remove|upload|share|flag|report|favorite|review|search|zoom|fullscreen|full screen|first|start|beginning|next|right|forward)/.test(text)) return false;
  return /\b(previous page|previous|flip left|page left|turn page back|prev)\b/.test(text);
}

/**
 * `NEXT_POINT_SCRIPT` with its label test turned round: the reader's own previous-page control, found the same way and scrolled into view the same way. A
 * string replace that does nothing would leave the *next* control to be pressed for a previous-page flip, so each replacement must change the script, and
 * the module does not load if it did not.
 */
export function derivePrevScript(next: string): string {
  const swaps: Array<[string, string]> = [
    ['/\\b(next page|next|flip right|page right|turn page)\\b/i.test(c.label) && !/(last|end|rightmost|search)/i.test(c.label + " " + c.el.className)', '/\\b(previous page|previous|flip left|page left|turn page back|prev)\\b/i.test(c.label) && !/(first|start|leftmost|search)/i.test(c.label + " " + c.el.className)'],
    ['(/book_right\\b/.test(el.className) ? "flip right" : "")', '(/book_left\\b/.test(el.className) ? "flip left" : "")'],
  ];
  let out = next;
  for (const [from, to] of swaps) {
    const changed = out.replace(from, to);
    if (changed === out) throw new Error("cdp-reader: NEXT_POINT_SCRIPT changed; the previous-page script cannot be derived from it");
    out = changed;
  }
  return out;
}

export const PREV_POINT_SCRIPT = derivePrevScript(NEXT_POINT_SCRIPT);

/**
 * The profile facts the ladder's `classify` is given: the class and login URLs the probes ran it with (`scripts/ia-probe.mjs` passes the `iarchive`
 * profile's own: a `subs` profile with no `login_urls`), which recorded classification `null` on the real lent page in probes 5 and 6. The same here, so
 * what the reader calls a challenge is what the probes measured as none. Unmeasured: a signed-out details page under the `subs` password rule.
 */
const LADDER_PROFILE = { class: "subs", login_urls: [] } as const;

const titleOf = (html: string): string => /<title[^>]*>([^<]{0,200})/i.exec(html)?.[1]?.trim() ?? "";
const lowerKeys = (headers: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));

const isArchive = (url: string): boolean => {
  try {
    return ARCHIVE_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

export interface CdpReaderDeps {
  page: ReaderPage;
  /** `HomeArchive.told`: what an Archive request came back as. Returns the reason when it stopped the identity. */
  told: (answer: ArchiveAnswer, kind?: undefined, retryAfterMs?: number | null) => string | null;
  /** The `home-archive` stop's end in epoch ms, or 0. */
  stoppedUntil: () => number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
}

export class CdpReader implements Reader {
  readonly #deps: CdpReaderDeps;
  readonly #page: ReaderPage;
  #stop: { until: number; reason: string } | null = null;
  #pending: Array<Promise<void>> = [];
  /** The status of the latest 5xx document seen since the last navigation began; 0 when none. */
  #lastDocument = 0;
  /** The item the tab was opened on: a reload or an open that lands on another item's page ends everything. */
  #item: string | null = null;
  #astray = false;
  /** The latest document response of archive.org's: its status and headers, for the classifier. */
  #document: { status: number; headers: Record<string, string> } = { status: 200, headers: {} };
  #challenged = false;
  #closed = false;
  #responses: Array<{ seq: number; response: ReaderResponse }> = [];
  #seq = 0;
  readonly #unsubscribe: Array<() => void> = [];

  constructor(deps: CdpReaderDeps) {
    this.#deps = deps;
    this.#page = deps.page;
    this.#unsubscribe.push(this.#page.onResponse((response) => this.#seen(response)));
    this.#unsubscribe.push(this.#page.onFailure((failure) => this.#failed(failure)));
  }

  /* ---------- what the page's network says ---------- */

  #seen(response: ReaderResponse): void {
    if (!isArchive(response.url)) return;
    this.#responses.push({ seq: (this.#seq += 1), response });
    if (response.type === "document") this.#document = { status: response.status, headers: response.headers };
    if (this.#responses.length > 200) this.#responses.shift();
    const status = response.status;
    if (status === 429) {
      const header = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
      this.#told(429, retryAfterMs(header, this.#deps.now()));
      return;
    }
    if (status === 403 && response.type === "document") {
      // A refusal, whatever the page says.
      this.#challenge(`archive.org answered the reader's tab with 403 on a document`);
      return;
    }
    if (status >= 500 && response.type === "document") {
      // A bare 5xx is the Archive overloaded, not a wall: only what the ladder's own `classify` names a challenge or a refusal is one. Else it is told
      // (three in a row stop home-archive) and the navigation that brought it fails as upstream; the return stays allowed.
      this.#lastDocument = status;
      this.#pending.push(this.#classified(response));
      return;
    }
    if (status >= 500) this.#told(status, null);
    else if (response.type === "document" || response.type === "xhr" || response.type === "fetch") this.#told(status, null);
  }

  #challenge(why: string): void {
    this.#challenged = true;
    this.#deps.record({ level: "warn", type: "ia_borrow.reader_challenge", msg: `${why}; the work ends and nothing is pressed` });
  }

  /** A 5xx document: its body goes to the ladder's classifier (the body is read here and kept nowhere). */
  async #classified(response: ReaderResponse): Promise<void> {
    const body = await response.body().catch(() => "");
    const found = classify({ requested_url: response.url, final_url: response.url, title: titleOf(body), html: body, status: response.status, headers: lowerKeys(response.headers) }, LADDER_PROFILE);
    if (found !== null) this.#challenge(`archive.org answered the reader's tab with ${response.status} on a document that the challenge ladder names (${found.kind})`);
    else this.#told(response.status, null);
  }

  #failed(failure: { url: string; error: string }): void {
    if (!isArchive(failure.url)) return;
    if (/ERR_CONNECTION_REFUSED/.test(failure.error)) this.#told("refused", null);
    else if (/ERR_CONNECTION_(RESET|CLOSED|ABORTED)|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT/.test(failure.error)) this.#told("dropped", null);
  }

  #told(answer: ArchiveAnswer, asked: number | null): void {
    const reason = this.#deps.told(answer, undefined, asked);
    if (reason !== null) this.#stop = { until: Math.max(this.#deps.stoppedUntil(), this.#deps.now() + 1), reason };
  }

  /**
   * Before every call: a challenge ends everything, a return included (nothing presses anything after it). A stop seen on any response ends the *work*
   * (`open`, `flip`, `read`, `search`, `place`): the calls of the loan step (`controls`, `click`, `timer`, `reload`) leave it to the runner's budget, which
   * lets a request's own return past a stop, once, and nothing else.
   */
  async #guard(work = true): Promise<void> {
    await this.#settle();
    if (this.#closed) throw new ReaderStepFailed("closed page");
    if (this.#challenged) throw new ReaderChallenge();
    if (this.#astray) throw new ReaderAstray();
    if (!work) return;
    const until = this.#deps.stoppedUntil();
    if (this.#stop !== null || until > this.#deps.now()) throw new IArchiveStopped(Math.max(until, this.#stop?.until ?? 0), this.#stop?.reason ?? "stopped");
  }

  /** Waits for the classification of any error document seen so far. */
  async #settle(): Promise<void> {
    while (this.#pending.length > 0) await Promise.all(this.#pending.splice(0));
  }

  /**
   * After a navigation: what it brought can have stopped the identity, put up a challenge, been a bare 5xx (the step fails as upstream), landed on another
   * item's page, or been a challenge served as a 200 document. `inspect` (open and reload) looks at the page itself for the last two.
   */
  async #after(work: boolean, failOnUpstream: boolean, inspect = false): Promise<void> {
    await this.#guard(work);
    const status = this.#lastDocument;
    this.#lastDocument = 0;
    if (failOnUpstream && status >= 500) throw new ReaderStepFailed("upstream");
    if (inspect && status < 500) {
      this.#landed();
      if (!this.#astray) await this.#looksLikeAChallenge();
      await this.#guard(work);
    }
  }

  /** The tab is on `/details/<our item>`, nothing else; the reader's own `/page/n7` after it is ours too. */
  #landed(): void {
    if (this.#item === null) return;
    let where: URL;
    try {
      where = new URL(this.#page.url());
    } catch {
      this.#astray = true;
      return;
    }
    const parts = where.pathname.split("/").filter((part) => part !== "");
    let item = "";
    try {
      item = decodeURIComponent(parts[1] ?? "");
    } catch {
      item = "";
    }
    if (!ARCHIVE_HOST.test(where.hostname) || parts[0] !== "details" || item !== this.#item) {
      this.#astray = true;
      this.#deps.record({ level: "warn", type: "ia_borrow.reader_astray", msg: "the reader's tab is not on its item's page; the work ends and nothing is pressed" });
    }
  }

  /** The document the tab is on, through the ladder's own classifier (a 200 page can be the wall); the page is read here and kept nowhere. */
  async #looksLikeAChallenge(): Promise<void> {
    const snapshot = (await this.#page.evaluate(DOCUMENT_SCRIPT).catch(() => null)) as { title?: string; html?: string } | null;
    if (!snapshot || typeof snapshot.html !== "string") return;
    const url = this.#page.url();
    const found = classify({ requested_url: url, final_url: url, title: snapshot.title ?? "", html: snapshot.html, status: this.#document.status, headers: lowerKeys(this.#document.headers) }, LADDER_PROFILE);
    if (found === null) return;
    // A signed-out details page can carry a password field, which the ladder calls a login wall: the sign-in state is read first, and a page that says it is
    // signed out is the runner's `not_signed_in`. Every other kind (a Cloudflare page, a captcha, a refusal) still wins.
    if (found.kind === "login") {
      const facts = (await this.#page.evaluate(FACTS_SCRIPT).catch(() => null)) as { signIn?: SignInFacts } | null;
      if (signedInState(facts?.signIn) === "signed_out") return;
    }
    this.#challenge(`the page the reader's tab is on is one the challenge ladder names (${found.kind})`);
  }

  /* ---------- the Reader ---------- */

  async open(item: string): Promise<{ signedIn: SignedIn }> {
    await this.#guard();
    this.#item = item;
    this.#lastDocument = 0;
    await this.#page.goto(`https://archive.org/details/${encodeURIComponent(item)}`).catch(() => {
      throw new ReaderStepFailed("open");
    });
    await this.#after(true, true, true);
    // The reader and the lending section render late (the probe waits 8 s): a definite sign-in state AND the lending section, or the page is not ready.
    const until = this.#deps.now() + PAGE_READY_MS;
    for (;;) {
      const facts = (await this.#page.evaluate(FACTS_SCRIPT)) as { signIn?: SignInFacts } | null;
      const state = signedInState(facts?.signIn);
      // The lending section is the loan controls inside `<ia-book-actions>` (`where: "actions"`; runs 5 and 7 measured "Borrow" and "Return now" there). Not
      // `facts.actions.labels` (it was [] on the live page, fully rendered) and not `lendingLabels` ("My loans" is in the site's menu, before the section).
      const controls = (await this.#page.evaluate(LOAN_CONTROLS_SCRIPT)) as Array<{ where?: string }> | null;
      const lending = Array.isArray(controls) && controls.some((control) => control?.where === "actions");
      if (state !== "unknown" && lending) return { signedIn: state };
      // The full wait is spent before either answer (a page may show signed out before it settles). Then: read as signed out with no lending control is
      // `signed_out` (the owner can act on that: sign in); an unknown state, or signed in with no lending section, is `page_not_ready`.
      if (this.#deps.now() >= until) {
        if (state === "signed_out") return { signedIn: "signed_out" };
        throw new ReaderFailure("page_not_ready");
      }
      await this.#deps.sleep(READY_POLL_MS);
      await this.#guard();
    }
  }

  async controls(): Promise<Control[]> {
    await this.#guard(false);
    const list = await this.#page.evaluate(LOAN_CONTROLS_SCRIPT);
    return Array.isArray(list) ? (list as Control[]) : [];
  }

  /** The loan step's click (borrow and return): the label at the point must be the control's own. */
  async click(point: { x: number; y: number; label: string }): Promise<boolean> {
    return this.#press(point, { label: point.label, exact: true });
  }

  async timer(): Promise<unknown> {
    await this.#guard(false);
    return this.#page.evaluate(LOAN_TIMER_SCRIPT);
  }

  async reload(): Promise<void> {
    await this.#guard(false);
    this.#lastDocument = 0;
    await this.#page.reload().catch(() => {
      throw new ReaderStepFailed("reload");
    });
    // A stop this reload brought is the runner's to see at its next step; a challenge it brought ends everything here. A bare 5xx on it is told and
    // does not stop the return: the runner's own check of the loan decides (it reads the page, or finds nothing and does not confirm).
    await this.#after(false, false, true);
  }

  async place(): Promise<{ index: number | null; held: number[] }> {
    await this.#guard();
    const state = (await this.#page.evaluate(READER_STATE_SCRIPT)) as { path?: string | null; index?: number | null; containers?: string } | null;
    const fromPath = state?.path && /^n?(\d{1,6})$/.exec(state.path) ? Number(/^n?(\d{1,6})$/.exec(state.path)![1]) : null;
    const index = typeof state?.index === "number" ? state.index : fromPath;
    const held = String(state?.containers ?? "")
      .split(",")
      .filter((part) => /^\d{1,6}$/.test(part))
      .map(Number);
    return { index, held };
  }

  async flip(direction: "next" | "prev"): Promise<boolean> {
    await this.#guard();
    const found = (await this.#page.evaluate(direction === "next" ? NEXT_POINT_SCRIPT : PREV_POINT_SCRIPT)) as { label?: string; x?: number; y?: number } | null;
    if (!found || typeof found.x !== "number" || typeof found.y !== "number" || typeof found.label !== "string") return false;
    if (!(direction === "next" ? safeToTurn(found.label) : safeToTurnBack(found.label))) return false;
    const pressed = await this.#press({ x: found.x, y: found.y, label: found.label }, { label: found.label });
    if (pressed) await this.#deps.sleep(FLIP_SETTLE_MS);
    await this.#after(true, false);
    return pressed;
  }

  async read(leaf: number): Promise<{ text: string; via: "layer" | "ocr" } | null> {
    // A leaf the reader holds with no words may not have filled yet (1.5 s after a flip is short): look again, up to 6 s, before it is called empty.
    const until = this.#deps.now() + LEAF_FILL_MS;
    for (;;) {
      await this.#guard();
      const raws = (await this.#page.evaluate(PAGE_TEXT_SCRIPT)) as RawPage[] | null;
      const page = pagesOf(Array.isArray(raws) ? raws : []).find((candidate) => candidate.leaf === leaf);
      if (!page) return null;
      if (!page.empty || this.#deps.now() >= until) return { text: page.text, via: "layer" };
      await this.#deps.sleep(LEAF_POLL_MS);
    }
  }

  async search(_item: string, phrase: string): Promise<{ status: number; body: string }> {
    await this.#guard();
    await this.#page.evaluate(MARK_INPUTS_SCRIPT);
    const point = (await this.#page.evaluate(SEARCH_POINT_SCRIPT)) as { kind?: string; label?: string; x?: number; y?: number } | null;
    if (!point || typeof point.x !== "number" || typeof point.y !== "number") throw new ReaderStepFailed("search control");
    // Only responses that arrive after this point can be this search's.
    const since = this.#seq;
    let field = point;
    if (point.kind === "control") {
      if (!(await this.#press({ x: point.x, y: point.y, label: point.label ?? "search" }, { label: "search" }))) throw new ReaderStepFailed("search control press");
      // The field comes up after the control is pressed (the probe waited 4 s): poll for it.
      const fieldBy = this.#deps.now() + SEARCH_FIELD_MS;
      field = null as unknown as typeof point;
      for (;;) {
        await this.#deps.sleep(SEARCH_POLL_MS);
        await this.#guard();
        const seen = (await this.#page.evaluate(NEW_INPUT_SCRIPT)) as typeof point;
        if (seen && typeof seen.x === "number" && typeof seen.y === "number") {
          field = seen;
          break;
        }
        if (this.#deps.now() >= fieldBy) throw new ReaderStepFailed("search field");
      }
    }
    if (!(await this.#press({ x: field.x!, y: field.y!, label: "" }, { field: true }))) throw new ReaderStepFailed("search field press");
    await this.#page.insertText(phrase);
    await this.#page.pressEnter();
    const until = this.#deps.now() + SEARCH_WAIT_MS;
    for (;;) {
      await this.#guard();
      const match = this.#responses.find((entry) => entry.seq > since && INSIDE_PATH.test(entry.response.url) && queryOf(entry.response.url) === phrase);
      if (match) {
        const body = await match.response.body().catch(() => "");
        return { status: match.response.status, body };
      }
      if (this.#deps.now() >= until) return { status: 0, body: "" };
      await this.#deps.sleep(SEARCH_POLL_MS);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const stop of this.#unsubscribe.splice(0)) stop();
    await this.#page.close().catch(() => undefined);
  }

  /**
   * The only click in this file. The point is read first, the verdict applied, and the page pressed only if it allows it; a refusal presses nothing and
   * says `false`.
   */
  async #press(point: { x: number; y: number; label: string }, expected: { label?: string; field?: boolean; exact?: boolean }): Promise<boolean> {
    await this.#guard(false);
    const target = (await this.#page.evaluate(clickTargetScript(point.x, point.y))) as ReachTarget | null;
    const verdict = reachVerdict(target, point, expected);
    if (!verdict.ok) return false;
    await this.#page.mouseClick(point.x, point.y);
    return true;
  }
}

/** The `q` of an inside call's address, decoded; null where it has none. */
export function queryOf(url: string): string | null {
  try {
    return new URL(url).searchParams.get("q");
  } catch {
    return null;
  }
}

/* ---------- the daemon's side: opening the tab, and reading the identity ---------- */

/** The Playwright page as a `ReaderPage`. Thin on purpose: every decision is in `CdpReader`, which the tests drive with a fake. */
export function playwrightReaderPage(page: Page): ReaderPage {
  return {
    goto: async (url) => void (await page.goto(url, { waitUntil: "domcontentloaded" })),
    reload: async () => void (await page.reload({ waitUntil: "domcontentloaded" })),
    evaluate: (script) => page.evaluate(script),
    url: () => page.url(),
    mouseClick: (x, y) => page.mouse.click(x, y),
    insertText: (text) => page.keyboard.insertText(text),
    pressEnter: () => page.keyboard.press("Enter"),
    onResponse: (handler) => {
      const listener = (response: import("playwright-core").Response) =>
        handler({ url: response.url(), status: response.status(), type: response.request().resourceType(), headers: response.headers(), body: () => response.text() });
      page.on("response", listener);
      return () => void page.off("response", listener);
    },
    onFailure: (handler) => {
      const listener = (request: import("playwright-core").Request) => handler({ url: request.url(), error: request.failure()?.errorText ?? "" });
      page.on("requestfailed", listener);
      return () => void page.off("requestfailed", listener);
    },
    close: () => page.close(),
  };
}

/** What `registryPageOpener` needs of the registry. */
export interface PageHost {
  ensureAwake(profile: string): Promise<unknown>;
  supervisor(profile: string): { browser?: Browser | null } | undefined;
}

/**
 * A way to open the reader's own background tab on the `iarchive` profile: wakes it, never a foreground tab, never an existing one. The profile's own
 * context only: a fresh context is signed out, so no context is an error, never a new one.
 */
export function registryPageOpener(host: PageHost, profile = "iarchive", openBackground: (browser: Browser, context: BrowserContext) => Promise<Page> = openBackgroundPage): () => Promise<ReaderPage> {
  return async () => {
    await host.ensureAwake(profile);
    const browser = host.supervisor(profile)?.browser ?? null;
    if (!browser) throw new ReaderStepFailed("profile not running");
    const context = browser.contexts()[0];
    if (!context) throw new ReaderStepFailed("profile context");
    return playwrightReaderPage(await openBackground(browser, context));
  };
}

/** The runner's `reader` dependency: one `CdpReader` for each request or wake, on a tab opened for it. */
export function readerFactory(options: { openPage: () => Promise<ReaderPage> } & Omit<CdpReaderDeps, "page">): () => Promise<Reader> {
  return async () => {
    const { openPage, ...rest } = options;
    return new CdpReader({ ...rest, page: await openPage() });
  };
}

/** What `refusalOf` reads of the registry. */
export interface IdentityHost {
  hasOpenChallenge(profile: string, url: string): boolean;
  breakerOpen(profile: string): boolean;
  holdBlocked(profile: string, now: number): boolean;
}

/** `identityRefusal` for the runner: why the `iarchive` identity may not be used now, apart from the `home-archive` stop. Read each time it is asked. */
export function refusalOf(host: IdentityHost, now: () => number = Date.now, profile = "iarchive"): () => IdentityRefusal | null {
  return () => {
    if (host.hasOpenChallenge(profile, "https://archive.org/")) return "challenge";
    if (host.breakerOpen(profile)) return "breaker";
    if (host.holdBlocked(profile, now())) return "held";
    return null;
  };
}

/** Whether the owner's live view is on the profile with recent input: a new request is then `no_copy` / `busy` before anything is opened (the same account). */
export interface ViewHost {
  hasLiveView(profile: string): boolean;
  liveInputWithin(profile: string, withinMs: number, now: number): boolean;
}

export const VIEW_BUSY_MS = 2 * 60_000;

/** Seconds a new request should wait, or 0 when the owner's view is not in use. */
export function viewBusyFor(host: ViewHost, now: number, profile = "iarchive"): number {
  return host.hasLiveView(profile) && host.liveInputWithin(profile, VIEW_BUSY_MS, now) ? Math.ceil(VIEW_BUSY_MS / 1000) : 0;
}

/** The registry as the three hosts above need it. Thin: the decisions are in `refusalOf` and `viewBusyFor`, which the tests drive with fakes. */
export function identityHostOf(registry: Registry): IdentityHost {
  return {
    hasOpenChallenge: (profile, url) => pendingChallengeFor(registry, profile, url) !== null,
    breakerOpen: (profile) => registry.breakerState(profile).state === "open",
    holdBlocked: (profile, now) => !!registry.holds && registry.holds.governs(profile) && registry.holds.blockedUntil(profile, now) !== null,
  };
}
